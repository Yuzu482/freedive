import type { executorHost } from './executor-session.js'
import type { DesktopPolicy } from './desktop-task.js'
import type { Progress } from './dynamic-task.js'
import type { ReceiptUpdate } from './receipt.js'

type Host = Pick<ReturnType<typeof executorHost>,'openDesktop'|'prewarm'>
export type Outcome = {
  generation:number
  status:'stopped'|'replaced'|'timeout'|'failed'|'blocked'|'unverified'|'finished'
  dispatched:number
  receipts:number
  localAX?:{dispatched:number,confirmed:number}
  evidence:Progress[]
  reply?:string
}
type Run={id:number,abort:AbortController,reason?:'stopped'|'replaced'|'timeout',receipt?:ReceiptUpdate,
  planner?:'planning'|'thinking'|'streaming'|'stopped'}
type Settings={timeoutMs?:number,preload?:boolean}

/** Trusted input only. Each replacement is a complete new goal with a fresh Agent.
 * The old agent loses permission synchronously, before we wait for disposal. */
export function desktopController(host:Host,policy:DesktopPolicy,settings:Settings={}){
  const timeout=settings.timeoutMs??120000
  if(!Number.isSafeInteger(timeout)||timeout<=0||timeout>1800000)throw Error('invalid-timeout')
  let generation=0, closed=false, active:Run|undefined
  let tail=Promise.resolve()
  let cleanupFailed=false

  function cancel(reason:NonNullable<Run['reason']>){
    const current=active
    if(current && !current.reason){
      current.reason=reason
      current.abort.abort()
    }
    return tail
  }

  function start(text:string,replace=false):Promise<Outcome>{
    if(closed||cleanupFailed)throw Error('closed-controller')
    if(!text.trim())throw Error('empty-instruction')
    if(active && !replace)throw Error('busy-controller')
    if(replace)void cancel('replaced')
    const run:Run={id:++generation,abort:new AbortController()}
    active=run
    const live=()=>active===run && !run.reason && !closed && !cleanupFailed
    const deadline=setTimeout(()=>{if(live())void cancel('timeout')},timeout)
    const result=tail.then(async():Promise<Outcome>=>{
      const out:Outcome={generation:run.id,status:'failed',dispatched:0,receipts:0,evidence:[]}
      let session:Awaited<ReturnType<Host['openDesktop']>>|undefined
      let blocked=false
      const scoped:DesktopPolicy={
        ...policy,
        allowApp:a=>live() && policy.allowApp(a),
        allowWindow:(w,stage)=>live() && policy.allowWindow(w,stage),
        allowPreview:w=>live() && policy.allowPreview?.(w)===true,
        allow:(c,row,w)=>live() && policy.allow(c,row,w),
        axFlow:policy.axFlow && {
          ...policy.axFlow,
          allowFirst:policy.axFlow.allowFirst && ((w,step,goal)=>live() && policy.axFlow?.allowFirst?.(w,step,goal)===true),
          allow:(w,step,position)=>live() && policy.axFlow?.allow(w,step,position)===true,
          check:(w,q,signal)=>live()?policy.axFlow!.check(w,q,AbortSignal.any([signal,run.abort.signal])):Promise.resolve(false)
        },
        streamPlanning:policy.streamPlanning && {
          ...policy.streamPlanning,
          allow:(goal,w,target,position)=>live() && policy.streamPlanning?.allow(goal,w,target,position)===true,
          allowDraft:(goal,w,target,position)=>live() && policy.streamPlanning?.allowDraft?.(goal,w,target,position)===true,
          onEvent:event=>{
            if(!live())return
            if(event.phase==='launch')run.planner='planning'
            if(event.phase==='thinking')run.planner='thinking'
            if(event.phase==='thought-end'||event.phase==='part')run.planner='streaming'
            if(event.phase==='ready')run.planner=undefined
            if(['conflict','invalid','timeout','deadline','cancelled'].includes(event.phase))run.planner='stopped'
            return policy.streamPlanning?.onEvent?.(event)
          }
        },
        onReceipt:update=>{
          if(!live())return
          run.receipt=update
          return policy.onReceipt?.(update)
        },
        onDispatch:phase=>{
          if(phase==='dispatch')out.dispatched++
          else if(phase==='receipt')out.receipts++
          else if(phase==='ax-dispatch'||phase==='ax-confirmed'){
            const local=out.localAX??={dispatched:0,confirmed:0}
            if(phase==='ax-dispatch'){out.dispatched++;local.dispatched++}
            else {out.receipts++;local.confirmed++}
          }
          else blocked=true
          policy.onDispatch?.(phase)
        },
        onState:s=>{
          if(!live())return
          if(s.phase==='rejected'||s.phase==='changed')blocked=true
          // DesktopTask attaches a per-window suffix of progress, never model assertions.
          if(s.phase==='progress'||s.phase==='changed'){
            const last=s.progress.at(-1)
            if(last && last.status!=='target-changed' && s.phase==='progress')
              out.evidence.push({...last,label:[s.window.name,s.window.title,last.label].join(' / ')})
          }
          return policy.onState?.(s)
        }
      }
      try{
        if(!live())return out
        session=await host.openDesktop(scoped,run.abort.signal)
        if(!live())return out
        if(settings.preload!==false)await session.preload()
        if(!live())return out
        const reply=await session.submitTask(text)
        const uncertain=out.dispatched!==out.receipts ||
          out.evidence.filter(e=>e.status==='verified').length<out.dispatched ||
          out.evidence.some(e=>e.status!=='verified')
        out.status=(blocked || (policy.axFlow && !out.evidence.length))?'blocked':uncertain?'unverified':'finished'
        if(out.status==='finished')out.reply=reply
      }catch{out.status='failed'}
      finally{
        try{await session?.close()}catch{cleanupFailed=true;out.status='failed'}
        if(run.reason)out.status=run.reason
        if(out.status!=='finished')delete out.reply
        clearTimeout(deadline)
        if(active===run)active=undefined
      }
      return out
    })
    tail=result.then(()=>{})
    return result
  }

  return {
    get generation(){return generation},
    get busy(){return !!active},
    get stopping(){return !!active?.reason},
    get planner(){return active?.planner},
    get receipt(){return active?.receipt},
    prewarm(){if(closed)throw Error('closed-controller');return host.prewarm()},
    submit:(text:string)=>start(text),
    replace:(text:string)=>start(text,true),
    stop:()=>cancel('stopped'),
    async close(){
      closed=true
      await cancel('stopped')
      if(cleanupFailed)throw Error('desktop-session-cleanup-failed')
    }
  }
}
