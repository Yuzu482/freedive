import { randomUUID } from 'node:crypto'
import type { Destination, DesktopPolicy, DesktopTask } from './desktop-task.js'
import type { CheckboxObservation, FocusSource } from './focus.js'
import type { CheckboxIntent, ReleaseSource } from './stream-execution.js'
import type { PtcToolRegistry } from '@deepseek-ai/dsh-tool-registry-ptc'

export type LocalAction=Readonly<{
  pid:number,window_id:number,ordinal:number,label:string,checked:boolean,revision:number,ref:string
}>
export type FlowAction=Readonly<Omit<LocalAction,'checked'> & {
  mode:import('./flow-plan.js').FlowIntent['kind']
}>
type LocalProof=CheckboxObservation & Readonly<{completed:number}>

/** This transport is an additional, explicitly granted writer. It is never
 * inferred from permission to use NEXT or from a read-only focus source. */
export interface EarlyCheckboxPolicy {
  registry:Pick<PtcToolRegistry,'bindings'|'declaredBy'>
  allow(window:Destination,target:CheckboxIntent,position:number):boolean
  sample(window:Destination,expected:LocalProof,signal:AbortSignal):Promise<boolean>
  /** Must pin identity AND expected value again, reject stale/duplicate requests,
   * and issue at most one AXPress. No coordinates, focus, typing or retries. */
  press(window:Destination,expected:LocalProof,action:LocalAction,signal:AbortSignal):Promise<boolean>
}
export interface LocalCall {
  action:LocalAction|FlowAction
  current():boolean
  execute(signal:AbortSignal,authorized:()=>boolean):Promise<boolean>
}
type Audit=(phase:'observed'|'fallback'|'dispatch'|'confirmed',ordinal:number)=>void
export type GateReason='authority'|'window'|'precondition'|'pre-dispatch'|'apply'|'notification'|'postcondition'
export type Hooks={
  signal:AbortSignal
  current():boolean
  release(position:number,source:ReleaseSource):void
  invoke(call:LocalCall,signal:AbortSignal):Promise<boolean>
  audit:Audit
  stopped?(position:number,reason:GateReason):void
}

function notified(focus:FocusSource,target:Destination,version:number,signal:AbortSignal){
  return new Promise<number|undefined>((resolve,reject)=>{
    let off:(()=>void)|undefined,done=false
    function finish(next?:number){
      if(done)return
      done=true
      signal.removeEventListener('abort',cancel)
      off?.()
      resolve(next)
    }
    function cancel(){finish()}
    function check(){
      const current=focus.revision?.(target.pid,target.window_id)
      if(signal.aborted || current===undefined || current<version)finish()
      else if(current>version)finish(current)
    }
    try{
      if(signal.aborted || !focus.subscribe)return finish()
      signal.addEventListener('abort',cancel,{once:true})
      off=focus.subscribe(check)
      // Also cover a synchronous notification during dispatch.
      if(done)off()
      else check()
    }catch(error){cancel();reject(error)}
  })
}

function report(policy:DesktopPolicy,phase:'ax-dispatch'|'ax-confirmed'){
  try{policy.onDispatch?.(phase)}catch{/* Metrics do not grant authority. */}
}

/** Run alongside one original NEXT body. The caller always joins both and
 * preserves the original result. No planner slot is consumed on a miss. */
export async function advanceCheckboxes(task:DesktopTask,policy:DesktopPolicy,hooks:Hooks,receipt:AbortSignal){
  const {focus,earlyCheckboxes:channel}=policy
  const tracking=task.checkboxTracking,stream=task.stream
  const boxes=stream?.trackedCheckboxes
  const first=task.pendingAction
  const start=tracking?.pendingRevision
  const base=task.dispatchCount
  if(!focus?.subscribe || !focus.revision || !tracking || start===undefined || !channel ||
     !stream || !boxes || !first || first.op!=='ensure' || first.role!=='AXCheckBox' ||
     base<1 || base>=boxes.length || first.label!==boxes[base-1].label || first.checked!==!boxes[base-1].checked)return
  return advanceWhilePending<LocalProof,LocalAction>(task,policy,hooks,receipt,{
    length:boxes.length,start,current:()=>tracking.pendingRevision===start,
    expected:n=>tracking.expected(n),sample:(expected,signal)=>channel.sample(stream.target,expected,signal),
    build:(ordinal,revision,ref)=>Object.freeze({pid:stream.target.pid,window_id:stream.target.window_id,
      ordinal,revision,ref,label:boxes[ordinal-1].label,checked:boxes[ordinal-1].checked}),
    valid:a=>task.allowsContinuation(a.ordinal,a.ref,a.revision),
    selected:(position,choice)=>stream.items[choice-1]?.target===boxes[position-1],
    apply:(expected,action,signal)=>channel.press(stream.target,expected,action,signal),
    record:(position,choice)=>tracking.recordLocal(position,choice),
  })
}

// Only proof and actuation vary with control type. Share every admission,
// expiry, approval, no-retry and receipt boundary with the checkbox path.
export async function advanceWhilePending<P,A extends LocalCall['action']>(
  task:DesktopTask,policy:DesktopPolicy,hooks:Hooks,receipt:AbortSignal,route:{
    length:number,start:number,current():boolean
    expected(n:number):P|undefined
    sample(expected:P,signal:AbortSignal):Promise<boolean>
    build(ordinal:number,revision:number,ref:string):A
    valid(a:A):boolean
    selected(position:number,choice:number):boolean
    apply(expected:P,action:A,signal:AbortSignal):Promise<boolean>
    record(position:number,choice:number):void
  }){
  const {focus}=policy,{stream,dispatchCount:base}=task
  if(!stream||!focus?.subscribe||!focus.revision||base<1||base>=route.length)return
  const target=stream.target
  // The SDK usually settles in about 1.2 s but its delay is variable. Close
  // admission on the actual receipt, with a hard cap for a hung transport.
  const open=AbortSignal.any([hooks.signal,receipt,AbortSignal.timeout(1500)])
  const current=()=>!hooks.signal.aborted && hooks.current() && stream.current() && route.current()
  const revision=()=>focus.revision!(target.pid,target.window_id)
  const miss=(n:number)=>hooks.audit('fallback',n)
  // AppKit may post the automatic notification and the application's own
  // value notification in different run-loop turns. Recheck a bounded
  // number of times only when the revision advanced during a positive read.
  const sample=async(expected:P,signal:AbortSignal)=>{
    for(let n=0;n<3;n++){
      const before=revision()
      if(before===undefined || signal.aborted || !current() ||
         !await route.sample(expected,signal) || signal.aborted || !current())return
      const after=revision()
      if(after===before)return before
      if(after===undefined || after<before)return
    }
  }
  let version=route.start
  for(let position=base+1;position<=route.length;position++){
    const prev=position-1
    const expected=route.expected(prev)
    if(!expected || !current())return miss(position)
    if(position===base+1){
      const next=await notified(focus,target,version,open)
      const observed=next!==undefined?await sample(expected,open):undefined
      if(observed===undefined || next===undefined || observed<next)return miss(position)
      version=observed
      hooks.audit('observed',prev)
    }
    if(!await stream.readyForContinuation(position,open) || !current())return miss(position)
    if(revision()!==version){
      const latest=await sample(expected,open)
      if(latest===undefined || latest<=version)return miss(position)
      version=latest
    }
    const action=route.build(position,version,randomUUID())
    const valid=()=>current() && revision()===action.revision && route.valid(action)
    if(open.aborted || !valid() || !await task.confirmFocus() || !valid() || open.aborted)return miss(position)
    // From this point onward the choice belongs to this call. Failure or
    // cancellation must stop the task, never resubmit a consumed write.
    const choice=await stream.take(position,hooks.signal)
    if(!choice || !stream.releaseSource || !route.selected(position,choice) || !valid())
      throw Error('expired-local-choice')
    hooks.release(position,stream.releaseSource)
    let executed=false,confirmed=false
    const success=await hooks.invoke({action,current:valid,async execute(signal,authorized){
      const live=()=>!signal.aborted && authorized() && valid()
      const fail=(reason:GateReason)=>{hooks.stopped?.(position,reason);return false}
      if(executed || !live())return fail('authority')
      if(!await task.confirmFocus())return fail('window')
      if(!live() || !await route.sample(expected,signal) || !live())return fail('precondition')
      const after=route.expected(position)
      if(!after)return false
      executed=true
      hooks.audit('dispatch',position)
      report(policy,'ax-dispatch')
      if(!live())return fail('pre-dispatch')
      if(!await route.apply(expected,action,signal))return fail('apply')
      const proof=AbortSignal.any([signal,AbortSignal.timeout(350)])
      const next=await notified(focus,target,version,proof)
      const observed=next!==undefined?await sample(after,proof):undefined
      if(next===undefined)return fail('notification')
      if(observed===undefined || observed<next || !route.valid(action))return fail('postcondition')
      version=observed
      confirmed=true
      hooks.audit('confirmed',position)
      report(policy,'ax-confirmed')
      return true
    }},hooks.signal)
    if(!success || !confirmed || !current())throw Error('local-action-not-confirmed')
    route.record(position,choice)
  }
}
