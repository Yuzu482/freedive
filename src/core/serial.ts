export type SerialTask={abort:AbortController,reason?:'stopped'|'replaced'|'timeout'}

type TaskAdapter<T extends SerialTask,R>={
  timeout:number
  errors:{busy:string,closed:string}
  faulted():boolean
  validate(goal:string):void
  create():T
  execute(task:T,goal:string):Promise<R>
}

/** One writer per host. Admission, synchronous revocation and draining are
 * shared. Each adapter still owns its identities, audit and outcome format. */
export function serialTasks<T extends SerialTask,R>(adapter:TaskAdapter<T,R>){
  let active:T|undefined
  let closed=false
  let tail=Promise.resolve()
  function revoke(task:T|undefined,reason:NonNullable<SerialTask['reason']>){
    if(!task||task.reason)return
    task.reason=reason
    task.abort.abort()
  }
  function stop(){
    revoke(active,'stopped')
    return tail
  }
  function start(goal:string,replace:boolean){
    if(closed||adapter.faulted())throw Error(adapter.errors.closed)
    adapter.validate(goal)
    if(active&&!replace)throw Error(adapter.errors.busy)
    const task=adapter.create()
    const previous=active
    active=task
    const timer=setTimeout(()=>{if(active===task)revoke(task,'timeout')},adapter.timeout)
    // Even a queued task revoked before startup must settle in its adapter.
    // An aborted write may still need a receipt, readback or session disposal.
    const result=tail.then(()=>adapter.execute(task,goal)).finally(()=>{
      clearTimeout(timer)
      if(active===task)active=undefined
    })
    tail=result.then(()=>{},()=>{})
    // Abort listeners can call stop/replace/close. Publish the new tail first.
    revoke(previous,'replaced')
    return result
  }
  return {
    get active(){return active},
    get closed(){return closed},
    get busy(){return !!active},
    current:(task:T)=>active===task && !task.reason && !closed && !adapter.faulted(),
    submit:(goal:string)=>start(goal,false),
    replace:(goal:string)=>start(goal,true),
    stop,
    close(){closed=true;return stop()},
  }
}
