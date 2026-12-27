export interface ReviewOptions {
  readonly signal:AbortSignal
  /** Confirm the exact task and pending operation before and after each wait. */
  current():boolean
  settle(signal:AbortSignal):Promise<boolean>
  revalidate(signal:AbortSignal):Promise<boolean>
  /** Append the release synchronously. Throw if the append cannot commit. */
  record():void
  onDiscard?():void
  cleanup?():void
}

export interface Review {
  readonly signal:AbortSignal
  readonly confirmed:boolean
  confirm(cancel:AbortSignal):Promise<boolean>
}

// TypeScript accepts async functions in void callback positions. An
// outstanding audit promise cannot serve as a synchronous receipt.
function synchronous(callback:()=>void){
  try{
    const result:unknown=callback()
    if(typeof (result as PromiseLike<unknown>|undefined)?.then!=='function')return result!==false
    void Promise.resolve(result).catch(()=>{})
  }catch{/* A failing hook cannot grant access. */}
  return false
}

/**
 * One human answer can join one plan. The host must still check its own
 * permission, identity and freshness guards at dispatch. No action runs here.
 */
export function createReview({signal:source,current:isCurrent,settle,revalidate,record,onDiscard,cleanup}:ReviewOptions):Review{
  const stop=new AbortController()
  const signal=AbortSignal.any([source,stop.signal])
  let attempt:AbortSignal|undefined
  let accepted=false
  const detach=()=>{
    const callback=cleanup
    cleanup=undefined
    return !callback || synchronous(callback)
  }
  // A provider that ignores cancellation must not keep an answer pending.
  let discard!:()=>void
  const interrupted=new Promise<false>(resolve=>{
    discard=()=>{
      resolve(false)
      detach()
      if(onDiscard)synchronous(onDiscard)
    }
  })
  if(signal.aborted)discard()
  else signal.addEventListener('abort',discard,{once:true})

  return Object.freeze({
    signal,
    get confirmed(){return accepted && !signal.aborted && !attempt?.aborted},
    async confirm(cancel:AbortSignal){
      if(attempt || signal.aborted)return false
      attempt=cancel
      const abort=()=>stop.abort()
      if(cancel.aborted)abort()
      else cancel.addEventListener('abort',abort,{once:true})
      const current=()=>!signal.aborted && isCurrent()===true && !signal.aborted
      try{
        if(!current() || await Promise.race([settle(signal),interrupted])!==true || !current())return false
        if(await Promise.race([revalidate(signal),interrupted])!==true || !current())return false
        if(!synchronous(record) || !current() || !detach() || !current())return false
        signal.removeEventListener('abort',discard)
        accepted=true
        return true
      }catch{return false}
      finally{
        cancel.removeEventListener('abort',abort)
        if(!accepted)abort()
      }
    }
  })
}
