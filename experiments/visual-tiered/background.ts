import { Worker } from 'node:worker_threads'
import { performance } from 'node:perf_hooks'
import type { VisualFrame } from '../visual-p1/protocol.ts'
import type { Result } from '../visual-adaptive/lane.ts'
import type { MotionReport } from '../visual-p3/tracker.ts'
import { TieredLane, type Job, type Mode } from './lane.ts'
import type { RawSample } from './monitor.ts'

export interface Reply {
  readonly seq:number
  readonly generation:number
  readonly report:MotionReport
  readonly computeMs:number
  readonly threadMs:number
}

interface Options {
  mode?:Mode
  worker?:Worker
  onResult?:(diagnostic:Result, timing:{computeMs:number,threadMs:number})=>void
}

// Structured clone removes the freezes from P1–P3. Restore them before
// sharing a current report with a diagnostic callback or multiple readers.
function seal(value:unknown) {
  if(!value || typeof value!=='object' || Object.isFrozen(value)) return
  Object.freeze(value)
  for(const child of Object.values(value)) seal(child)
}

// The async boundary forwards only one job at a time. New raw samples can
// keep producing events while the worker runs. stop() cancels outstanding
// work; drain() waits without supplying additional capture opportunities.
export class BackgroundVision {
  private readonly worker:Worker
  private readonly lane:TieredLane
  private readonly output?:Options['onResult']
  private job?:Job
  private failure?:Error
  private shutdown?:Promise<number>
  private waiters:Array<()=>void>=[]
  private readonly startup:Promise<void>
  private started=false
  private resolveStartup!:()=>void

  constructor(options:Options={}) {
    this.lane=new TieredLane(options.mode)
    this.worker=options.worker??new Worker(new URL('./thread.ts',import.meta.url))
    this.output=options.onResult
    this.startup=new Promise(resolve=>{this.resolveStartup=resolve})
    this.worker.on('message',(reply:Reply|'ready')=>{
      if(this.shutdown) return
      try {
        if(reply==='ready' && !this.started) {
          this.started=true
          this.resolveStartup()
          this.pump()
          return
        }
        const job=this.job
        if(reply==='ready' || !job || job.work.seq!==reply.seq || job.work.generation!==reply.generation)
          throw Error('Unexpected motion reply')
        seal(reply.report)
        const result=this.lane.finish(job,reply.report,performance.now())
        this.job=undefined
        this.output?.(result,{computeMs:reply.computeMs,threadMs:reply.threadMs})
        this.pump()
      } catch(error) { this.fail(error) }
    })
    this.worker.once('error',error=>this.fail(error))
    this.worker.once('exit',code=>{
      if(!this.shutdown) this.fail(Error('Motion worker exited: '+code))
    })
  }

  get state() { return this.lane.state }
  async ready() { await this.startup; this.ensureOpen() }
  private ensureOpen() {
    if(this.failure) throw this.failure
    if(this.shutdown) throw Error('Closed background observer')
  }

  offer(slot:number, capturedMs:number, capture:()=>Omit<VisualFrame,'full'>|undefined, raw?:RawSample) {
    this.ensureOpen()
    try {
      const action=this.lane.offer(slot,capturedMs,capture,raw)
      this.pump()
      return action
    } catch(error) {
      this.fail(error)
      throw error
    }
  }

  private pump() {
    if(!this.started || this.job || this.shutdown) return
    this.job=this.lane.begin(performance.now())
    if(this.job) this.worker.postMessage(this.job)
    else this.notify()
  }

  read() { return this.lane.read(performance.now()) }
  since(id=0) { return this.lane.since(id) }

  private notify() {
    for(const resolve of this.waiters.splice(0)) resolve()
  }
  async drain() {
    this.ensureOpen()
    if(this.job || this.state.waiting)
      await new Promise<void>(resolve=>this.waiters.push(resolve))
    this.ensureOpen()
  }
  private fail(error:unknown) {
    if(!this.shutdown) this.failure=error instanceof Error ? error : Error('Motion worker failed')
    void this.stop()
  }
  stop() {
    if(!this.shutdown) {
      this.lane.stop()
      this.job=undefined
      this.shutdown=this.worker.terminate()
      this.resolveStartup()
      this.notify()
    }
    return this.shutdown
  }
}
