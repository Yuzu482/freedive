import {pipes,lender,subscribe} from '../../experiments/visual-cadence/leases.ts'

// All channels belong to one clip. Only transferable message ports and
// an acknowledgement table are added. No pixel data in the ledger.
export function connect(jobs,pool){
  const bus=pipes(pool)
  const a=jobs.collector,b=jobs.reserve,c=jobs.relay
  b.data.camera={...a.data,lend:bus.senders[1]}
  a.data.lend=bus.senders[0]
  b.data.read=bus.readers[1]
  c.data.read=bus.readers[0]
  a.ports=bus.senders[0].ports
  b.ports.push(...bus.senders[1].ports,...bus.readers[1].ports)
  c.ports.push(...bus.readers[0].ports)
  return {
    totals(){
      const pending=[0,0]
      let sent=0
      for(let i=0;i<bus.ledger.length;i+=4){
        const count=Atomics.load(bus.ledger,i)
        sent+=count
        for(const j of [0,1]){
          const credit=count-Atomics.load(bus.ledger,i+2+j)
          if(credit!==0&&credit!==1)throw Error('Unbounded loan backlog')
          pending[j]+=credit
        }
      }
      return {sent,pending}
    },
    close(){
      for(const agent of [...bus.senders,...bus.readers])for(const p of agent.ports)p.close()
      bus.ledger.fill(0)
    }
  }
}

export function capturePlane(data,lane,bind){
  if(!data.lend)return bind(data,lane)
  const upstream=lender(data.lend,data.spool)
  const task=bind(data,lane,upstream.offer)
  return async origin=>{
    let result
    try{result=await task(origin)}
    finally{
      const stats=upstream.stop()
      if(result)result.loans=stats
    }
    return result
  }
}
export function viewing(data,side,start){
  if(!data.read)return start()
  const stop=subscribe(data.read,data.spool,side)
  const task=start()
  return async origin=>{
    let result
    try{result=await task(origin)}
    finally{
      const stats=stop()
      if(result)result.handles=stats
    }
    return result
  }
}
