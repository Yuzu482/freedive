import {performance} from 'node:perf_hooks'
import type {MessagePort} from 'node:worker_threads'
import type {Focus} from '../visual-local/task.ts'
import type {Inspector,Lane,Request} from '../visual-channels/observation.ts'
import type {Standby,Assignment} from '../visual-ingress/reserve.ts'
import type {Spool} from '../visual-ingress/spool.ts'
import {notify} from '../visual-ingress/capture.ts'

type Configuration={port:MessagePort;signal:Int32Array;lens:Focus;epoch:string;spool?:Spool}
type Binding={stop():void}

function lifetime(port:MessagePort,reader:Binding){
  const settled=new Promise<void>(resolve=>{
    port.once('close',()=>{
      port.removeAllListeners('message')
      reader.stop()
      resolve()
    })
  })
  return ()=>settled
}

// Reuse the isolate, never the inspector, focus, spool or token sequence.
// The relay closes the port only after all receipts have been consumed.
export function bindReader(lane:Lane,{port,signal,lens,epoch}:Configuration,Impl:typeof Inspector){
  const reader=new Impl(lens,epoch,lane)
  const end=lifetime(port,reader)
  port.on('message',({job,origin}:{job:Request;origin:number})=>{
    const begin=process.threadCpuUsage()
    const clock=()=>performance.now()-origin
    const entered=clock()
    const reply=reader.inspect(job,clock)
    const diff=process.threadCpuUsage(begin)
    const transfer=[reply.pixels]
    if(reply.seed)transfer.push(reply.seed)
    port.postMessage({reply,entered,cpu:(diff.user+diff.system)/1000},transfer)
    notify(signal)
  })
  return end
}
export function bindReserve({port,signal,spool,lens}:Configuration,Impl:typeof Standby){
  if(!spool)throw Error('Missing standby spool')
  const reader=new Impl(spool,lens)
  const end=lifetime(port,reader)
  port.on('message',(job:Assignment)=>{
    const begin=process.threadCpuUsage()
    const result=reader.inspect(job,()=>performance.now()-job.origin)
    const diff=process.threadCpuUsage(begin)
    port.postMessage({...result,cpu:diff.user+diff.system})
    notify(signal)
  })
  return end
}
