import { parentPort } from 'node:worker_threads'
import { MotionComputer } from './compute.ts'
import type { Job } from './lane.ts'
import type { Reply } from './background.ts'

if(!parentPort) throw Error('Motion requires a worker thread')
const channel=parentPort
const computer=new MotionComputer()
channel.on('message',(job:Job)=>{
  const cpu=process.threadCpuUsage(),start=performance.now()
  const report=computer.accept(job)
  const computeMs=performance.now()-start,used=process.threadCpuUsage(cpu)
  const {seq,generation}=job.work
  const reply:Reply={seq,generation,report,computeMs,threadMs:(used.user+used.system)/1000}
  channel.postMessage(reply)
})
channel.once('close',()=>computer.stop())
channel.postMessage('ready')
