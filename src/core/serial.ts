export type SerialTask={abort:AbortController,reason?:'stopped'|'replaced'|'timeout'}

/** Revoke synchronously, drain serially. Abort listeners can themselves call
 * stop, replace or close, so publish the successor before notifying the old task. */
export function serialTasks<T extends SerialTask>(timeout:number){
  let active:T|undefined
  let tail=Promise.resolve()
  function revoke(task:T|undefined,reason:NonNullable<SerialTask['reason']>){
    if(!task||task.reason)return
    task.reason=reason
    task.abort.abort()
  }
  return {
    get active(){return active},
    stop(){revoke(active,'stopped');return tail},
    schedule<R>(task:T,work:()=>Promise<R>){
      const previous=active
      active=task
      const timer=setTimeout(()=>{if(active===task)revoke(task,'timeout')},timeout)
      const result=tail.then(work).finally(()=>{
        clearTimeout(timer)
        if(active===task)active=undefined
      })
      tail=result.then(()=>{},()=>{})
      revoke(previous,'replaced')
      return result
    },
  }
}
