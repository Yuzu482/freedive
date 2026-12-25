import type {Input} from '../visual-local/observer.ts'
import type {Focus} from '../visual-local/task.ts'

// Local observation only. Capture precedes rate selection and analysis.
// Source PTS, actual capture and consumption are different clocks/instants.
export type Capture=Omit<Input,'fast'>
export type Domain=Pick<Focus,'scope'|'revision'|'width'|'height'>&{readonly epoch:string}
// Same hard deadline as the adaptive lane. The offline contract test
// locks the two values without loading the motion tracker into capture.
export const FRESH_MS=250
export const MAX_CONFIRM_MS=140
// Frames can support an immediate observation until the source deadline.
// Delayed confirmation still has its own, shorter limit.
export const MAX_FRAMES=Math.ceil(FRESH_MS*30/1000) // plus one transfer in flight
export type Loss=Readonly<{overrun:number;expired:number;cut:number}>
export interface Loan {
  readonly token:number
  readonly frame:Capture
  readonly dropped:Loss
  readonly queued:number
  readonly sentMs:number
}
type Last={slot:number;sample:number;breaks:number;coalesced:number;capturedMs:number}
const zero=()=>({overrun:0,expired:0,cut:0})
const counter=(n:number)=>Number.isSafeInteger(n)&&n>=0

export function identity(lens:Pick<Focus,'scope'|'revision'|'width'|'height'>,epoch:string):Domain {
  const {scope,revision,width,height}=lens
  if(!scope||!counter(revision)||!counter(width)||!counter(height)||!width||!height||
    width>1280||height>960||typeof epoch!=='string'||!/^[A-Za-z0-9_-]{1,64}$/.test(epoch))
    throw RangeError('Invalid capture domain')
  return Object.freeze({scope,revision,width,height,epoch})
}

export function check(frame:Capture,domain:Domain,prior?:Last):Last {
  const {raw,scope,revision,slot,capturedMs,sourceMs}=frame
  const {sample,coalesced,breaks,pixels,epoch,width,height,displayUs}=raw
  if(domain.scope!==scope||domain.revision!==revision||domain.width!==width||
    domain.height!==height||domain.epoch!==epoch||![slot,sample,coalesced,breaks].every(counter)||
    sample<=coalesced||!Number.isFinite(capturedMs)||!Number.isFinite(sourceMs)||sourceMs<0||
    capturedMs<0||sourceMs>capturedMs+.001||displayUs!==undefined&&!counter(displayUs)||
    !(pixels instanceof Uint8Array)||pixels.byteLength!==4*width*height||
    prior&&(prior.slot>=slot||prior.sample>=sample||prior.capturedMs>capturedMs||
      prior.coalesced>coalesced||prior.breaks>breaks))
    throw Error('Invalid or out-of-order capture')
  return {slot,sample,breaks,coalesced,capturedMs}
}

// With fractional PTS, (266.667 + 250) - 266.667 is slightly below
// 250. Compare absolute deadlines with a two-ULP rounding allowance.
// Freshness is exclusive, confirmation is inclusive at the boundary.
const error=(deadline:number)=>2*Number.EPSILON*Math.max(1,deadline)
export function reached(start:number,now:number,ms:number) {
  const deadline=start+ms
  return now>=deadline-error(deadline)
}
export function lateConfirmation(start:number,now:number) {
  const deadline=start+MAX_CONFIRM_MS
  return now>deadline+error(deadline)
}
export function tooOld(frame:Pick<Capture,'sourceMs'>,now:number) {
  return reached(frame.sourceMs,now,FRESH_MS)
}

// One producer, one reader, one outstanding transfer. All mutation of
// the FIFO happens on the producer. The reader must return the detached
// buffer with its ticket before the next transfer. No unbounded port queue.
export class FrameInbox {
  private readonly domain:Domain
  private readonly depth:number
  private readonly retention:number
  private readonly queue:Capture[]=[]
  private readonly free:Uint8Array[]=[]
  private last?:Last
  private clock=-1
  private closed=false
  private serial=0
  private borrowed=0
  private loss=zero()
  private readonly metrics={received:0,sent:0,released:0,peak:0,allocated:0,bytes:0,...zero()}

  constructor(domain:Domain,depth=MAX_FRAMES,retention=FRESH_MS) {
    this.domain=identity(domain,domain.epoch)
    if(!counter(depth)||!depth||depth>MAX_FRAMES)throw RangeError('Invalid capture depth')
    if(!Number.isFinite(retention)||retention<=0||retention>FRESH_MS)throw RangeError('Invalid retention')
    this.retention=retention
    this.depth=depth
  }
  get state() {
    return {...this.metrics,waiting:this.queue.length,firstSlot:this.queue[0]?.slot,busy:!!this.borrowed,closed:this.closed,
      trailing:Object.freeze({...this.loss})}
  }
  private drop(reason:keyof Loss) {
    const old=this.queue.shift()!
    this.metrics[reason]++
    this.loss[reason]++
    this.free.push(old.raw.pixels)
  }
  private advance(now:number) {
    if(this.closed||!Number.isFinite(now)||now<0||now<this.clock)throw Error('Invalid producer clock')
    this.clock=now
    while(this.queue.length&&(tooOld(this.queue[0],now)||
      now-this.queue[0].capturedMs>this.retention))this.drop('expired')
  }
  offer(frame:Capture) {
    try {
      const {scope,revision,slot,sourceMs,capturedMs,raw}=frame
      const {sample,breaks,coalesced,displayUs,width,height,epoch}=raw
      const stamp=check(frame,this.domain,this.last)
      this.advance(capturedMs)
      if(this.last&&this.last.breaks!==breaks)while(this.queue.length)this.drop('cut')
      this.last=stamp
      this.metrics.received++
      if(tooOld(frame,capturedMs)){
        // Fence earlier work before charging a skipped display. There
        // is no valid new visual to attach this loss to until next offer.
        while(this.queue.length)this.drop('cut')
        this.metrics.expired++
        this.loss.expired++
        return
      }
      if(this.queue.length>=this.depth)this.drop('overrun')
      let pixels=this.free.pop()
      if(!pixels){
        pixels=new Uint8Array(raw.pixels.length)
        this.metrics.allocated+=pixels.length
      }
      pixels.set(raw.pixels)
      this.metrics.bytes+=pixels.length
      this.queue.push({scope,revision,slot,sourceMs,capturedMs,
        raw:{sample,breaks,coalesced,displayUs,width,height,epoch,pixels}})
      this.metrics.peak=Math.max(this.metrics.peak,this.queue.length)
    } catch(error){this.stop();throw error}
  }
  take(now:number,expectedSlot?:number):Loan|undefined {
    try {
      this.advance(now)
      if(this.borrowed||!this.queue.length)return
      if(expectedSlot!==undefined&&expectedSlot!==this.queue[0].slot)return
      const frame=this.queue.shift()!,dropped=Object.freeze(this.loss)
      this.loss=zero()
      this.metrics.sent++
      this.borrowed=++this.serial
      return {token:this.borrowed,frame,dropped,queued:this.queue.length,sentMs:now}
    } catch(error){this.stop();throw error}
  }
  release(token:number,buffer:ArrayBuffer) {
    if(this.closed||!this.borrowed||this.borrowed!==token||!(buffer instanceof ArrayBuffer)||
      buffer.byteLength!==this.domain.width*this.domain.height*4) {
      this.stop()
      throw Error('Invalid capture acknowledgement')
    }
    this.borrowed=0
    this.metrics.released++
    this.free.push(new Uint8Array(buffer))
  }
  stop() {
    if(this.closed)return
    while(this.queue.length)this.drop('cut')
    for(const pixels of this.free)pixels.fill(0)
    this.free.length=0
    this.borrowed=0
    this.closed=true
  }
}
