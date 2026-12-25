import {parentPort,workerData} from 'node:worker_threads'
import {performance} from 'node:perf_hooks'
import {Inspector,type Request} from './observation.ts'

const port=parentPort
if(!port)throw Error('Inspection worker needs a port')
const reader=new Inspector(workerData.lens,workerData.epoch,workerData.lane)
port.on('message',({job,origin}:{job:Request;origin:number})=>{
  const begin=process.threadCpuUsage()
  const reply=reader.inspect(job,()=>performance.now()-origin)
  const diff=process.threadCpuUsage(begin)
  const transfer=[reply.pixels]
  if(reply.seed)transfer.push(reply.seed)
  port.postMessage({reply,cpu:(diff.user+diff.system)/1000},transfer)
})
port.once('close',()=>reader.stop())
port.postMessage('ready')
