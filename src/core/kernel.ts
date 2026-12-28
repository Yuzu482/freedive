import {createReview} from './approval.js'
import {runLoop,type LoopProposal} from './loop.js'
import {selectCandidate,type Model,type ModelRequest} from './model.js'
import {serialTasks,type SerialTask} from './serial.js'
import {claimExperience} from './experience.js'
import {reviewIntent} from './intent-review.js'
import {validActionKey} from './action-memory.js'
import {validCell,type VerifiedAction} from './locations.js'
import type {FeedbackAnchor} from './feedback-events.js'
import type {
  AuditEvent,Candidate,Decision,Delivery,Kernel,KernelOptions,Observation,Operation,Outcome,Question,Status,ViewRef,
} from './interaction.js'

type Run=SerialTask & {id:string}
type Alternatives=Pick<FeedbackAnchor,'group'|'choices'|'original'>
type Suggestion=NonNullable<Observation['successors']>[number]
type Preview={request:ModelRequest,rows:readonly Suggestion[],identity:string}
type Planning={source:ViewRef & {key:string,identity:string},stop:AbortController,expires:number,
  result:Promise<Suggestion|undefined>}
type Pending={op:Operation,signal:AbortSignal,agreement:Promise<boolean>,category?:VerifiedAction,index:number,
  alternatives?:Alternatives,preview?:Preview}

function text(s:string,max:number){
  return typeof s==='string' && s.length<=max && !!s.trim() && !/[\u0000-\u0008\u000b-\u001f\u007f\u202a-\u202e\u2066-\u2069]/u.test(s)
}
function normalized(label:string){
  return label.normalize('NFKC').trim().replace(/\s+/gu,' ').toLowerCase()
}
function matches(row:Candidate,identity:string|undefined,advice:Suggestion){
  return row.key===advice.key && row.label===advice.label && row.detail===advice.detail && identity===advice.continuity
}
// Successors never enter the candidate list. Copy local identities before
// yielding to a provider and discard the whole hint on any ambiguity.
function suggestions(view:Observation,rows:Candidate[],identities:(string|undefined)[]){
  const input=Object.getOwnPropertyDescriptor(view,'successors')?.value
  if(!Array.isArray(input)||input.length>9)return
  const next:Suggestion[]=[]
  for(let i=0;i<input.length;i++){
    const item=Object.getOwnPropertyDescriptor(input,i)?.value
    if(!item||typeof item!=='object')return
    const value=(name:string)=>Object.getOwnPropertyDescriptor(item,name)?.value
    const key=value('key'),label=value('label'),detail=value('detail'),continuity=value('continuity')
    if(!text(key,256)||!text(label,1024)||!text(detail,4096)||!text(continuity,256))return
    const hint={key,label,detail,continuity}
    const same=(row:Candidate,id:string|undefined)=>
      row.key===key||normalized(row.label)===normalized(label)||id===continuity
    if(next.some(row=>same(row,row.continuity))||
       rows.some((row,j)=>same(row,identities[j])&&!matches(row,identities[j],hint)))return
    next.push(hint)
  }
  return next
}
// Copy alias contents now, with the same label and index seen by the model.
// Invalid optional metadata disables advice, not the host operation.
function localNames(row:Observation['candidates'][number],label:string){
  const field=Object.getOwnPropertyDescriptor(row,'aliases')
  if(!field)return {label}
  if(!('value' in field))return
  const list=field.value
  if(list===undefined)return {label}
  if(!Array.isArray(list)||list.length>8)return
  const aliases:string[]=[]
  for(let i=0;i<list.length;i++){
    const alias=Object.getOwnPropertyDescriptor(list,i)?.value
    if(typeof alias!=='string'||!text(alias,128))return
    aliases.push(alias)
  }
  return {label,aliases}
}
function snapshot(view:Observation,planning:boolean){
  const {scope,revision,context,candidates,invalidated,experience}=view
  if(!text(scope,256) || !Number.isSafeInteger(revision) || revision<0 ||
     (context!==undefined&&!text(context,2048)) || !Array.isArray(candidates) || candidates.length>9)return
  const rows:Candidate[]=[],keys=new Set<string>(),labels=new Set<string>()
  const identities:(string|undefined)[]=[]
  const categories:(number|undefined)[]=[],cells:(number|undefined)[]=[]
  const navigation:boolean[]=[]
  const groups:(number|undefined)[]=[]
  let names:{label:string,aliases?:readonly string[]}[]|undefined=[]
  for(let i=0;i<candidates.length;i++){
    const row=candidates[i]
    const {key,label,detail}=row??{}
    if(!text(key,256)||!text(label,1024)||!text(detail,4096))return
    const name=normalized(label)
    if(keys.has(key)||labels.has(name))return
    keys.add(key)
    labels.add(name)
    rows.push(Object.freeze({key,label,detail}))
    if(planning){
      const identity=Object.getOwnPropertyDescriptor(row,'continuity')?.value
      identities.push(text(identity,256)?identity:undefined)
    }
    if(experience){
      categories.push(row.category)
      cells.push(row.cell)
      navigation.push(Object.getOwnPropertyDescriptor(row,'navigation')?.value===true)
      groups.push(Object.getOwnPropertyDescriptor(row,'feedbackGroup')?.value)
      if(names){
        const entry=localNames(row,label)
        if(entry)names.push(entry)
        else names=undefined
      }
    }
  }
  const successors=planning?suggestions(view,rows,identities):undefined
  return {scope,revision,context,rows,identities,successors,invalidated,categories,cells,names,navigation,groups,replanned:view.replanned===true,
    memory:experience?{task:experience.task,intent:experience.intent,suppressHint:experience.suppressHint}:undefined}
}

// Only a trusted group in the original view can supply a replacement. Do
// not accept a category invented after dispatch or infer peers from names.
function alternativesOf(view:NonNullable<ReturnType<typeof snapshot>>,index:number):Alternatives|undefined{
  const group=view.groups[index],original=view.categories[index]
  if(!group||!Number.isInteger(group)||group<1||group>65535||!original)return
  const choices:{category:number,cell?:number}[]=[]
  for(let i=0;i<view.groups.length;i++){
    if(view.groups[i]!==group)continue
    const category=view.categories[i],cell=view.cells[i]
    if(!category||!Number.isInteger(category)||category<1||category>65535||
       view.navigation[i]||view.categories.filter(n=>n===category).length!==1||
       (cell!==undefined&&!validCell(cell)))return
    choices.push({category,cell})
  }
  if(choices.length>=2)return {group,original,choices}
}

// Only non-mutating waits can be abandoned. Once dispatch starts we always
// drain it before another run may observe or write through this kernel.
async function interruptible<T>(signal:AbortSignal,call:()=>Promise<T>){
  signal.throwIfAborted()
  let cancel!:()=>void
  const interrupted=new Promise<never>((_,reject)=>{cancel=()=>reject(signal.reason)})
  signal.addEventListener('abort',cancel,{once:true})
  try{return await Promise.race([interrupted,Promise.resolve().then(()=>{
    signal.throwIfAborted()
    return call()
  })])}finally{signal.removeEventListener('abort',cancel)}
}

/** One serial writer per host scope. The default is a single selection
 * model. No model receives a host callback, a key or a receipt. */
export function createKernel<R>(options:KernelOptions<R>):Kernel{
  const {model,planner,approve,port,audit,watchContext,lookahead,limit=6,timeoutMs=120000}=options
  const {mode,model:advisor,maxAgeMs=5000}=lookahead??{}
  if(lookahead!==undefined&&((mode!=='serial'&&mode!=='overlap')||typeof advisor!=='function'||
     !Number.isSafeInteger(maxAgeMs)||maxAgeMs<1||maxAgeMs>30000))
    throw Error('invalid-lookahead')
  if(!Number.isSafeInteger(limit)||limit<0||limit>10||
     !Number.isSafeInteger(timeoutMs)||timeoutMs<1||timeoutMs>1800000)throw Error('invalid-bounds')
  if(typeof model!=='function'||(planner!==undefined&&typeof planner!=='function')||
     typeof audit!=='function'||typeof approve!=='function'||!port||
     watchContext!==undefined&&typeof watchContext!=='function'||
     [port.observe,port.current,port.revalidate,port.dispatch,port.readback].some(f=>typeof f!=='function'))
    throw Error('missing-kernel-port')
  let faulted=false
  const queue=serialTasks<Run,Outcome>({
    timeout:timeoutMs,errors:{closed:'closed-kernel',busy:'busy-kernel'},
    faulted:()=>faulted,
    validate(goal){if(!text(goal,4096))throw Error('invalid-goal')},
    create:()=>({id:crypto.randomUUID(),abort:new AbortController()}),
    execute:runTask,
  })

  async function runTask(run:Run,goal:string):Promise<Outcome>{
    const runId=run.id,signal=run.abort.signal,start=performance.now()
    const observationEnd=new AbortController()
    let epoch:AbortSignal|undefined
    let observeSignal=AbortSignal.any([signal,observationEnd.signal])
    let dispatched=0,receipts=0,verified=0,step=0
    let replanned=false
    let scope:string|undefined,minRevision=0,reason:Status|undefined
    let endView:AbortController|undefined
    let planning:Planning|undefined
    let done:{question:Question,until:AbortSignal}|undefined
    let experience:ReturnType<typeof claimExperience>
    let anchor:FeedbackAnchor|undefined
    let instruction:ReturnType<typeof reviewIntent>|undefined
    const learned:VerifiedAction[]=[]
    // Keep a gap sticky. The unordered batch may omit a step whose category
    // was unavailable, but the next two entries must never become neighbours.
    let ordered=true
    const completed=new Set<string>()
    const fail=(status:Status)=>{reason??=status;return false}
    const emit=(phase:AuditEvent['phase'],id?:string,status?:Status)=>{
      if(faulted)throw Error('audit-unavailable')
      try{
        const result:unknown=audit(Object.freeze({runId,step,phase,elapsedMs:performance.now()-start,
          ...(id?{id}:{}),...(status?{status,dispatched,receipts,verified}:{})}))
        if(result!==undefined && result!==true){
          void Promise.resolve(result).catch(()=>{})
          throw Error('unconfirmed-audit')
        }
      }catch{
        faulted=true
        throw Error('audit-unavailable')
      }
    }
    async function ask(q:Question,live:()=>boolean,until:AbortSignal){
      if(!live())return fail('stale')
      emit('asked',q.id)
      let verdict:'allowed'|'rejected'|'cancelled'='cancelled'
      try{
        const answer:Decision=await interruptible(until,()=>{
          if(!live()){fail('stale');throw Error('expired-question')}
          return approve(q,until)
        })
        if(until.aborted||!live()||experience&&!experience.current())fail('stale')
        else if(answer?.id===q.id){
          if(answer.outcome==='allowed-once')verdict='allowed'
          else if(answer.outcome==='rejected')verdict='rejected'
          else if(answer.outcome==='cancelled')fail('cancelled')
        }
      }catch{/* Any abandoned question still needs one matching outcome. */}
      emit(verdict,q.id)
      return verdict==='allowed' || fail(until.aborted?'stale':'denied')
    }
    async function propose(history:readonly string[]):Promise<LoopProposal<Pending>>{
      endView?.abort()
      const stop=endView=new AbortController()
      step=history.length+1
      const input=Object.freeze({runId,step})
      const watching=experience?AbortSignal.any([observeSignal,experience.signal]):observeSignal
      // Join only after the preceding receipt and independent verification.
      // The next observation must be newer than any wait for a suggestion.
      const prior=planning
      planning=undefined
      const suggestion=prior && await prior.result
      const view=snapshot(await interruptible(watching,()=>port.observe(input,goal,watching)),!!advisor)
      if(!view){fail('invalid-view');return {kind:'blocked'}}
      scope??=view.scope
      const ref:ViewRef=Object.freeze({...input,scope:view.scope,revision:view.revision})
      if(view.memory){
        if(experience&&experience.task!==view.memory.task){fail('invalid-view');return {kind:'blocked'}}
        experience??=claimExperience(view.memory.task,ref,run)
        if(epoch&&experience?.contextSignal&&epoch!==experience.contextSignal){
          fail('stale')
          return {kind:'blocked'}
        }
        if(!experience){fail('invalid-view');return {kind:'blocked'}}
        if(experience.intentAware)instruction??=reviewIntent(goal)
      }
      // Resolve names synchronously, before yielding to either provider.
      // The review retains only view-local indexes, never the host objects.
      instruction?.observe(view.names)
      const until=AbortSignal.any([signal,stop.signal,...(epoch?[epoch]:[]),...(view.invalidated?[view.invalidated]:[]),
        ...(experience?[experience.signal]:[])])
      const floor=minRevision
      const current=()=>!until.aborted && scope===ref.scope && ref.revision>=floor &&
        port.current(ref)===true && experience?.contextCurrent?.()!==false && !until.aborted
      if(!current()){fail('stale');return {kind:'blocked'}}
      if(view.replanned){
        if(replanned || !verified || dispatched!==verified){fail('invalid-view');return {kind:'blocked'}}
        replanned=true
        emit('replanned')
        if(!current()){fail('stale');return {kind:'blocked'}}
      }
      emit('observed')
      if(experience&&!experience.current()){fail('stale');return {kind:'blocked'}}
      if(!view.memory||learned.length!==history.length||
         (learned.length>0&&learned[0].intent!==view.memory.intent))ordered=false
      let context=view.context
      if(history.length<limit&&experience&&view.memory&&!view.memory.suppressHint){
        const i=experience.suggest(view.memory.intent,view.categories,view.cells,ordered?learned:undefined,
          instruction?.needsNavigation,view.groups,i=>alternativesOf(view,i)?.group)
        if(i!==undefined&&!completed.has(view.rows[i].key)&&(!instruction||instruction.allows(i,view.navigation[i]))){
          const hint='Previously verified match: choice '+(i+1)+'. Check the current view.'
          const combined=view.context?view.context+'\n'+hint:hint
          if(combined.length<=2048)context=combined
        }
      }
      const req:ModelRequest={goal,context,choices:view.rows.map(c=>c.label),history}
      let selection=req
      if(suggestion&&prior&&!prior.stop.signal.aborted&&performance.now()<prior.expires&&
         !view.replanned&&!view.memory?.suppressHint){
        const source=prior.source
        const i=view.rows.findIndex((row,j)=>matches(row,view.identities[j],suggestion))
        if(source.runId===runId&&source.scope===ref.scope&&source.step+1===step&&source.revision<minRevision&&
           completed.has(source.key)&&!view.rows.some(row=>row.key===source.key)&&!view.identities.includes(source.identity)&&
           !completed.has(suggestion.key)&&i>=0&&view.identities.filter(id=>id===suggestion.continuity).length===1&&
           (!instruction||instruction.allows(i,view.navigation[i]))){
          const note='Suggested next choice: '+(i+1)+'. Check the current view.'
          const combined=context?note+'\n'+context:note
          if(combined.length<=2048)selection={...req,context:combined}
        }
      }
      const select=async(provider:Model,request:ModelRequest)=>{
        try{
          if(!current()||experience&&!experience.current()){fail('stale');stop.abort();return 'blocked' as const}
          return await selectCandidate(provider,request,until)
        }
        catch{fail(until.aborted?'stale':'model-error');stop.abort();return 'blocked' as const}
      }
      // A slow verifier may overlap the human review. A veto cancels the
      // question immediately, even if the user or executor never answers.
      const primary=select(model,selection)
      const second=planner?select(planner,req).then(vote=>{
        if(vote==='blocked'){fail('blocked');stop.abort()}
        return vote
      }):primary
      const choice=await primary
      if(choice==='blocked'||!current()){
        fail(choice==='blocked'?'blocked':'stale')
        return {kind:'blocked'}
      }
      const agreement=second.then(vote=>{
        if(vote===choice)return true
        fail('disagreement')
        stop.abort()
        return false
      })
      const id=crypto.randomUUID()
      if(choice==='done'){
        if(!await agreement)return {kind:'blocked'}
        if(anchor?.revision!==ref.revision)anchor=undefined
        done={question:Object.freeze({...ref,id,goal,kind:'done',history}),until}
        return {kind:'done',current}
      }
      const row=view.rows[choice-1]
      const op:Operation=Object.freeze({...ref,id,...row})
      const action=view.categories[choice-1]
      const pair=view.memory&&{intent:view.memory.intent,action}
      const cell=view.cells[choice-1]
      const category=validActionKey(pair)&&view.categories.filter(id=>id===action).length===1?
        {...pair,cell:validCell(cell)?cell:undefined}:undefined
      const alternatives=category&&ordered&&experience?.feedbackClock?alternativesOf(view,choice-1):undefined
      let preview:Preview|undefined
      const identity=view.identities[choice-1]
      if(view.successors&&identity&&view.identities.filter(id=>id===identity).length===1&&step<limit&&!view.memory?.suppressHint){
        const rows=view.successors.filter(c=>c.key!==row.key&&!completed.has(c.key))
        if(rows.length){
          const note='Suggest a next choice only if this pending choice succeeds: '+row.label
          const context=view.context&&note.length+view.context.length<2048?note+'\n'+view.context:note
          preview={request:{goal,history,context,choices:rows.map(c=>c.label)},rows,identity}
        }
      }
      return {kind:'action',key:row.key,summary:row.label,current,
        action:{op,agreement,signal:until,category,index:choice-1,alternatives,preview}}
    }
    async function execute({op,agreement,signal:until,category,index,alternatives,preview}:Pending,current:()=>boolean){
      const {id,scope,step,revision,label,detail}=op
      const question:Question=Object.freeze({kind:'action',id,scope,runId,step,revision,label,detail,goal})
      if(!await ask(question,current,until))return {verified:false}
      let obsolete=false
      // The originating view normally expires as a consequence of the
      // write. Only the task, authorization epoch and memory lifetime span
      // that transition. A retired preflight cancels its own preview below.
      const prepare=async()=>{
        if(!await agreement||!current()||experience&&!experience.current())return false
        if(!preview||!advisor)return true
        const stop=new AbortController()
        const lifetime=AbortSignal.any([observeSignal,stop.signal,...(experience?[experience.signal]:[])])
        const expires=performance.now()+maxAgeMs
        const timer=setTimeout(()=>stop.abort(),maxAgeMs)
        const result=selectCandidate(advisor,preview.request,lifetime).then(
          vote=>typeof vote==='number'&&!lifetime.aborted?preview.rows[vote-1]:undefined,()=>undefined
        ).finally(()=>clearTimeout(timer))
        planning={source:{runId,scope,step,revision,key:op.key,identity:preview.identity},result,stop,expires}
        if(mode==='serial')await result
        return true
      }
      const review=createReview({
        signal:until,current,settle:preview?prepare:()=>agreement,
        async revalidate(s){
          const valid=await port.revalidate(op,s)
          obsolete=valid===false
          return valid
        },record:()=>emit('released',id),
      })
      if(!await review.confirm(signal)){
        planning?.stop.abort()
        planning=undefined
        // A denial, cancellation, audit failure or missing receipt cannot
        // enter this branch. Discard both votes and the one-time decision.
        if(obsolete && !replanned && !reason && !faulted && !experience && current() &&
           port.allowReplan?.(op)===true && current()){
          replanned=true
          emit('replanned',id)
          if(!current())return {verified:fail('stale')}
          minRevision=revision+1
          return {verified:false,reobserveBeforeDispatch:true as const}
        }
        return {verified:fail('stale')}
      }
      if(!review.confirmed||!current()||experience&&!experience.current())return {verified:fail('stale')}
      emit('dispatch',id)
      if(!review.confirmed||!current()||experience&&!experience.current())return {verified:fail('stale')}
      dispatched++
      // Changing the view is expected here. The old view's invalidation
      // signal cannot cancel the authorized receipt or authorize a retry.
      // Only this attempt's pre-send guard can retract the provisional
      // count. A timeout, a driver error or another attempt's rejection
      // still counts as an uncertain write and cannot be retried.
      const withdrawn=Symbol()
      let result:Delivery<R>
      try{
        result=await port.dispatch(op,signal,()=>{throw withdrawn})
      }catch(error){
        if(error!==withdrawn)throw error
        dispatched--
        return {verified:fail('stale')}
      }
      if(result?.id!==id || result.delivered!==true)return {verified:false}
      receipts++
      emit('receipt',id)
      // Always drain a dispatched write. A later read from another document
      // cannot verify it, even if that document presents an identical menu.
      if(signal.aborted||epoch?.aborted||experience?.contextCurrent?.()===false)return {verified:false}
      const generation=epoch??experience?.contextSignal
      const reading=generation?AbortSignal.any([signal,generation]):signal
      const evidence=await interruptible(reading,()=>port.readback(op,result.receipt,reading))
      if(reading.aborted||experience?.contextCurrent?.()===false)return {verified:false}
      if(evidence?.id!==id || evidence.scope!==scope || evidence.verified!==true ||
         !Number.isSafeInteger(evidence.revision)||evidence.revision<=revision)return {verified:false}
      minRevision=evidence.revision
      anchor=undefined
      if(alternatives&&experience?.feedbackClock){
        try{anchor={runId,scope,id,revision:minRevision,atMs:experience.feedbackClock(),...alternatives}}
        catch{/* Optional feedback never changes device verification. */}
      }
      verified++
      emit('verified',id)
      instruction?.verified(index,step)
      completed.add(op.key)
      if(category)learned.push(category)
      return {verified:true}
    }
    let status:Status='failed'
    try{
      emit('started')
      if(watchContext){
        epoch=watchContext(runId)
        if(!(epoch instanceof AbortSignal))throw Error('invalid-context-signal')
        observeSignal=AbortSignal.any([observeSignal,epoch])
      }
      const result=await runLoop<Pending>({signal,limit,propose,execute,
        confirmDone:async current=>!!done && ask(done.question,current,done.until)})
      status=reason??result.reason
    }catch{status=reason??(dispatched>verified?'unverified':epoch?.aborted||experience?.signal.aborted?'stale':'failed')}
    finally{planning?.stop.abort();endView?.abort()}
    status=run.reason==='stopped'?'cancelled':run.reason??status
    try{emit('finished',undefined,status)}catch{status='audit-error'}
    if(experience){
      if(status==='done'&&!signal.aborted&&dispatched===verified&&(!instruction||instruction.canLearn(ordered)))
        experience.finish(learned,ordered,instruction?.preferenceStep,anchor,instruction?.matchedStep)
      else experience.task.discard()
    }
    // Also retires memory opened by a host that threw or returned a malformed
    // observation before the kernel could claim its task.
    observationEnd.abort()
    return Object.freeze({runId,status,dispatched,receipts,verified})
  }

  return Object.freeze({
    get busy(){return queue.busy},
    submit:queue.submit,
    replace:queue.replace,
    stop:queue.stop,
    close:queue.close,
  })
}
