import {performance} from 'node:perf_hooks'
import {isMainThread} from 'node:worker_threads'
import {displayMs,notify,park,cancel} from '../visual-ingress/capture.ts'
import type {Capture} from '../visual-evidence/inbox.ts'
import {Publisher,current,type Pool,type Window,type Lane,type Offer} from './exchange.ts'

export const graceMs=4
export const takeoverMs=1
export type Sample={
  serial:number;slot:number;staged:number;at:number;end:number;cpu:number
}
type Source=Window&{
  spool:Pool;origin:number;lane:Lane;stopSignal:Int32Array;consumerSignal:Int32Array
  offer?:Offer
  sample:(slot:number,at:number)=>Capture
  measured?:(reading:Sample)=>void
  // Optional test clock restraint. Independent of images, labels and results.
  unavailableUntil?:(at:number)=>number
}

// Sleep to an absolute display deadline. A healthy primary needs no
// messages or per-frame handshakes. The second clock reads one watermark
// before it decides whether it should even ask for pixels.
export function due(next:number,lane:Lane,tookLast:boolean){
  return displayMs(next)+(lane?(tookLast?takeoverMs:graceMs):0)
}

export async function collect(o:Source){
  if(isMainThread||!Number.isFinite(o.origin))throw Error('Dedicated clock required')
  const {stopSignal,consumerSignal,origin,lane}=o
  const clock=()=>performance.now()-origin
  const writer=new Publisher(o.spool,lane,o,o.offer)
  let waits=0,published=0,copies=0,busy=0,expired=0,superseded=0,retries=0
  let next=0,last=-1,retried=-1
  const start=process.threadCpuUsage()
  try{
    while(true){
      const version=Atomics.load(stopSignal,0)
      if(Atomics.load(stopSignal,1))throw Error('Capture cancelled')
      const now=clock()
      if(now>=o.endMs)break
      next=Math.max(next,writer.next)
      const target=Math.min(o.endMs,due(next,lane,last===next-1&&last>=0))
      const available=o.unavailableUntil?.(now)??now
      const wait=Math.min(o.endMs,Math.max(target,available))-now
      if(wait>0){waits++;await park(stopSignal,version,wait);continue}
      const slot=current(now,o)
      if(slot===undefined||slot<next)throw Error('Invalid clock transition')
      if(lane&&now<due(slot,lane,last===slot-1&&last>=0)){next=slot;continue}
      next=slot+1
      if(slot<writer.next)continue
      const cpu=process.threadCpuUsage()
      const f=o.sample(slot,now)
      if(f.slot!==slot||f.capturedMs!==now)throw Error('Wrong source timestamp')
      if(!writer.stage(f))continue
      copies++
      const result=writer.commit(clock)
      // Release readers even after a lost race or rejected preparation.
      notify(consumerSignal)
      if(typeof result!=='string'){
        last=slot
        published++
        const diff=process.threadCpuUsage(cpu)
        o.measured?.({...result,staged:now,cpu:diff.user+diff.system})
      }else if(result==='busy'){
        busy++
        if(retried!==slot&&slot>=writer.next&&clock()+1<Math.min(o.endMs,displayMs(next))){
          retried=slot
          next=slot
          retries++
          waits++
          await park(stopSignal,version,1)
        }
      }else if(result==='superseded')superseded++
      else expired++
    }
    writer.finish()
    const used=process.threadCpuUsage(start)
    return {waits,published,copies,busy,expired,superseded,retries,cpu:used.user+used.system}
  }catch(e){
    writer.abort()
    cancel(stopSignal)
    throw e
  }finally{notify(consumerSignal)}
}
