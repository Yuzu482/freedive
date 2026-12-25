import {parentPort,workerData,type MessagePort} from 'node:worker_threads'
import {performance} from 'node:perf_hooks'
import type {Focus} from '../visual-local/task.ts'
import {Inspector,type Lane,type Request} from '../visual-channels/observation.ts'
import {notify} from './capture.ts'

const {port,lens,epoch,lane,signal}:{
  port:MessagePort;lens:Focus;epoch:string;lane:Lane;signal:Int32Array
}=workerData
const reader=new Inspector(lens,epoch,lane)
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
port.once('close',()=>reader.stop())
parentPort!.postMessage('ready')
