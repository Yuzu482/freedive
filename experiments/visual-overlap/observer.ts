import {LocalObserver,type Cue,type Input,type Result} from '../visual-local/observer.ts'
import type {Policy} from '../visual-local/rank.ts'
import {area,intersection,iou,type Focus,type Box} from '../visual-local/task.ts'
import {patch,type Patch} from './patch.ts'
import {removeTint} from './tint.ts'
import {trimBeam,trimCaret,retireDeparture} from './interference.ts'
import {ink,crossedText,retained,type Layer} from './ink.ts'
import {TextReview,tintedMotion,chromaticRim,exchangedPointer,movingTip} from './conflicts.ts'
import {arrowOnly} from './arrow.ts'

const MAX_WAIT=140,TTL=250
type Probe={p:Patch;layer:Layer;from:number;slot:number;sourceMs:number}
type Found=NonNullable<ReturnType<typeof ink>>
function cue(mark:Probe,target:Found):Cue {
  const {from,slot,sourceMs}=mark
  return Object.freeze({from,slot,sourceMs,bounds:Object.freeze(target.box),shape:target.shape,confirmed:true})
}
function pixels(input:Input) {
  const data=input.raw.pixels
  const a=data.byteOffset%4?new Uint8Array(data):data
  return new Uint32Array(a.buffer,a.byteOffset,a.byteLength/4)
}
// Experiment only. The frozen local detector owns scope/revision checks,
// monotonicity, producer gaps and late-result handling. Only examine its
// validated, distinct transitions. A replacement also retires the original
// pending cue, including any full-result corroboration it could have given.
export class OverlapObserver {
  private readonly base:LocalObserver
  private readonly enabled:boolean
  private lens:Focus
  private previous?:Uint32Array
  private readonly text=new TextReview()
  private pending?:Probe
  private readonly blocked=new Set<number>()
  private ready:Cue[]=[]
  private floor=Infinity
  private previousSlot=-1
  private clock=Infinity

  constructor(lens:Focus,policy:Policy='local') {
    this.base=new LocalObserver(lens,policy)
    this.enabled=policy==='local'
    this.lens=lens
  }
  private clear() {
    this.previous=this.pending=undefined
    this.text.clear()
    this.ready=[]
    this.blocked.clear()
    this.previousSlot=-1
    this.floor=this.clock=Infinity
  }
  stop() {this.base.stop();this.clear()}
  suspend() {this.base.suspend();this.clear()}
  update(lens:Focus) {
    this.base.update(lens)
    this.clear()
    this.lens=lens
  }
  corroborates(box:Box,from:number,to:number,now:number) {
    if(!this.enabled)return this.base.corroborates(box,from,to,now)
    return Number.isFinite(now)&&now>=this.clock && Number.isSafeInteger(from) && from>=this.floor &&
      Number.isSafeInteger(to)&&to<=this.previousSlot&&this.ready.some(c=>
        c.slot>from&&(c.through??c.slot)<=to&&c.sourceMs<=now&&now-c.sourceMs<TTL &&
        intersection(box,c.bounds)>=.35*Math.max(area(box),area(c.bounds)))
  }
  observe(input:Input):Result {
    if(!this.enabled)return this.base.observe(input)
    try {return this.resolve(input,this.base.observe(input))}
    catch(error) {this.clear();throw error}
  }
  private resolve(input:Input,result:Result):Result {
    const {slot,sourceMs,capturedMs,fast}=input
    const {width,height}=this.lens
    if(result.kind==='baseline'||result.kind==='gap'||!this.previous) {
      this.clear()
      if(input.raw.displayUs!==undefined&&Number.isSafeInteger(input.raw.displayUs)&&
          input.raw.displayUs>=0&&capturedMs-sourceMs<TTL) {
        this.previous=pixels(input).slice()
        this.floor=this.previousSlot=slot
        this.clock=capturedMs
      }
      return result
    }
    const from=this.previousSlot
    this.clock=capturedMs
    this.previousSlot=slot
    // Base probes are decided on at most the next two distinct samples.
    // Repeated displays do not count against this bounded history.
    if(this.blocked.size>=4)this.blocked.delete(this.blocked.values().next().value!)
    this.ready=this.ready.filter(c=>capturedMs-c.sourceMs<TTL)
    const rejected=new Set(result.rejected)
    if(this.pending && capturedMs-this.pending.sourceMs>MAX_WAIT) {
      this.pending=undefined
      rejected.add('elapsed')
    }
    const now=pixels(input)
    const limited=result.limited||!!fast?.limited
    if(limited) {
      this.text.clear()
      this.pending=undefined
    }
    const alternate=this.text.next(input,this.previous,now,result.kind==='held')
    if(result.kind==='held') {
      return {...result,limited,rejected:[...rejected],pending:result.pending||!!this.pending||this.text.pending}
    }
    let cues=result.cues.filter(c=>!this.blocked.has(c.slot))
    if(alternate)cues.push(alternate)
    if(this.pending) {
      const q=this.pending
      this.pending=undefined
      if(retained(q.p,now,width,q.layer)) {
        const recovery=crossedText(q.p,this.lens,q.layer)??ink(q.p,this.lens,q.layer)
        if(recovery)cues.push(cue(q,recovery))
        else rejected.add('weak')
      } else rejected.add('unstable')
    }
    const current=cues.find(c=>c.slot===slot)
    const p=!limited&&(fast?.residual??0)<4800 &&
      result.kind!=='quiet'?patch(this.previous,now,width,height):undefined
    const rim=current&&rejected.has('hover')&&chromaticRim(this.previous,now,width,current.bounds)
    const exchange=!limited&&!this.lens.subjects.length&&current&&rejected.has('pointer')&&
      exchangedPointer(this.previous,now,width,current.bounds)
    const swept=p&&!this.lens.subjects.length&&!current&&result.pending&&rejected.has('hover')&&tintedMotion(p)
    if(rim||exchange||swept||p&&(movingTip(p)||!this.lens.subjects.length&&arrowOnly(p,height))) {
      rejected.add(rim?'hover':'pointer')
      this.blocked.add(slot)
      cues=cues.filter(c=>c.slot!==slot)
    } else if(p) {
      const tinted=removeTint(p)
      const beam=!this.lens.subjects.length&&trimBeam(p,current?.bounds)
      const caret=!beam&&trimCaret(p,!this.lens.subjects.length)
      const pointer=!beam&&!caret&&retireDeparture(p)
      const layer={pointer,caret,tinted}
      if(tinted)rejected.add('hover')
      if(pointer||beam)rejected.add('pointer')
      if(caret)rejected.add('caret')
      const mark={slot,from,sourceMs,p,layer}
      const replacement=ink(p,this.lens,layer)
      const mixed=pointer||beam||tinted||caret
      const fragment=replacement?.cohesive && (!current ||
        area(current.bounds)<.59*area(replacement.box) &&
        intersection(current.bounds,replacement.box)>=area(current.bounds)*.92)
      const weak=replacement&&(!current&&!result.pending||fragment)
      // Do not withdraw an already localized, separate strip of content
      // because a small pointer moved elsewhere in the same frame. A
      // strip tall enough to contain the pointer still needs separation.
      const separate=pointer&&current&&!tinted&&current.bounds.w>4*pointer.w&&
        current.bounds.h<.92*pointer.h&&
        !intersection(current.bounds,{x:p.x+pointer.x-pointer.w,y:p.y+pointer.y-pointer.h,
          w:3*pointer.w,h:3*pointer.h})
      const preserve=separate||beam==='separate'||!pointer&&current&&replacement&&iou(current.bounds,replacement.box)>=.8
      if(!preserve && (mixed||weak)) {
        this.blocked.add(slot)
        cues=cues.filter(c=>c.slot!==slot)
        if(pointer||replacement)this.pending=mark
      }
    } else if(!this.text.pending&&!limited && (current||result.pending)) {
      const proposal=this.text.start(this.lens,from,input,this.previous,now,current)
      if(proposal||this.text.pending) {
        this.blocked.add(slot)
        cues=cues.filter(c=>c.slot!==slot)
        if(proposal)cues.push(proposal)
      }
    }
    this.previous.set(now)
    this.ready.push(...cues)
    if(this.ready.length>16)this.ready.splice(0,this.ready.length-16)
    cues.sort((a,b)=>a.slot-b.slot)
    const pending=!!this.pending || this.text.pending || result.pending&&!this.blocked.has(slot)
    return {kind:cues.length?'change':result.kind==='change'||pending?'review':result.kind,
      limited,pending,cues,rejected:[...rejected]}
  }
}
