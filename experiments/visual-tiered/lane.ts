import { TileCache, type VisualFrame } from '../visual-p1/protocol.ts'
import { Cadence, MAX_STRIDE, SLOT_MS } from '../visual-adaptive/cadence.ts'
import { FRESH_MS, type Observation, type Result, type Work } from '../visual-adaptive/lane.ts'
import { ChangeProbe } from '../visual-adaptive/preview.ts'
import type { MotionReport } from '../visual-p3/tracker.ts'
import { Monitor, type FastReport, type RawSample } from './monitor.ts'

export type Mode = 'tiered' | 'parallel' | 'preview'
type Capture = ()=>Omit<VisualFrame,'full'>|undefined
interface Pending {
  slot:number
  capturedMs:number
  generation:number
  frame:VisualFrame
}
// Local worker transport only. The frame must never appear in read()/since().
export interface Job {
  readonly work:Work
  readonly frame:VisualFrame
}
const MAX_WAIT=2*SLOT_MS

// The source owns all clocks, deadlines and admission. No future cost is
// visible here. The worker can have at most one job outstanding.
export class TieredLane {
  private readonly clock=new Cadence()
  private readonly monitor=new Monitor()
  private readonly probe=new ChangeProbe()
  private cache=new TileCache()
  private readonly mode:Mode
  private last=-1
  private previous?:number
  private identity?:{epoch:string,width:number,height:number}
  private latest?:FastReport
  private motion?:Observation
  private active?:Job
  private pending?:Pending
  private generation=1
  private generationPackets=0
  private sentGeneration=0
  private lastSeq=0
  private publishFrom=0
  private encoded?:{displayUs?:number,capturedMs:number,coalesced:number,breaks:number}
  private lastCapture?:number
  private lastService?:number
  private inspecting=0
  private until=-1
  private sleeping=false
  private closed=false
  private counts={slots:0,missing:0,raw:0,gaps:0,drift:0,local:0,registeredOnly:0,limits:0,inspect:0,held:0,reseeds:0,
    paced:0,busy:0,reserved:0,sampled:0,silent:0,packets:0,abandoned:0,started:0,finished:0,
    expired:0,superseded:0}

  constructor(mode:Mode='tiered') {
    if(!['tiered','parallel','preview'].includes(mode)) throw RangeError('Invalid mode')
    this.mode=mode
  }

  get state() {
    return {...this.counts,targetMs:this.clock.targetMs,waiting:!!this.pending,running:!!this.active,
      generation:this.generation,sleeping:this.sleeping,closed:this.closed}
  }

  private advance(ms:number) {
    if(this.closed) throw Error('Closed visual observer')
    if(!Number.isFinite(ms) || ms<0 || ms<this.last) throw RangeError('Invalid local clock')
    this.last=ms
  }

  private bind(epoch:string,width:number,height:number) {
    if(typeof epoch!=='string' || !/^[a-zA-Z0-9_-]{1,64}$/.test(epoch)) throw Error('Invalid epoch')
    const stream=this.identity ??= {epoch,width,height}
    if(stream.epoch!==epoch || stream.width!==width || stream.height!==height)
      throw Error('Stream identity or geometry changed')
  }

  private cut(keepWaiting=false) {
    if(this.sentGeneration===this.generation || this.pending) {
      this.generation++
      this.counts.reseeds++
    }
    this.motion=undefined
    this.lastCapture=undefined
    if(this.pending && keepWaiting) this.pending.generation=this.generation
    else if(this.pending) {
      this.counts.abandoned++
      this.pending=undefined
    }
    this.generationPackets=Number(!!this.pending)
  }

  // At 30 Hz a job that finishes just after slot five would otherwise
  // force a chain of baseline resets. Use the single existing credit only
  // during continuous activity, with measured headroom for BOTH jobs.
  private canReserve(slot:number,now:number) {
    const work=this.active?.work, cost=this.lastService
    if(this.mode!=='tiered' || !work || this.pending || cost===undefined ||
       this.inspecting<MAX_STRIDE || work.generation!==this.generation ||
       work.capturedMs!==this.lastCapture || slot-work.slot!==MAX_STRIDE ||
       now-work.capturedMs>(MAX_STRIDE+0.5)*SLOT_MS) return false
    const elapsed=now-work.startedMs
    if(cost<(MAX_STRIDE-1)*SLOT_MS || elapsed>cost+SLOT_MS) return false
    const remaining=Math.max(0,cost-elapsed)
    return remaining<=MAX_WAIT-SLOT_MS/2 && remaining+cost<=FRESH_MS-SLOT_MS/2
  }

  // No raw input means the ordinary adaptive encoder is still available.
  // A missed fast sample cannot be reconstructed from its output.
  offer(slot:number,capturedMs:number,capture:Capture,raw?:RawSample) {
    this.advance(capturedMs)
    if(!Number.isSafeInteger(slot) || slot<0 || slot<=(this.previous??-1)) throw RangeError('Invalid source slot')
    const missing=this.previous===undefined ? 0 : slot-this.previous-1
    this.previous=slot
    this.counts.slots++
    this.counts.missing+=missing
    try {
      let hint=false
      if(raw) {
        this.bind(raw.epoch,raw.width,raw.height)
        this.counts.raw++
        // Hold the previous priority policy constant for both ablations.
        if(missing) this.probe.clear()
        hint=this.probe.inspect(raw)
        if(this.mode!=='preview') {
          const fast=this.latest=this.monitor.observe(slot,capturedMs,raw)
          this.inspecting=fast.kind==='inspect' ? this.inspecting+1 : 0
          this.counts.local+=fast.events.length
          if(fast.events[0]?.registeredOnly) this.counts.registeredOnly++
          this.counts.limits+=Number(fast.limited)
          this.counts.inspect+=Number(fast.kind==='inspect')
          if(fast.kind==='gap') { this.cut(); this.until=-1; this.counts.gaps++; hint=false }
          if(fast.drift) this.counts.drift++
          if(fast.kind==='inspect') {
            const tail=fast.events.length>1?15:fast.drift?8:2
            this.until=Math.max(this.until,slot+tail)
          }
          // Seed once at stream start. Remain awake for two extra input
          // opportunities to avoid breaking motion at a brief pause.
          if(this.mode==='tiered' && slot>this.until && (fast.kind==='quiet'||fast.kind==='local')) {
            // An initial baseline is still useful across a short, verified
            // quiet interval. Never bridge a repaint, active track or gap.
            const shortBaseline=fast.kind==='quiet' && this.generationPackets===1 &&
              this.lastCapture!==undefined && capturedMs-this.lastCapture<=(MAX_STRIDE+0.5)*SLOT_MS
            if(!shortBaseline && (!this.sleeping || this.lastCapture!==undefined)) this.cut()
            this.sleeping=true
            this.counts.held++
            return 'held'
          }
        }
      } else {
        if(this.latest) { this.monitor.suspend(); this.cut(); this.until=-1 }
        this.latest=undefined
        this.inspecting=0
        this.probe.clear()
      }
      this.sleeping=false
      if(missing) this.cut()
      let choice=this.clock.select(slot,this.active && capturedMs-this.active.work.startedMs,!!this.pending,hint)
      if(choice==='busy' && this.canReserve(slot,capturedMs)) {
        this.counts.reserved++
        choice='sample'
      }
      if(choice!=='sample') {
        this.counts[choice]++
        return choice
      }
      if(this.lastCapture!==undefined && capturedMs-this.lastCapture>(MAX_STRIDE+0.5)*SLOT_MS) this.cut()
      this.lastCapture=capturedMs
      this.counts.sampled++
      const packet=capture()
      if(!packet) {
        this.counts.silent++
        return choice
      }
      const frame=this.cache.accept(packet)
      if(!frame.source) throw Error('Missing encoder identity')
      this.bind(frame.source.epoch,frame.width,frame.height)
      if(raw && raw.displayUs!==frame.source.displayUs) throw Error('Frame and raw timestamp differ')
      const prev=this.encoded, {displayUs,coalesced,breaks}=frame.source
      if(displayUs===undefined || (prev && (prev.breaks!==breaks || prev.coalesced!==coalesced ||
          (prev.displayUs!==undefined && prev.displayUs>=displayUs)))) {
        // Already encoded. Fence stale completions but let the original
        // tracker consume the actual gap counters on this packet.
        this.motion=undefined
        this.publishFrom=frame.seq
      } else if(prev?.displayUs!==undefined &&
        Math.abs((displayUs-prev.displayUs)/1000-(capturedMs-prev.capturedMs))>SLOT_MS) this.cut()
      this.encoded={displayUs,coalesced,breaks,capturedMs}
      if(this.pending) throw Error('Waiting credit exhausted')
      this.counts.packets++
      this.generationPackets++
      this.pending={slot,capturedMs,generation:this.generation,frame}
      return choice
    } catch(error) {
      this.stop()
      throw error
    }
  }

  begin(startedMs:number):Job|undefined {
    this.advance(startedMs)
    if(this.active) throw Error('Worker busy')
    const input=this.pending
    if(!input) return
    if(startedMs-input.capturedMs>MAX_WAIT) {
      this.cut()
      return
    }
    this.pending=undefined
    const {slot,capturedMs,generation}=input
    const frame=this.sentGeneration!==generation || this.lastSeq+1!==input.frame.seq
      ? this.cache.snapshot()! : input.frame
    this.sentGeneration=generation
    this.lastSeq=frame.seq
    this.counts.started++
    const work=Object.freeze({slot,capturedMs,generation,seq:frame.seq,startedMs})
    return this.active=Object.freeze({work,frame})
  }

  finish(job:Job,report:MotionReport,finishedMs:number):Result {
    this.advance(finishedMs)
    if(!this.active || this.active!==job) throw Error('Unexpected completion')
    const {work,frame}=job
    const source=report?.original?.original?.source
    if(!source || report.seq!==work.seq || source.epoch!==frame.source!.epoch ||
      source.sample!==frame.source!.sample || source.displayUs!==frame.source!.displayUs ||
      source.breaks!==frame.source!.breaks || source.coalesced!==frame.source!.coalesced ||
      source.unchanged!==frame.source!.unchanged) {
      this.stop()
      throw Error('Wrong motion result')
    }
    this.active=undefined
    this.clock.observe(finishedMs-work.startedMs)
    this.counts.finished++
    const disposition=work.generation!==this.generation || work.seq<this.publishFrom ? 'superseded' :
      finishedMs-work.capturedMs>=FRESH_MS ? 'expired' : 'current'
    this.lastService=disposition==='current' ? finishedMs-work.startedMs : undefined
    if(disposition==='current') this.motion=Object.freeze({...work,report,finishedMs})
    else {
      this.counts[disposition]++
      if(disposition==='expired') this.cut(true)
    }
    return Object.freeze({...work,report,finishedMs,disposition})
  }

  read(now:number) {
    if(this.closed) return {}
    this.advance(now)
    return {
      fast:this.latest && now-this.latest.stamp.capturedMs<FRESH_MS ? this.latest : undefined,
      motion:this.motion && now-this.motion.capturedMs<FRESH_MS ? this.motion : undefined
    }
  }
  since(cursor=0) { return this.monitor.since(cursor) }

  stop() {
    this.closed=true
    this.monitor.clear()
    this.probe.clear()
    this.active=this.pending=this.latest=this.motion=undefined
    this.cache=new TileCache()
    this.identity=undefined
  }
}
