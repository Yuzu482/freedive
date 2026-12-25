import {words,retain} from '../visual-dispatch/raster.ts'
import {Buffer} from 'node:buffer'
import type {FastReport,RawSample} from '../visual-tiered/monitor.ts'
import type {Box,Focus,Shape} from './task.ts'
import {area,intersection} from './task.ts'
import {Segments,union,type Feature} from './regions.ts'
import {guided,filtered,rank,type Policy,type Proposal,type Rejection} from './rank.ts'

const TTL=250
const MAX_WAIT=140
export interface Input {
  readonly scope:string
  readonly revision:number
  readonly slot:number
  // On the same monotone clock as capturedMs, including preceding holds.
  readonly sourceMs:number
  readonly capturedMs:number
  readonly raw:RawSample
  readonly fast?:FastReport
}
export interface Cue {
  readonly from:number
  readonly slot:number
  // If a text selection grew, its bounds also depend on the later frame.
  readonly through?:number
  readonly sourceMs:number
  readonly bounds:Box
  readonly shape:Shape
  readonly confirmed:boolean
}
interface Stamp extends Omit<Input,'raw'|'fast'> {
  epoch:string;displayUs:number;sample:number;breaks:number;coalesced:number
}
interface Probe {
  cue:Cue
  samples:number[]
  requireStill:boolean
}
type Status='baseline'|'gap'|'held'|'quiet'|'review'|'change'
export interface Result {
  kind:Status
  cues:readonly Cue[]
  pending:boolean
  limited:boolean
  rejected:readonly (Rejection|'elapsed'|'returned'|'unstable')[]
}
const difference=(a:number,b:number)=>Math.max(Math.abs((a&255)-(b&255)),
  Math.abs((a>>8&255)-(b>>8&255)),Math.abs((a>>16&255)-(b>>16&255)))

function probe(cue:Cue,before:Uint32Array,after:Uint32Array,pitch:number,requireStill:boolean,segments:Segments):Probe {
  const {x,y,w,h}=cue.bounds
  const samples:number[]=[]
  const step=Math.max(1,Math.floor(Math.sqrt(w*h/256)))
  for(let j=y;j<y+h;j+=step) for(let i=j*pitch+x,end=i+w;i<end;i+=step) {
    if(difference(before[i],after[i])<15 || segments.repaired && segments.residual(i)<11) continue
    samples.push(i,before[i],after[i])
    if(samples.length>=256*3) return {cue,samples,requireStill}
  }
  return {cue,samples,requireStill}
}
// Test the entire ambiguous footprint (at most 48 × 48). Newly
// occupied pixels also count as motion, including over a control hint.
function unstable(r:Box,before:Uint32Array,next:Uint32Array,pitch:number,segments:Segments) {
  let count=0
  const limit=Math.max(6,Math.ceil(.12*area(r)))
  for(let y=r.y;y<r.y+r.h;y++) for(let i=y*pitch+r.x,end=i+r.w;i<end;i++) {
    if((segments.moved?segments.residual(i):difference(before[i],next[i]))>=14 && ++count>=limit) return true
  }
  return false
}
function persists(probe:Probe,next:Uint32Array) {
  const s=probe.samples
  let retained=0
  for(let i=0;i<s.length;i+=3) {
    const pixel=next[s[i]]
    if(difference(s[i+2],pixel)+5<difference(s[i+1],pixel)) retained++
  }
  return s.length>=18 && retained>=.68*s.length/3
}
function observation(p:Proposal,old:Stamp,current:Stamp):Cue {
  const {x,y,w,h,shape}=p.feature
  return Object.freeze({from:old.slot,slot:current.slot,sourceMs:current.sourceMs,
    bounds:Object.freeze({x,y,w,h}),shape,confirmed:false})
}

// A drag can expand across several lines. Admit at most one adjacent
// growth step, on the corroborating image, with a shared fixed edge.
function confirm(cue:Cue,candidates:Feature[],slot:number):Cue {
  const a=cue.bounds
  if(a.w>=14 && a.h>=14) for(const b of candidates) {
    if(!['strong','soft','focused'].includes(b.origin)||b.density<.6||b.fraction<.6||b.balance>.20||
       b.w<a.w||b.h<a.h*.55||intersection(a,b)<area(a)*.4) continue
    const dx=Math.min(Math.abs(a.x-b.x),Math.abs(a.x+a.w-b.x-b.w))
    const dy=Math.min(Math.abs(a.y-b.y),Math.abs(a.y+a.h-b.y-b.h))
    if(Math.min(dx,dy)>2) continue
    const box=union(a,b)
    if(area(box)<area(a)*1.18 || area(box)>area(a)*2.7) continue
    return Object.freeze({...cue,through:slot,bounds:Object.freeze(box),shape:'text',confirmed:true})
  }
  return Object.freeze({...cue,confirmed:true})
}

// Consumer-side experiment: process one observation stream only. Keep
// at most a single pending probe; the original full report is immutable.
export class LocalObserver {
  private lens:Focus
  private readonly policy:Policy
  private segments:Segments
  private previous?:Stamp
  private watermark?:Pick<Stamp,'slot'|'sample'|'breaks'|'coalesced'|'capturedMs'>
  private epoch?:string
  private floor=Infinity
  private pixels?:Uint32Array
  private panel?:{bounds:Box;until:number}
  private pointerUntil=-1
  private pending?:Probe
  private ready:Cue[]=[]
  private closed=false
  constructor(lens:Focus,policy:Policy='local') {
    if(!['local','geometry','clean','guided'].includes(policy)) throw Error('Unknown policy')
    this.lens=lens;this.policy=policy
    this.segments=new Segments(lens.width,lens.height)
  }
  update(lens:Focus) {
    if(this.closed || this.lens.scope!==lens.scope || lens.revision<=this.lens.revision ||
       lens.width!==this.lens.width || lens.height!==this.lens.height)
      throw Error('Invalid focus revision')
    this.clear()
    this.lens=lens
    this.segments=new Segments(lens.width,lens.height)
  }
  private clear() {
    this.previous=this.pixels=this.pending=this.panel=undefined
    this.pointerUntil=-1
    this.ready=[]
    this.floor=Infinity
  }
  // An expired producer can withdraw a frame completely. Discard all
  // pending evidence, but keep the stream identity and counter watermark.
  suspend() {
    if(this.closed) throw Error('Closed observer')
    this.clear()
  }
  stop() { this.clear(); this.closed=true }

  // Promote a delayed P3 rectangle to the task view only if the same
  // interval already contains matching current visual evidence. The
  // caller still retains unfiltered P3 diagnostics and motion tracking.
  corroborates(box:Box,from:number,to:number,now:number) {
    return !this.closed && Number.isFinite(now) && now>=(this.previous?.capturedMs??Infinity) &&
      Number.isSafeInteger(from) && from>=this.floor &&
      Number.isSafeInteger(to) && to<=(this.previous?.slot??-1) && this.ready.some(c=>
      c.slot>from && (c.through??c.slot)<=to && c.sourceMs<=now && now-c.sourceMs<TTL &&
      intersection(box,c.bounds)>=.35*Math.max(area(box),area(c.bounds)))
  }
  observe(input:Input):Result {
    if(this.closed) throw Error('Closed observer')
    try {return this.accept(input)}
    catch(error) { this.clear(); throw error }
  }
  private accept({scope,revision,slot,sourceMs,capturedMs,raw,fast}:Input):Result {
    const {epoch,sample,width,height,displayUs,breaks,coalesced,pixels}=raw
    const lens=this.lens,prior=this.previous,mark=this.watermark
    if(scope!==lens.scope || revision!==lens.revision || width!==lens.width || height!==lens.height ||
       typeof epoch!=='string' || !/^[a-zA-Z0-9_-]{1,64}$/.test(epoch) ||
       (this.epoch!==undefined && this.epoch!==epoch) ||
       !(pixels instanceof Uint8Array) || pixels.byteLength!==width*height*4 ||
       ![slot,sample,breaks,coalesced].every(i=>Number.isSafeInteger(i)&&i>=0) || sample<=coalesced ||
       !Number.isFinite(capturedMs)||!Number.isFinite(sourceMs)||sourceMs<0||sourceMs>capturedMs+.001 ||
       (fast && (!Array.isArray(fast.events)||fast.events.length>64||
        fast.stamp.slot!==slot||fast.stamp.epoch!==epoch||fast.stamp.sample!==sample||
        fast.stamp.displayUs!==displayUs||fast.stamp.breaks!==breaks||fast.stamp.coalesced!==coalesced||
        (prior && fast.kind!=='gap' && (fast.from?.slot!==prior.slot || fast.from?.epoch!==epoch ||
        fast.from?.sample!==prior.sample || fast.from?.displayUs!==prior.displayUs ||
        Math.abs(fast.stamp.capturedMs-fast.from.capturedMs-capturedMs+prior.capturedMs)>.001)))) ||
       (mark && (mark.slot>=slot||mark.sample>=sample||mark.capturedMs>capturedMs ||
        mark.coalesced>coalesced || mark.breaks>breaks)))
      throw Error('Mismatched local sample')
    this.epoch??=epoch
    this.watermark={slot,sample,breaks,coalesced,capturedMs}
    const result=(kind:Status,cues:Cue[]=[],rejected:Result['rejected']=[],limited=lens.omitted):Result=>
      ({kind,cues,rejected,pending:!!this.pending,limited})
    if(displayUs===undefined || !Number.isSafeInteger(displayUs) || displayUs<0 ||
      capturedMs-sourceMs>=TTL) {
      this.clear()
      return result('gap')
    }
    const current:Stamp={scope,revision,slot,sourceMs,capturedMs,epoch,sample,displayUs,breaks,coalesced}
    const aligned=pixels.byteOffset%4?new Uint8Array(pixels):pixels
    const next=words(aligned)
    const gap=fast?.kind==='gap'||!!prior && (sample!==prior.sample+1||slot!==prior.slot+1 ||
      displayUs<=prior.displayUs || sourceMs<prior.sourceMs || sourceMs-prior.sourceMs>=TTL ||
      breaks!==prior.breaks || coalesced!==prior.coalesced ||
      capturedMs<=prior.capturedMs || capturedMs-prior.capturedMs>67 ||
      Math.abs((displayUs-prior.displayUs)/1000-(capturedMs-prior.capturedMs))>34)
    if(!prior||gap||!this.pixels) {
      this.clear()
      this.floor=slot
      this.previous=current
      this.pixels=retain(next)
      return result(gap?'gap':'baseline')
    }
    this.previous=current
    this.ready=this.ready.filter(c=>capturedMs-c.sourceMs<TTL)
    const cues:Cue[]=[]
    const rejected:('elapsed'|'returned'|'unstable'|Rejection)[]=[]
    if(this.pending && capturedMs-this.pending.cue.sourceMs>MAX_WAIT) {
      this.pending=undefined
      rejected.push('elapsed')
    }
    const identical=this.pixels===next||Buffer.compare(new Uint8Array(this.pixels.buffer),aligned)===0
    if(sourceMs===prior.sourceMs) {
      if(!identical) {
        this.clear()
        return result('gap')
      }
      return result('held',[],rejected)
    }
    if(identical && !this.pending) return result('quiet',[],rejected)
    const targets=guided(this.policy)?lens.subjects:[]
    const list=this.segments.analyse(this.pixels,next,fast?.events.map(e=>e.bounds),targets,
      guided(this.policy)?lens:undefined,filtered(this.policy))
    if(this.pending) {
      const {cue}=this.pending
      const mayGrow=guided(this.policy)&&lens.text && cue.bounds.w>=14 && cue.bounds.h>=14
      // A new timestamp may still be a duplicate raster with codec noise.
      // Allow one extra tick for a multi-line selection, within MAX_WAIT.
      if(!(mayGrow && slot===cue.slot+1 && this.segments.changed<6 && capturedMs-cue.sourceMs<50)) {
        if(!persists(this.pending,next)) rejected.push('returned')
        else {
          const checked=confirm(cue,mayGrow?list:[],slot)
          if(!checked.through && this.pending.requireStill && unstable(cue.bounds,this.pixels,next,width,this.segments))
            rejected.push('unstable')
          else cues.push(checked)
        }
        this.pending=undefined
      }
    }
    const {winner,rejected:reasons}=rank(list,lens,this.policy,{
      diffuse:this.segments.diffuse,
      recentPointer:capturedMs<=this.pointerUntil,
      panel:this.panel && capturedMs<=this.panel.until?this.panel.bounds:undefined})
    if(this.segments.pruned) reasons.add('motion')
    if(this.segments.moved) reasons.add('pointer')
    if(this.segments.caret) reasons.add('caret')
    if(this.segments.repaired && !this.segments.moved && !this.segments.caret) reasons.add('hover')
    rejected.push(...reasons)
    if(reasons.has('pointer')) this.pointerUntil=capturedMs+200
    if(winner && !this.segments.limited) {
      const cue=observation(winner,prior,current)
      if(winner.wait) this.pending=probe(cue,this.pixels,next,width,winner.requireStill,this.segments)
      else cues.push(cue)
      if(cue.shape==='panel' && !winner.wait && area(cue.bounds)<width*height*.42)
        this.panel={bounds:cue.bounds,until:capturedMs+3000}
    }
    this.pixels=retain(next,this.pixels)
    this.ready.push(...cues)
    if(this.ready.length>16) this.ready.splice(0,this.ready.length-16)
    const limited=this.segments.limited||lens.omitted
    return result(cues.length?'change':limited||this.segments.changed>=6||fast?.kind==='inspect'?
      'review':'quiet',cues,rejected,limited)
  }
}
