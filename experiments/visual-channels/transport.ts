import {Worker} from 'node:worker_threads'
import type {Focus} from '../visual-local/task.ts'
import type {Lane,Request,Reply} from './observation.ts'

type Receipt=(job:Request,reply:Reply,cpu:number)=>void
type Port={thread:Worker;pending?:Request;started:boolean;ready:Promise<void>;cancel:()=>void}

// The parent keeps opaque tickets. Their pixel stores detach on post.
// Only the two transfer credits and the worker's own local history are live.
export class Inspectors {
  private readonly ports=new Map<Lane,Port>()
  private shutdown?:Promise<void>
  constructor(lens:Focus,epoch:string,dual:boolean,receive:Receipt,fail:(reason:Error)=>void){
    const lanes:Lane[]=dual?['history','urgent']:['history']
    const failure=(error:unknown)=>{
      if(this.shutdown)return
      void this.stop()
      fail(error instanceof Error?error:Error('Inspection worker failed'))
    }
    try{
      for(const lane of lanes){
        const thread=new Worker(new URL('./worker.ts',import.meta.url),{workerData:{lens,epoch,lane}})
        let resolve!:()=>void
        const ready=new Promise<void>(r=>{resolve=r})
        const p:Port={thread,started:false,ready,cancel:resolve}
        this.ports.set(lane,p)
        thread.on('message',m=>{
          if(this.shutdown)return
          try{
            if(m==='ready'&&!p.started){
              p.started=true
              resolve()
              return
            }
            const job=p.pending
            if(!job||!p.started||job.lane!==lane||!m.reply||m.reply.lane!==lane||
              m.reply.token!==job.token||!Number.isFinite(m.cpu)||m.cpu<0)
              throw Error('Unexpected inspection message')
            p.pending=undefined
            receive(job,m.reply,m.cpu)
          }catch(e){failure(e)}
        })
        thread.once('error',failure)
        thread.once('exit',()=>failure(Error('Inspection worker stopped')))
      }
    }catch(e){void this.stop();throw e}
  }
  async ready(){
    await Promise.all([...this.ports.values()].map(p=>p.ready))
    if(this.shutdown)throw Error('Inspectors have stopped')
  }
  submit(job:Request,origin:number){
    const port=this.ports.get(job.lane)
    if(this.shutdown||!port?.started||port.pending||!Number.isFinite(origin))
      throw Error('Invalid inspection dispatch')
    const transfer=[job.frame.raw.pixels.buffer as ArrayBuffer]
    if(job.seed)transfer.push(job.seed.raw.pixels.buffer as ArrayBuffer)
    port.pending=job
    port.thread.postMessage({job,origin},transfer)
  }
  stop(){
    if(!this.shutdown){
      const workers=[...this.ports.values()]
      for(const p of workers){p.cancel();p.pending=undefined}
      this.shutdown=Promise.all(workers.map(p=>p.thread.terminate())).then(()=>{})
    }
    return this.shutdown
  }
}
