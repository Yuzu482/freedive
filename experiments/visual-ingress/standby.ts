import {parentPort,workerData,type MessagePort} from 'node:worker_threads'
import {performance} from 'node:perf_hooks'
import {notify} from './capture.ts'
import {Standby,type Assignment} from './reserve.ts'

const {signal,spool,lens}=workerData
const port:MessagePort=workerData.port
const reader=new Standby(spool,lens)
port.on('message',(job:Assignment)=>{
  const begin=process.threadCpuUsage()
  const result=reader.inspect(job,()=>performance.now()-job.origin)
  const diff=process.threadCpuUsage(begin)
  port.postMessage({...result,cpu:diff.user+diff.system})
  notify(signal)
})
port.once('close',()=>reader.stop())
parentPort!.postMessage('ready')
