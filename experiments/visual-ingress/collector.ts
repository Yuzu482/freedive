import {performance} from 'node:perf_hooks'
import {isMainThread} from 'node:worker_threads'
import {Grid,notify,park} from './capture.ts'
import {Writer,type Spool} from './spool.ts'
import type {Capture} from '../visual-evidence/inbox.ts'

type Source={
  unavailableUntil?:(t:number)=>number
  spool:Spool; origin:number;slots:number;endMs:number
  stopSignal:Int32Array; consumerSignal:Int32Array
  sample:(slot:number,now:number)=>Capture
  measured?:(slot:number,begin:number,end:number,cpuUs:number)=>void
}

// Clocked source for the offline instrument. A native callback could use
// Writer.acquire directly. No receipt, image comparison, history, task
// selection, display copy or inter-thread pixel transfer on this clock.
export async function collect(o:Source){
  if(isMainThread)throw Error('Source needs a dedicated worker')
  const {stopSignal,consumerSignal,origin}=o
  const writer=new Writer(o.spool)
  const grid=new Grid(o.slots,o.endMs)
  const clock=()=>performance.now()-origin
  let captured=0,waits=0
  const start=process.threadCpuUsage()
  try{
    while(!grid.closed){
      const version=Atomics.load(stopSignal,0)
      if(Atomics.load(stopSignal,1))throw Error('Collector cancelled')
      const now=clock(),wait=Math.min(o.endMs,Math.max(grid.deadline,o.unavailableUntil?.(now)??now))-now
      if(wait>0){waits++;await park(stopSignal,version,wait);continue}
      let slot:number|undefined,begin=0
      const cpu=process.threadCpuUsage()
      writer.acquire(()=>{
        begin=clock()
        if((o.unavailableUntil?.(begin)??begin)>begin)return
        slot=grid.due(begin)
        if(slot===undefined)return
        const frame=o.sample(slot,begin)
        if(frame.slot!==slot||frame.capturedMs!==begin)throw Error('Incorrect source clock')
        return frame
      })
      if(slot!==undefined){
        captured++
        notify(consumerSignal)
        const used=process.threadCpuUsage(cpu)
        o.measured?.(slot,begin,clock(),used.user+used.system)
      }
    }
    writer.finish()
    const diff=process.threadCpuUsage(start)
    return {waits,lost:grid.lost,captured,cpu:diff.user+diff.system}
  }catch(e){writer.abort();throw e}
  finally{notify(consumerSignal)}
}
