import {randomUUID} from 'node:crypto'
import {setTimeout as wait} from 'node:timers/promises'
import type {ButtonStepRequest,FocusSource,FocusTarget} from './focus.js'
import type {PendingButton} from './button-effect.js'
import type {LocalCall} from './early-checkbox.js'

export type StepPhase='prepared'|'dispatch'|'confirmed'|'stopped'
type Options={
  focus:FocusSource,target:FocusTarget,id:string,pending:PendingButton,signal:AbortSignal
  current:()=>boolean
  allow:(ref:string,revision:number)=>boolean
  invoke:(call:LocalCall)=>Promise<boolean>
  audit:(phase:StepPhase)=>void
  invalidate:()=>void
}

// Called synchronously on the second stable P92 observation. There is one
// owner of the pin at any instant. Without that capability use serial NEXT.
export function startButtonStep(o:Options){
  const {focus,target,pending,id,signal}=o
  const {pid,window_id}=target,box=pending.plan.next,effect=pending.observed
  const revision=()=>focus.revision?.(pid,window_id)
  const at=revision(),send=focus.stepButton,port=focus.button
  if(!port||!send||!focus.subscribe||!box||pending.local||pending.invalidated||
     (effect!=='linked-state'&&effect!=='button-state')||at===undefined||!o.current())return
  const ref=randomUUID()
  const action=Object.freeze({pid,window_id,ordinal:2,ref,revision:at,...box})
  const closed=new AbortController()
  const until=AbortSignal.any([closed.signal,signal,AbortSignal.timeout(700)])
  const live=()=>!signal.aborted && !pending.invalidated && focus.current()===target &&
    focus.stepButton===send && focus.button===port && o.current() && o.allow(ref,at)
  const eligible=()=>!until.aborted && pending.local==='claimed' && revision()===at && live()
  const query=(buttonStep:ButtonStepRequest['buttonStep'],s:AbortSignal)=>
    send(target,Object.freeze({buttonStep,id,ref,effect,...box}),s)
  let notify!:()=>void
  const changed=new Promise<void>(resolve=>{notify=resolve})
  let last=at,dispatched=false,confirmed=false
  const withdraw=()=>{
    if(pending.invalidated)return
    pending.invalidated=true
    closed.abort()
    o.invalidate()
  }
  pending.local='claimed'
  const detach=focus.subscribe(()=>{
    const v=revision()
    if(v===last)return
    // Before the press there is no expected mutation. Once the local check
    // has settled a later change also revokes it until NEXT takes over.
    if(!dispatched||confirmed||v===undefined||v<last)return withdraw()
    last=v
    notify()
  })
  const run=async()=>{
    if(!eligible()||!await query('prepare',until)||!eligible())return false
    o.audit('prepared')
    if(!eligible())return false
    const ok=await o.invoke({action,current:eligible,async execute(s,authorized){
      const valid=()=>!s.aborted && authorized() && eligible()
      if(dispatched||!valid()||!await focus.confirm(target)||!valid())return false
      // The native helper checks the full pair again in the same serial
      // operation as its one allowed AXPress. Admission cannot be retried.
      o.audit('dispatch')
      if(!valid())return false
      dispatched=true
      pending.local='sent'
      if(!await query('press',s)||!live())return false
      const proof=AbortSignal.any([s,signal,AbortSignal.timeout(350)])
      await Promise.race([changed,wait(255,undefined,{signal:proof})])
      if(last<=at||!live())return false
      // AppKit normally delivers value and layout events together. Require
      // a quiet revision and a new joint native read, not just a notification.
      const version=last
      await wait(24,undefined,{signal:proof})
      if(!live()||revision()!==version||!await query('confirm',proof)||
         !live()||version!==last||revision()!==last||proof.aborted)return false
      confirmed=true
      pending.local='confirmed'
      o.audit('confirmed')
      return true
    }})
    return ok && confirmed && live()
  }
  const result=run().catch(()=>false).then(ok=>{
    // A press may have taken effect even if its reply was lost. Revoke
    // that provisional result immediately, including a reversal during
    // confirmation. A declined request never authorizes a fallback.
    if(!ok&&dispatched&&!confirmed&&!signal.aborted)withdraw()
    return ok
  })
  return {until,async close(){
    // Terminate an outstanding dialog immediately on receipt. Only a press
    // already sent is allowed to drain its proof. Never replay it via NEXT.
    closed.abort()
    try{
      if(!await result||!confirmed||pending.invalidated||!live()){
        pending.local='stopped'
        o.audit('stopped')
      }
    }finally{
      detach()
      port.forget(id)
    }
  }}
}
