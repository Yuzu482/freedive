import {Buffer} from 'node:buffer'
import {identity,check,tooOld,MAX_FRAMES,type Capture,type Domain} from '../visual-evidence/inbox.ts'
import {SLOT_MS} from '../visual-adaptive/cadence.ts'
import {RetainingInbox} from '../visual-evidence/capture/trail.ts'
import {marker} from '../visual-evidence/evidence.ts'
import {Journal} from './journal.ts'
import {Pressure} from './pressure.ts'
import {adjacent,equal,received,type Request,type Reply,type Stamp,type Lane} from './observation.ts'

export type Policy='latest'|'fifo'|'dual'
type Flight={request:Request;mark:Stamp;start:number;prior?:Stamp;waiting:number;loan?:number}
type Channel={sent:number;flight?:Flight;previous?:Stamp;reset:boolean;slow:number;estimate:number}
const channel=():Channel=>({sent:0,reset:false,slow:0,estimate:0})
type Clock=()=>number
const snapshot=(f:Capture,pixels:Uint8Array):Capture=>{
  pixels.set(f.raw.pixels)
  const {scope,revision,sourceMs,capturedMs,slot,raw}=f
  const {height,width,epoch,sample,displayUs,coalesced,breaks}=raw
  return {scope,revision,sourceMs,capturedMs,slot,raw:{height,width,epoch,sample,displayUs,coalesced,breaks,pixels}}
}

// Single owner of admission, publication, receipts and cursors. One worker
// credit in each lane. While idle the history inspector also serves live
// recognition. Extra inspection is dispatched only behind older work.
export class Channels {
  private readonly mode:Policy
  private readonly domain:Domain
  private readonly bytes:number
  private readonly inbox:RetainingInbox
  private readonly journal=new Journal()
  private readonly pressure:Pressure
  private readonly lanes={history:channel(),urgent:channel()}
  private readonly spare:Uint8Array[]=[]
  private latest?:Stamp
  private live?:Capture
  private prior?:Capture
  private offered?:ReturnType<typeof check>
  private displayed=-1
  private invalid=-1
  private clock=-1
  private stopped=false
  private readonly totals={published:0,urgent:0,primes:0,provisional:0,obsolete:0,extraBytes:0,shed:0,
    copyBytes:0,adoptedBytes:0,transferBytes:0,displayBytes:0}

  constructor(d:Domain,mode:Policy='dual',preferQuiet=true){
    if(!['dual','latest','fifo'].includes(mode))throw Error('Invalid scheduling policy')
    this.mode=mode
    this.pressure=new Pressure(preferQuiet)
    this.domain=identity(d,d.epoch)
    this.bytes=d.width*d.height*4
    this.inbox=new RetainingInbox(this.domain,mode==='latest'?1:MAX_FRAMES)
  }
  get state(){
    return Object.freeze({...this.totals,latest:this.latest?.slot,presented:this.displayed,
      active:this.lanes.urgent.flight!==undefined,closed:this.stopped,queue:this.inbox.state})
  }
  private advance(now:number){
    if(this.stopped||!Number.isFinite(now)||now<0||now<this.clock)throw Error('Invalid scheduler clock')
    this.clock=now
    return now
  }
  private copy(f:Capture,storage?:Uint8Array) {
    if(!storage){storage=new Uint8Array(this.bytes);this.totals.extraBytes+=this.bytes}
    this.totals.copyBytes+=this.bytes
    return snapshot(f,storage)
  }
  // Ordinary offers are copied. Only an internal source exchange gives
  // the scheduler exclusive ownership of the just-checked private raster.
  offer(f:Capture,source?:import('../visual-ingress/spool.ts').Reader){
    try{
      this.advance(f.capturedMs)
      this.offered=check(f,this.domain,this.offered)
      const m=marker(f)
      this.journal.offer(m)
      this.inbox.offer(f)
      if(m.displayUs===undefined||this.latest&&(m.sourceMs<this.latest.sourceMs||
          this.latest.slot===this.invalid&&m.sourceMs===this.latest.sourceMs)||
        this.live&&m.sourceMs===this.live.sourceMs&&Buffer.compare(f.raw.pixels,this.live.raw.pixels)!==0)
        this.invalid=m.slot
      this.latest=m
      if(this.mode==='dual'){
        this.pressure.sample(this.live,f,this.lanes.history.slow>0)
        const reuse=this.prior?.raw.pixels
        this.prior=this.live
        if(source){
          this.live=source.exchange(f,reuse??new Uint8Array(this.bytes))
          this.totals.adoptedBytes+=this.bytes
          if(!reuse)this.totals.extraBytes+=this.bytes
        }else this.live=this.copy(f,reuse)
      }
    }catch(e){this.stop();throw e}
  }
  private begin(lane:Lane,frame:Capture,reset:boolean,now:number,waiting:number,seed?:Capture,loan?:number) {
    const c=this.lanes[lane]
    if(c.flight)throw Error('Inspector already occupied')
    const request:Request=Object.freeze({lane,frame,token:++c.sent,reset,seed})
    this.totals.transferBytes+=(seed?2:1)*this.bytes
    const prior=seed?marker(seed):reset?undefined:c.previous
    c.flight={request,prior,mark:marker(frame),start:now,waiting,loan}
    c.reset=false
    return request
  }

  // Caller owns a reusable destination. Nothing is published until the
  // entire raster has been copied. No queued notification can alias it.
  // Call again after each completion, including after the final capture.
  dispatch(clock:Clock,destination:Uint8Array,holdHistory=false){
    try{
      const start=this.advance(clock())
      if(!(destination instanceof Uint8Array)||destination.byteLength!==this.bytes||
        !(destination.buffer instanceof ArrayBuffer))throw Error('Invalid picture surface')
      const head=this.latest,history=this.lanes.history,urgent=this.lanes.urgent
      const jobs:Request[]=[]
      let shown:number|undefined
      let loan=holdHistory?undefined:this.inbox.take(start)
      // Never infer sustained overload from one pause or from queue length.
      // When three consecutive services exceed the frame period and the
      // remaining slack is short, retire a prefix in ONE explicit gap.
      // RetainingInbox still returns the independent pixel traces. No
      // skipped packet is silently charged as an inspected observation.
      const shed:number[]=[]
      const trim=this.mode==='dual'&&loan?
        this.pressure.retire(history.slow,history.estimate,start,loan.frame,loan.queued):0
      if(trim){
        while(loan&&shed.length<trim){
          shed.push(loan.frame.slot)
          this.inbox.release(loan.token,loan.frame.raw.pixels.buffer as ArrayBuffer,false)
          loan=this.inbox.take(start)
        }
        this.totals.shed+=shed.length
        history.slow=0
      }
      const source=this.live??loan?.frame
      const publish=head&&source&&source.slot===head.slot&&this.displayed<head.slot&&
        head.slot!==this.invalid&&head.displayUs!==undefined&&!tooOld(head,start)
      if(publish&&source){
        destination.set(source.raw.pixels)
        this.totals.displayBytes+=this.bytes
      }
      const sorted=loan?.frame.slot??history.flight?.mark.slot
      const lag=holdHistory||sorted!==undefined&&head&&sorted<head.slot
      // Give an inspector that consistently returns obsolete hints a
      // four-slot cooldown. Raw pictures have no such throttle.
      const retry=urgent.slow<3||!head||head.slot>=(urgent.previous?.slot??-1)+4
      if(this.live&&head&&(publish||this.displayed===head.slot)&&lag&&!urgent.flight&&retry&&
         (urgent.previous?.slot??-1)<head.slot&&!tooOld(head,this.clock)){
        const resume=!urgent.reset&&urgent.previous&&adjacent(urgent.previous,head)
        const p=this.prior
        // suspend clears candidate state but deliberately keeps the
        // worker's monotonic watermark. Never re-send that same slot.
        const seed=!resume&&p&&p.slot>(urgent.previous?.slot??-1)&&p.slot!==this.invalid&&
          adjacent(marker(p),head)&&!tooOld(p,this.clock)?
          this.copy(p,this.spare.pop()):undefined
        const frame=this.copy(this.live,this.spare.pop())
        this.totals.urgent++
        if(seed)this.totals.primes++
        jobs.push(this.begin('urgent',frame,!resume,this.clock,0,seed))
      }
      if(loan){
        const job=this.begin('history',loan.frame,history.reset,start,loan.queued,undefined,loan.token)
        jobs.push(job)
      }
      // Charge all synchronous preparation up to the caller's handoff.
      // The caller sees the complete surface before starting either job.
      if(head&&publish){
        const done=this.advance(clock())
        if(this.journal.present(head,done)){
          this.displayed=head.slot
          this.totals.published++
          shown=done
        }
      }
      return {picture:shown===undefined?undefined:{slot:head!.slot,deliveredMs:shown},jobs,shed}
    }catch(e){this.stop();throw e}
  }

  complete(job:Request,reply:Reply,now:number){
    try{
      this.advance(now)
      const {lane,token}=job,c=this.lanes[lane],f=c.flight
      const good=(buf:ArrayBuffer)=>buf instanceof ArrayBuffer&&buf.byteLength===this.bytes
      if(!f||f.request!==job||reply.lane!==lane||reply.token!==token||!equal(reply.mark,f.mark)||
         !good(reply.pixels)||!!reply.seed!==!!job.seed||reply.seed&&(!good(reply.seed)||reply.seed===reply.pixels)||
         !Number.isFinite(reply.start)||!Number.isFinite(reply.result.deliveredMs)||
         reply.start<f.start||reply.start>reply.result.deliveredMs||reply.result.deliveredMs>now)
        throw Error('Invalid inspection receipt')
      const result=received(f.mark,reply.result,now,f.prior)
      const disposition=this.journal.commit(lane,f.mark,result)
      const elapsed=now-f.start
      c.estimate=c.estimate ? .75*c.estimate+.25*elapsed : elapsed
      c.slow=elapsed>SLOT_MS&&(lane==='history'||disposition==='superseded')?Math.min(3,c.slow+1):0
      if(lane==='history')this.inbox.release(f.loan!,reply.pixels,result.kind!=='gap')
      else {
        this.spare.push(new Uint8Array(reply.pixels))
        if(reply.seed)this.spare.push(new Uint8Array(reply.seed))
        if(disposition==='provisional')this.totals.provisional++
        if(disposition==='superseded')this.totals.obsolete++
      }
      c.previous=f.mark
      c.reset=result.withdraw||lane==='urgent'&&result.kind==='gap'
      c.flight=undefined
      return {lane,slot:f.mark.slot,head:this.latest!.slot,waiting:f.waiting,
        start:reply.start,sent:f.start,finished:reply.result.deliveredMs,disposition,result}
    }catch(e){this.stop();throw e}
  }
  read(latest:Stamp,now:number){return this.journal.read(latest,this.advance(now))}
  since(cursor:number,now:number){return this.journal.since(cursor,this.advance(now))}
  losses(after:number,now:number){return this.inbox.losses(after,this.advance(now))}
  stop(){
    if(this.stopped)return
    this.stopped=true
    this.inbox.stop()
    this.journal.stop()
    this.live?.raw.pixels.fill(0)
    this.prior?.raw.pixels.fill(0)
    for(const data of this.spare)data.fill(0)
    this.spare.length=0
    this.live=this.prior=undefined
    this.lanes.history.flight=this.lanes.urgent.flight=undefined
  }
}
