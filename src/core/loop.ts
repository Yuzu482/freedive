/** A proposal is prepared by the trusted adapter from one observation.
 * The key identifies the effect, not the transient handle used to request it.
 * Only the adapter's summary is included in subsequent planning history. */
export type LoopProposal<A> = Readonly<
  | {kind:'action',key:string,action:A,summary:string,current:()=>boolean}
  | {kind:'done',current:()=>boolean}
  | {kind:'blocked',message?:string}
>

export type LoopOptions<A> = Readonly<{
  signal:AbortSignal
  /** Remaining action budget. A final observation is allowed at zero. */
  limit:number
  /** For one explicit user instruction that ends at its verified readback. */
  single?:boolean
  propose:(history:readonly string[],signal:AbortSignal)=>Promise<LoopProposal<A>>
  /** The executor owns approval and readback. Recheck current immediately
   * before dispatch, including after any asynchronous approval. */
  execute:(action:A,current:()=>boolean,signal:AbortSignal)=>Promise<{verified:boolean,message?:string,
    /** Only for a retired proposal before dispatch. Never retry an unknown write. */
    reobserveBeforeDispatch?:true}>
  confirmDone:(current:()=>boolean,signal:AbortSignal)=>Promise<boolean>
}>

export type LoopResult = Readonly<{
  ok:boolean
  reason:'done'|'blocked'|'stale'|'cancelled'|'duplicate'|'limit'|'unverified'|'unconfirmed'
  history:readonly string[]
  message?:string
}>

/** Runs one task scope. Calls drain serially, including after cancellation.
 * An adapter error (notably an audit failure) propagates to the host. */
export async function runLoop<A>({signal,limit,single,propose,execute,confirmDone}:LoopOptions<A>):Promise<LoopResult>{
  if(!Number.isSafeInteger(limit)||limit<0||limit>10)throw new RangeError('invalid-loop-limit')
  const seen=new Set<string>()
  let reobserved=false
  let history:readonly string[]=Object.freeze([])
  const finish=(reason:LoopResult['reason'],message?:string):LoopResult=>
    Object.freeze({ok:reason==='done',reason,history,...(message===undefined?{}:{message})})
  while(!signal.aborted){
    const step=await propose(history,signal)
    if(signal.aborted)return finish('cancelled')
    if(step?.kind==='blocked')return finish('blocked',step.message)
    if(step?.kind!=='done' && step?.kind!=='action')return finish('blocked')
    const check=step.current
    // An old callback must not regain authority when the next view appears.
    let open=true
    const current=()=>{
      if(!open||signal.aborted)return false
      open=check()===true
      return open&&!signal.aborted
    }
    try{
      if(typeof check!=='function'||!current())return finish(signal.aborted?'cancelled':'stale')
      if(step.kind==='done'){
        const accepted=await confirmDone(current,signal)
        if(signal.aborted)return finish('cancelled')
        if(accepted!==true)return finish('unconfirmed')
        return finish(current()?'done':'stale')
      }
      const {key,summary,action}=step
      if(action==null||typeof key!=='string'||!key.trim()||typeof summary!=='string'||!summary.trim())return finish('blocked')
      if(seen.has(key))return finish('duplicate')
      if(history.length>=limit)return finish('limit')
      const result=await execute(action,current,signal)
      if(result?.verified===false && result.reobserveBeforeDispatch===true && !reobserved && !single && current()){
        reobserved=true
        continue
      }
      // A write can legitimately change the observed revision. Only its
      // independent verification can establish progress, even during stop.
      if(result?.verified!==true)return finish(signal.aborted?'cancelled':'unverified',result?.message)
      seen.add(key)
      history=Object.freeze([...history,summary])
      if(signal.aborted)return finish('cancelled')
      if(single===true)return finish('done')
    }finally{open=false}
  }
  return finish('cancelled')
}
