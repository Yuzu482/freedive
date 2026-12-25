import {Worker,isMainThread,type MessagePort} from 'node:worker_threads'
import {performance} from 'node:perf_hooks'

export const roles=['history','urgent','reserve','relay','collector'] as const
export type Role=typeof roles[number]
export type Jobs=Record<Role,{data:unknown;ports?:MessagePort[]}>
type Result=Partial<Record<Role,unknown>>
type Active={
  id:number
  ready:Set<Role>
  finished:Set<Role>
  results:Result
  start:()=>number
  resolve:(value:Result)=>void
  reject:(reason:Error)=>void
  timer:NodeJS.Timeout
}
type Response={id:number;phase:'ready'|'end';result?:unknown}

// An explicitly owned group with no persistent service or work queue.
// A new round opens only after all five roles have discarded the old one.
// The caller owns and erases the corresponding spool after run settles.
export class Crew {
  readonly #entry:URL
  readonly #configuration:unknown
  readonly #workers=new Map<Role,Worker>()
  #current?:Active
  #generation=0
  #closed?:Promise<void>

  constructor(entry:URL,configuration:unknown){
    if(!isMainThread||entry.protocol!=='file:')throw Error('Local owner required')
    this.#entry=new URL(entry)
    this.#configuration=structuredClone(configuration)
  }
  get generation(){return this.#generation}
  get busy(){return !!this.#current}
  get closed(){return !!this.#closed}
  get size(){return this.#workers.size}

  #launch(role:Role){
    const w=new Worker(this.#entry,{workerData:{role,configuration:this.#configuration}})
    this.#workers.set(role,w)
    w.on('message',message=>{
      try{this.#accept(role,message)}
      catch(e){void this.close(e instanceof Error?e:new Error('Role failure'))}
    })
    w.once('error',error=>void this.close(error))
    w.once('messageerror',()=>void this.close(Error('Unreadable worker response')))
    w.once('exit',code=>{
      if(!this.closed)void this.close(Error('Premature departure: '+role+' '+code))
    })
    return w
  }

  #accept(role:Role,message:Response){
    if(this.closed)return
    const a=this.#current
    if(!a||a.id!==message.id)throw Error('Stale worker generation')
    if(message.phase==='ready'&&!a.ready.has(role)){
      a.ready.add(role)
      if(a.ready.size===roles.length){
        const origin=a.start()
        if(!Number.isFinite(origin))throw Error('Invalid replay origin')
        for(const worker of this.#workers.values())worker.postMessage({phase:'start',id:a.id,origin})
      }
      return
    }
    if(message.phase!=='end'||a.ready.size!==roles.length||a.finished.has(role))
      throw Error('Invalid worker transition')
    a.finished.add(role)
    a.results[role]=message.result
    if(a.finished.size===roles.length){
      clearTimeout(a.timer)
      this.#current=undefined
      a.resolve(a.results)
    }
  }

  async run(jobs:Jobs,limitMs:number,start=()=>performance.now()+12):Promise<Result>{
    if(this.busy||this.closed||!Number.isFinite(limitMs)||limitMs<=0||limitMs>0x7fffffff)
      throw Error('Invalid or overlapping group')
    const id=++this.#generation
    return new Promise((resolve,reject)=>{
      const timer=setTimeout(()=>void this.close(Error('Worker deadline exceeded')),limitMs)
      this.#current={id,resolve,reject,timer,start,results:{},ready:new Set(),finished:new Set()}
      try{
        for(const role of roles){
          const {data,ports}=jobs[role]
          const w=this.#workers.get(role)??this.#launch(role)
          w.postMessage({phase:'bind',id,data},ports)
        }
      }catch(e){void this.close(e instanceof Error?e:Error('Bind failure'))}
    })
  }

  close(reason=Error('Worker group closed')){
    if(this.#closed)return this.#closed
    const a=this.#current
    if(a)clearTimeout(a.timer)
    this.#current=undefined
    const all=[...this.#workers.values()]
    this.#workers.clear()
    this.#closed=Promise.allSettled(all.map(w=>w.terminate())).then(results=>{
      const error=results.find(r=>r.status==='rejected')
      if(a)a.reject(error?.reason??reason)
      if(error)throw error.reason
    })
    return this.#closed
  }
}
