import { spawn } from 'node:child_process'
import { createInterface } from 'node:readline'
import { isAbsolute } from 'node:path'
import type {ButtonChange,ButtonPlan} from './button-effect.js'
import type {FlowPolicy} from './flow-plan.js'
import type {EarlyCheckboxPolicy} from './early-checkbox.js'

export type FocusTarget = Readonly<{pid:number,window_id:number,title:string}>
export type CheckboxObservation = Readonly<{
  key:string
  start:boolean
  rebind?:readonly string[]
  coverage?:number
  boxes:readonly Readonly<{label:string,checked:boolean,x:number,y:number,w:number,h:number}>[]
}>
// Separate from the authorization request/response slot. This is available
// only for a single resident target and cannot return strings, AX handles,
// prepared NEXT tokens or a positive response to a confirmation request.
type LocalSample=ButtonChange|'unchanged'
export type ButtonRequest={sample:string,index:0,forget:boolean,button:number}
export type ButtonStepRequest=Readonly<{
  buttonStep:'prepare'|'press'|'confirm',id:string,ref:string,label:string,checked:boolean,effect:ButtonChange,
}>
export type ButtonPort=Readonly<{
  read:(id:string,attempt:number,signal:AbortSignal)=>Promise<LocalSample|undefined>
  forget:(id:string)=>void
}>
export function buttonChannel(send:(q:ButtonRequest)=>void){
  let inflight:{id:string,attempt:number,end:(effect?:LocalSample)=>void}|undefined
  let closed=false
  const port:ButtonPort={
    read:(id,attempt,signal)=>new Promise(resolve=>{
      if(closed||inflight||signal.aborted||!id||!Number.isInteger(attempt)||attempt<1||attempt>3)return resolve(undefined)
      const cancel=()=>end()
      const end=(effect?:LocalSample)=>{
        if(inflight?.end!==end)return
        inflight=undefined
        signal.removeEventListener('abort',cancel)
        resolve(effect)
      }
      inflight={id,attempt,end}
      signal.addEventListener('abort',cancel,{once:true})
      try{send({sample:id,index:0,forget:false,button:attempt})}catch{cancel()}
    }),
    forget(id){
      if(inflight?.id===id)inflight.end()
      if(!closed)send({sample:id,index:0,forget:true,button:0})
    }
  }
  return {port,close(){closed=true;inflight?.end()},
    accept(id:unknown,attempt:unknown,effect:unknown){
      if(!inflight||inflight.id!==id||inflight.attempt!==attempt)return
      inflight.end(effect==='button-state'||effect==='linked-state'||effect==='overlay'||effect==='content'||effect==='unchanged'?effect:undefined)
    }}
}

// Object identity is the ticket, never just a window number or a restartable generation.
export interface FocusSource {
  current(): FocusTarget | undefined
  trackCheckboxes?(pid:number,windowID:number,request:CheckboxObservation):Promise<boolean>
  forgetCheckboxes?(key:string):void
  probe?(pid:number,windowID:number,control:{id:string,role:string,label:string,layer?:string,checked?:boolean,watch?:boolean,button?:ButtonPlan},verify:boolean):Promise<boolean>
  readonly button?: ButtonPort
  readonly stepButton?:(target:FocusTarget,q:ButtonStepRequest,signal:AbortSignal)=>Promise<boolean>
  watchCheckbox?(pid:number,windowID:number,id:string,allowed:()=>boolean,observed:()=>void):()=>void
  revision?(pid:number,windowID:number):number | undefined
  /** Wakes local listeners only. Does not request AX reads or grant window access. */
  subscribe?(changed:()=>void):()=>void
  confirm(ticket:FocusTarget):Promise<boolean>
}

type OnChange=(kind:'identity'|'content'|'lost'|'observed'|'unknown')=>void
type LocalPolicy=Pick<EarlyCheckboxPolicy,'registry'|'allow'>
export function startFocus(binary:string,scope:readonly FocusTarget[],onChange?:OnChange,launchTime?:number,steps=false):FocusSource & {close():void} {
  if(launchTime!==undefined && (scope.length!==1||!Number.isFinite(launchTime)||launchTime<=0))throw Error('invalid-launch-time')
  if(steps&&launchTime===undefined)throw Error('resident-window-required')
  return launchFocus(binary,scope,onChange,undefined,undefined,launchTime,steps).focus
}

/** Dedicated host only. Both the build flag and an explicit launch option
 * are required. Older read-only binaries always fall back to ordinary NEXT. */
export function startEarlyCheckboxFocus(binary:string,scope:readonly FocusTarget[],policy:LocalPolicy,onChange?:OnChange){
  const {focus,earlyCheckboxes}=launchFocus(binary,scope,onChange,policy)
  return {focus,earlyCheckboxes:earlyCheckboxes!,close:()=>focus.close()}
}

type ControlPolicy=Omit<FlowPolicy,'check'|'forget'>
/** Mixed flows require identity and value proof from a flow-capable helper,
 * including in serial mode. A missing capability never enables a write. */
export function startControlFocus(binary:string,scope:readonly FocusTarget[],policy:ControlPolicy,onChange?:OnChange){
  const {focus,axFlow}=launchFocus(binary,scope,onChange,undefined,policy)
  return {focus,axFlow:axFlow!,close:()=>focus.close()}
}

function launchFocus(binary:string,scope:readonly FocusTarget[],onChange?:OnChange,local?:LocalPolicy,flow?:ControlPolicy,launchTime?:number,steps=false) {
  if(!isAbsolute(binary)||!scope.length||scope.length>32)throw Error('invalid-focus-scope')
  const ids=new Set<string>()
  const targets=scope.map(({pid,window_id,title})=>{
    const key=pid+':'+window_id
    if(!Number.isSafeInteger(pid)||pid<=0||!Number.isSafeInteger(window_id)||window_id<=0||
       typeof title!=='string'||!title.trim()||ids.has(key))throw Error('invalid-focus-target')
    ids.add(key)
    return {pid,windowID:window_id,title}
  })
  let sequence=0
  const revisions=new Map<string,number>()
  const listeners=new Set<()=>void>()
  function dirty(index:number){
    const t=targets[index]
    revisions.set(t.pid+':'+t.windowID,++sequence)
  }
  targets.forEach((_,i)=>dirty(i))
  let ticket:FocusTarget|undefined, launches:string|undefined, stopped=false
  let last=0, retries=0, restart:NodeJS.Timeout|undefined
  let disconnect=()=>{}
  let verify:((request?:string)=>Promise<boolean>)|undefined
  let tracking:FocusSource['trackCheckboxes']
  let stepButton:FocusSource['stepButton']
  let capable=false
  let releaseFlow:FlowPolicy['forget']|undefined
  let forget:FocusSource['forgetCheckboxes']
  let watch:FocusSource['watchCheckbox']
  let buttons:ReturnType<typeof buttonChannel>|undefined
  function notify(kind:Parameters<NonNullable<typeof onChange>>[0]){
    try{onChange?.(kind)}catch{/* Telemetry cannot affect authorization. */}
    if(kind==='content')for(const listener of [...listeners]){
      try{listener()}catch{/* A listener cannot invalidate the focus stream. */}
    }
  }
  function current(){
    if(ticket && performance.now()-last>900)disconnect()
    return ticket
  }
  function connect(){
    const child=spawn(binary,flow?['--ax-control-flow']:local?['--early-checkbox-press']:steps?['--resident-buttons']:launchTime!==undefined?['--resident']:[],{stdio:['pipe','pipe','ignore'],env:{
      HOME:process.env.HOME,PATH:'/usr/bin:/bin',LANG:process.env.LANG,TMPDIR:process.env.TMPDIR,
    }})
    const lines=createInterface({input:child.stdout})
    let dead=false, generation=0, pending:((ok:boolean)=>void)|undefined
    let sample:{id:string,match:()=>void,stop:()=>void}|undefined
    last=performance.now()
    const timer=setInterval(()=>{
      if(performance.now()-last>(generation?900:3000))drop()
    },150)
    function drop(){
      if(dead)return
      dead=true
      sample?.stop()
      buttons?.close()
      buttons=undefined
      stepButton=undefined
      watch=undefined
      tracking=forget=undefined
      capable=false
      releaseFlow=undefined
      targets.forEach((_,i)=>dirty(i))
      ticket=verify=undefined
      pending?.(false)
      notify('lost')
      clearInterval(timer)
      lines.close()
      child.kill('SIGKILL')
      if(!stopped)restart=setTimeout(connect,Math.min(5000,100*2**Math.min(retries++,6)))
    }
    disconnect=drop
    // This optional channel cannot occupy the confirmation slot or issue an AX token.
    watch=(pid,id,nonce,allowed,observed)=>{
      const index=targets.findIndex(t=>t.pid===pid&&t.windowID===id)
      const initial=current()
      if(!initial||dead||index<0||sample)return ()=>{}
      const timers:NodeJS.Timeout[]=[]
      const send=(forget:boolean)=>{
        if(!dead)child.stdin.write(JSON.stringify({sample:nonce,index,forget})+'\n')
      }
      const stop=()=>{
        if(sample?.id!==nonce)return
        sample=undefined
        timers.forEach(clearTimeout)
        send(true)
      }
      const live=()=>{
        try{return sample?.id===nonce && current()===initial && allowed()===true}
        catch{return false}
      }
      sample={id:nonce,stop,match(){
        const ok=live()
        stop()
        if(ok)try{observed()}catch{/* provisional feedback only */}
      }}
      for(const ms of [60,150,320])timers.push(setTimeout(()=>live()?send(false):stop(),ms).unref())
      timers.push(setTimeout(stop,850).unref())
      return stop
    }
    let probing=false
    verify=(request)=>new Promise(resolve=>{
      if(dead||pending||!ticket)return resolve(false)
      const timeout=setTimeout(drop,500)
      pending=ok=>{ clearTimeout(timeout);pending=undefined;resolve(ok) }
      probing=request!==undefined
      child.stdin.write((request??'check')+'\n')
    })
    child.on('error',drop).on('exit',drop)
    child.stdin.on('error',drop)
    child.stdout.on('error',drop).on('end',drop)
    lines.on('line',line=>{
      if(dead)return
      try{
        const {event,generation:g,index,affected,launches:times,sample:nonce,checkboxTracking,earlyPress,flowAccess,buttonWatch,buttonSteps,attempt,effect}=JSON.parse(line)
        if(typeof event!=='string'||!Number.isSafeInteger(g)||g<1)return drop()
        if(!generation){
          if(event!=='ready'||!Array.isArray(times)||times.length!==targets.length||
            times.some(t=>!Number.isFinite(t)||t<=0))return drop()
          if(launchTime!==undefined && times[0]!==launchTime){stopped=true;return drop()}
          launches??=JSON.stringify(times)
          if(launches!==JSON.stringify(times)){ stopped=true;return drop() }
          if(flow && flowAccess===true)
            releaseFlow=key=>{if(!dead)child.stdin.write(JSON.stringify({releaseFlow:key})+'\n')}
          if(launchTime!==undefined && buttonWatch===true && targets.length===1){
            if(steps&&buttonSteps===true)stepButton=async(target,q,signal)=>{
              if(dead||signal.aborted||current()!==target||!verify)return false
              const ok=await verify(JSON.stringify(q))
              return !dead&&ok&&current()===target&&!signal.aborted
            }
            buttons=buttonChannel(q=>{
              if(!dead)child.stdin.write(JSON.stringify(q)+'\n')
            })
          }
          if(checkboxTracking===true){
            capable=!!local && earlyPress===true
            tracking=async(pid,id,query)=>{
              const index=targets.findIndex(t=>t.pid===pid&&t.windowID===id)
              const initial=current()
              return !dead && !!initial && initial.pid===pid && initial.window_id===id && index>=0 &&
                await verify?.(JSON.stringify({key:query.key,index,start:query.start,boxes:query.boxes,
                  rebind:query.rebind,coverage:query.coverage}))===true && current()===initial
            }
            forget=key=>{if(!dead)child.stdin.write(JSON.stringify({releaseCheckboxes:key})+'\n')}
          }
        }
        if(g>generation){
          if(g!==generation+1||index!=null||['observed','heartbeat','checked','unknown','content','matched','denied','checkbox','button'].includes(event))return drop()
          generation=g
          ticket=undefined
          sample?.stop()
          notify('identity')
          if(event==='terminated'){stopped=true;return drop()}
        }else if(g!==generation)return drop()
        else if(event==='observed'){
          const target=targets[index]
          if(ticket||!Number.isInteger(index)||!target)return drop()
          ticket=Object.freeze({pid:target.pid,window_id:target.windowID,title:target.title})
          notify('observed')
        }else if(event==='content'){
          if(!ticket || !Number.isInteger(index) || targets[index]?.windowID!==ticket.window_id ||
             targets[index]?.pid!==ticket.pid || !Array.isArray(affected) || !affected.length ||
             affected.length>targets.length || affected.some(i=>!Number.isInteger(i)||!targets[i]))return drop()
          affected.forEach(dirty)
          notify('content')
        }else if(event==='button'){
          if(ticket && index===0 && targets[0].windowID===ticket.window_id && targets[0].pid===ticket.pid)
            buttons?.accept(nonce,attempt,effect)
        }else if(event==='checkbox'){
          if(ticket && sample && sample.id===nonce && targets[index]?.windowID===ticket.window_id &&
             targets[index]?.pid===ticket.pid)sample.match()
        }else if(event==='matched'||event==='denied'){
          if(!pending||!probing)return drop()
          pending(event==='matched')
        }else if(event==='heartbeat'||event==='checked'){
          if(ticket?targets[index]?.windowID!==ticket.window_id||targets[index]?.pid!==ticket.pid:index!=null)return drop()
          if(event==='checked' && !probing)pending?.(true)
        }else if(event!=='unknown'||ticket||index!=null)return drop()
        if(event==='unknown')notify('unknown')
        last=performance.now()
        if(event==='heartbeat')retries=0
      }catch{drop()}
    })
    child.stdin.write(JSON.stringify(targets)+'\n')
  }
  connect()
  const focus:FocusSource & {close():void}={current,get stepButton(){return stepButton},get button(){return buttons?.port},get trackCheckboxes(){return tracking},get forgetCheckboxes(){return forget},
    watchCheckbox:(...args)=>watch?.(...args)??(()=>{}),subscribe(listener){
    if(!stopped)listeners.add(listener)
    return ()=>{listeners.delete(listener)}
  },async probe(pid,id,control,check){
    const index=targets.findIndex(t=>t.pid===pid&&t.windowID===id)
    const prior=current()
    return !!prior && index>=0 && !!await verify?.(JSON.stringify({id:control.id,label:control.label,role:control.role,
      layer:control.layer,checked:control.checked,watch:control.watch,button:buttons&&control.button,index,verify:check})) && current()===prior
  },revision:(pid,id)=>revisions.get(pid+':'+id),async confirm(t){return current()===t && !!await verify?.() && current()===t},
    close(){stopped=true;listeners.clear();clearTimeout(restart);disconnect()}}
  const send=async(w:FocusTarget,q:Parameters<EarlyCheckboxPolicy['sample']>[1],signal:AbortSignal,ref?:string)=>{
    const initial=current()
    const index=targets.findIndex(t=>t.pid===w.pid && t.windowID===w.window_id && t.title===w.title)
    if(!capable || !initial || signal.aborted || initial.pid!==w.pid || initial.window_id!==w.window_id ||
       initial.title!==w.title || index<0 || q.start || q.rebind)return false
    const ok=await verify?.(JSON.stringify({index,key:q.key,start:false,boxes:q.boxes,coverage:q.coverage,
      local:{completed:q.completed,press:ref!==undefined,ref}}))
    return ok===true && current()===initial && !signal.aborted
  }
  const earlyCheckboxes:EarlyCheckboxPolicy|undefined=local && {
    registry:local.registry,allow:(...args)=>local.allow(...args),
    sample:(w,q,signal)=>send(w,q,signal),
    async press(w,q,action,signal){
      const box=q.boxes[q.completed]
      return !!box && !!action.ref && w.pid===action.pid && w.window_id===action.window_id &&
        action.ordinal===q.completed+1 && box.label===action.label && box.checked===!action.checked &&
        local.allow(w,{label:action.label,checked:action.checked},action.ordinal)===true &&
        focus.revision?.(w.pid,w.window_id)===action.revision && send(w,q,signal,action.ref)
    }
  }
  const axFlow:FlowPolicy|undefined=flow && {
    ...flow,forget:key=>releaseFlow?.(key),
    async check(w,q,signal){
      const initial=current()
      const index=targets.findIndex(t=>t.pid===w.pid && t.windowID===w.window_id && t.title===w.title)
      if(!releaseFlow || !initial || signal.aborted || initial.pid!==w.pid || initial.window_id!==w.window_id ||
         initial.title!==w.title || index<0 || (q.phase==='apply' && (!flow.accelerate || !q.ref ||
          !q.steps[q.completed] || flow.allow(w,q.steps[q.completed],q.completed+1)!==true)))return false
      const ok=await verify?.(JSON.stringify({flowKey:q.flowKey,steps:q.steps,phase:q.phase,index,
        completed:q.completed,ref:q.ref,frames:q.frames}))
      return ok===true && current()===initial && !signal.aborted
    }
  }
  return {focus,earlyCheckboxes,axFlow}
}
