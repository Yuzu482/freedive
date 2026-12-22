import type {ButtonChange,PendingButton} from './button-effect.js'
import type {FocusSource,FocusTarget} from './focus.js'

export type Preview={phase:'observed'|'invalidated',effect:ButtonChange,samples:number}
type Options={
  focus:FocusSource
  target:FocusTarget
  id:string
  pending:PendingButton
  signal:AbortSignal
  current:()=>boolean
  publish:(update:Preview)=>void
  transferred?:()=>boolean
}

// The only clock which can start a sample is a change of this window after
// dispatch. Two equal reads, on one revision, must complete before NEXT. A
// later notification withdraws the provisional result. No waiting on stop.
export function observeButton({focus,target,id,pending,signal,current,publish,transferred}:Options){
  const port=focus.button
  const {pid,window_id}=target
  const revision=()=>focus.revision?.(pid,window_id)
  const abort=new AbortController()
  let detach:(()=>void)|undefined
  let timer:NodeJS.Timeout|undefined,deadline:NodeJS.Timeout|undefined
  let baseline:number|undefined,seen:number|undefined
  let samples=0,reading=false,released=false
  const forget=()=>{
    if(released)return
    released=true
    try{port?.forget(id)}catch{/* native pins also expire */}
  }
  const stop=()=>{
    if(abort.signal.aborted)return
    abort.abort()
    clearTimeout(timer)
    clearTimeout(deadline)
    signal.removeEventListener('abort',stop)
    try{detach?.()}catch{/* no control over NEXT */}
    forget()
  }
  const live=()=>!abort.signal.aborted&&!signal.aborted&&focus.current()===target&&focus.button===port&&current()
  const eligible=(effect:ButtonChange)=>{
    const plan=pending.plan
    switch(effect){
      case 'button-state':return plan.direct!==undefined
      case 'linked-state':return !!plan.marker
      case 'content':return plan.content
      case 'overlay':return true
      default:return false
    }
  }
  const start=performance.now()
  const schedule=(ms:number,previous?:ButtonChange)=>{
    clearTimeout(timer)
    if(samples>=3||performance.now()-start>=800)return stop()
    timer=setTimeout(()=>{void sample(previous).catch(stop)},ms)
  }
  const sample=async(previous?:ButtonChange)=>{
    if(!port||!live()||seen===undefined||seen===baseline||
       samples>=3||performance.now()-start>=800)return stop()
    // A native change can precede JS notification delivery. Never carry
    // a first sample across that boundary or run ahead of the event.
    if(revision()!==seen)return
    reading=true
    const version=seen
    const timeout=setTimeout(stop,110)
    let effect:ButtonChange|'unchanged'|undefined
    try{effect=await port.read(id,++samples,abort.signal)}
    finally{clearTimeout(timeout);reading=false}
    if(!live()||performance.now()-start>=800)return stop()
    if(seen!==revision())return
    if(version!==seen)return schedule(12)
    // A press may notify before its effect. Allow one clean negative to
    // wait for a *new* revision, leaving two samples. Never poll or retry
    // an ambiguous/failed read.
    if(effect==='unchanged' && samples===1)return
    if(!effect||effect==='unchanged'||!eligible(effect))return stop()
    if(!previous)return schedule(24,effect)
    if(effect!==previous)return stop()
    clearTimeout(deadline)
    pending.observed=effect
    publish({phase:'observed',effect,samples})
    // The optional second-action guard takes over both the native pin and
    // subscription synchronously. It verifies the expected change itself.
    if(transferred?.()){
      released=true
      return stop()
    }
    // Retain the subscription only, so a reversal during the rest of the
    // receipt wait is visible immediately. No further reads on this pin.
    forget()
  }
  const changed=()=>{
    try{
      if(!live())return stop()
      const version=revision()
      if(version===undefined||baseline===undefined||version<baseline)return stop()
      if(version===baseline||version===seen)return
      seen=version
      if(pending.observed){
        pending.invalidated=true
        try{publish({phase:'invalidated',effect:pending.observed,samples})}finally{stop()}
      }else if(!reading)schedule(12)
    }catch{stop()}
  }
  try{
    baseline=revision()
    if(!port||!focus.subscribe||!live()||!Number.isSafeInteger(baseline)){stop();return stop}
    signal.addEventListener('abort',stop,{once:true})
    deadline=setTimeout(stop,800)
    detach=focus.subscribe(changed)
    if(abort.signal.aborted)detach()
  }catch{stop()}
  return stop
}
