import {parentPort,workerData} from 'node:worker_threads'
import {roles,type Role} from './crew.ts'

type Execute=(origin:number)=>Promise<unknown>
type Command={id:number;phase:'bind';data:unknown}|{id:number;phase:'start';origin:number}

// Each role loads its implementation once. All per-task identities, ports,
// processors and images exist inside a single bind/execute closure.
export function serve(bind:(role:Role,data:unknown)=>Execute){
  const port=parentPort
  const role:Role=workerData?.role
  if(!port||!roles.includes(role))throw Error('Expected a dedicated local worker')
  let generation=0
  let execute:Execute|undefined,active=false
  port.on('message',async(message:Command)=>{
    const {phase,id}=message
    if(active)throw Error('Concurrent role assignment')
    if(phase==='bind'&&id===generation+1&&!execute){
      execute=bind(role,message.data)
      generation=id
      port.postMessage({id,phase:'ready'})
      return
    }
    if(phase!=='start'||id!==generation||!execute||!Number.isFinite(message.origin))
      throw Error('Invalid assignment sequence')
    active=true
    const result=await execute(message.origin)
    execute=undefined
    active=false
    port.postMessage({id,phase:'end',result})
  })
}
