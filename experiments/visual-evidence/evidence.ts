import {RasterPair} from '../visual-dispatch/raster.ts'
import {Monitor} from '../visual-tiered/monitor.ts'
import {CaretObserver} from '../visual-caret/observer.ts'
import type {Cue,Result} from '../visual-local/observer.ts'
import type {Box,Focus} from '../visual-local/task.ts'
import {check,identity,reached,lateConfirmation,tooOld,type Capture,type Domain} from './inbox.ts'
import {area,intersection} from '../visual-local/task.ts'
import {GapReview,origin,type Origin} from './review.ts'

export const HISTORY_MS=2000
export const HISTORY_LIMIT=64
type Cause='missing'|'interrupt'|'coalesced'|'clock'|'expired'|'late'|'limit'|'continuity'|'suspended'
type RecordBase={readonly id:number;readonly generation:number;readonly deliveredMs:number;readonly end:Origin}
export type Evidence=RecordBase&(
  |{readonly kind:'change';readonly cue:Cue}
  |{readonly kind:'gap';readonly cause:Cause;readonly previous?:Origin;readonly review?:Box}
)
type State=Readonly<{generation:number;end:Origin;deliveredMs:number;status:Result['kind'];pending:boolean}>
type Marker=Domain&Origin
export function marker(frame:Capture):Marker {
  const {width,height,epoch}=frame.raw
  return Object.freeze({scope:frame.scope,revision:frame.revision,width,height,epoch,...origin(frame)})
}

// Journal entries are historical observations. They deliberately have no
// method for creating references, authorizing actions or confirming AX.
// read() only returns current state when the caller also knows the latest
// capture stamp. No delayed result can put an older frame back on screen.
export class EvidenceReader {
  private lens:Focus
  private domain:Domain
  private readonly local:CaretObserver
  readonly #planes=new RasterPair()
  private readonly fast=new Monitor()
  private readonly review=new GapReview()
  private readonly log:Evidence[]=[]
  private previous?:Origin
  private last?:ReturnType<typeof check>
  private current?:State
  private generation=1
  private serial=0
  private newest=-1
  private clock=-1
  private closed=false

  constructor(lens:Focus,epoch:string) {
    this.lens=lens
    this.domain=identity(lens,epoch)
    this.local=new CaretObserver(lens)
  }
  private advance(now:number) {
    if(this.closed||!Number.isFinite(now)||now<0||now<this.clock)throw Error('Invalid observation clock')
    this.clock=now
    while(this.log.length&&reached(this.log[0].deliveredMs,now,HISTORY_MS))this.log.shift()
    if(this.current&&tooOld(this.current.end,now))this.current=undefined
  }
  private append(e:Evidence) {
    if(this.log.length>=HISTORY_LIMIT)this.log.shift()
    this.log.push(Object.freeze(e))
  }
  private cut(reason:Cause,end:Origin,deliveredMs:number,review?:Box,keepAnchor=false) {
    this.current=undefined
    this.generation++
    this.append({kind:'gap',cause:reason,id:++this.serial,generation:this.generation,end,deliveredMs,
      ...(this.previous?{previous:this.previous}:{}),...(review?{review}:{})})
    this.previous=undefined
    if(!keepAnchor)this.review.clear()
  }
  private reset() {
    this.#planes.clear()
    this.fast.clear()
    this.local.suspend()
    this.review.clear()
    this.previous=this.current=undefined
  }
  suspend(now:number) {
    this.advance(now)
    if(this.previous)this.cut('suspended',this.previous,now)
    else this.generation++
    this.reset()
  }
  update(lens:Focus) {
    try {
      this.local.update(lens)
      this.lens=lens
      this.domain=identity(lens,this.domain.epoch)
      this.reset()
      this.generation++
      this.log.length=0
    } catch(e){this.stop();throw e}
  }
  stop() {
    if(this.closed)return
    this.reset()
    this.local.stop()
    this.log.length=0
    this.closed=true
  }
  // Only return metadata. A reader that falls behind learns about
  // eviction, including when an entire revision was withdrawn.
  since(cursor:number,now:number) {
    this.advance(now)
    if(!Number.isSafeInteger(cursor)||cursor<0||cursor>this.serial)throw RangeError('Invalid evidence cursor')
    const first=this.log[0]?.id??this.serial+1
    return Object.freeze({cursor:this.serial,generation:this.generation,lost:Math.max(0,first-1-cursor),
      events:Object.freeze(this.log.filter(e=>e.id>cursor))})
  }
  read(now:number,latest?:Marker):State|undefined {
    this.advance(now)
    const current=this.current,d=this.domain
    if(!latest||latest.scope!==d.scope||latest.revision!==d.revision||
      latest.epoch!==d.epoch||latest.width!==d.width||latest.height!==d.height)return
    if(!Number.isSafeInteger(latest.slot)||latest.slot<0||latest.capturedMs>now+.001)return
    this.newest=Math.max(this.newest,latest.slot)
    if(!current||current.end.slot<this.newest)return
    const a=current.end
    if(latest.slot!==a.slot||latest.sample!==a.sample||latest.breaks!==a.breaks||
       latest.coalesced!==a.coalesced||latest.displayUs!==a.displayUs||
       latest.capturedMs!==a.capturedMs||latest.sourceMs!==a.sourceMs)return
    return current
  }
  // The original confirmation rules apply inside the current segment
  // only. A gap review never enters the local observer's ready list.
  corroborates(box:Box,from:number,to:number,now:number,latest:Marker) {
    const state=this.read(now,latest)
    return !!state&&to===state.end.slot&&this.local.corroborates(box,from,to,now)&&
      this.log.some(e=>e.kind==='change'&&e.generation===state.generation&&e.end.slot===to&&
        e.cue.slot>from&&!tooOld(e.cue,now)&&intersection(box,e.cue.bounds)>=.35*Math.max(area(box),area(e.cue.bounds)))
  }
  // Call once per *received* source frame. The real clock is sampled on
  // entry and again after local work, so waiting in the inbox and processing
  // are both charged. A deterministic clock is for offline replay only.
  observe(frame:Capture,clock:()=>number) {
    try {
      const start=clock()
      this.advance(start)
      this.last=check(frame,this.domain,this.last)
      if(frame.capturedMs>start+.001)throw Error('Capture has not arrived')
      const end=origin(frame)
      const discard=(deliveredMs:number,reason:Cause)=>{
        this.cut(reason,end,deliveredMs)
        this.reset()
        return {kind:'gap' as const,deliveredMs,cues:[] as readonly Cue[],cause:reason,
          from:undefined,pending:false,review:undefined as Box|undefined}
      }
      if(tooOld(frame,start))return discard(start,'expired')
      frame={...frame,raw:{...frame.raw,pixels:this.#planes.keep(frame.raw.pixels)}}
      const {slot,capturedMs,raw}=frame
      const fast=this.fast.observe(slot,capturedMs,raw)
      const result=this.local.observe({...frame,fast})
      const limited=result.limited||fast.limited
      const cause:Cause|undefined=limited?'limit':result.kind==='gap'?fast.reason??'continuity':undefined
      const previous=this.previous
      const region=cause==='missing'&&previous?this.review.compare(this.lens,previous,frame,start):undefined
      const anchor=!limited&&raw.displayUs!==undefined&&cause!=='continuity'
      if(anchor)this.review.remember(frame)
      const deliveredMs=clock()
      this.advance(deliveredMs)
      if(tooOld(frame,deliveredMs))return discard(deliveredMs,'expired')
      // A late confirmation must not discard an independent fresh
      // transition found in the same callback. Only published cues are
      // eligible to corroborate an observation at its exact end slot.
      const cues=result.cues.filter(c=>!tooOld(c,deliveredMs)&&
        (c.slot===slot||!lateConfirmation(c.sourceMs,deliveredMs)))
      if(!cues.length&&result.cues.length)return discard(deliveredMs,'late')
      const review=region&&previous&&!tooOld(previous,deliveredMs)?region:undefined
      if(cause){
        this.cut(cause,end,deliveredMs,review,anchor)
        if(limited)this.reset()
      } else {
        this.current=Object.freeze({end,generation:this.generation,deliveredMs,
          status:result.kind,pending:result.pending})
        for(const cue of cues)this.append({kind:'change',id:++this.serial,
          generation:this.generation,end,deliveredMs,cue})
      }
      if(anchor)this.previous=end
      return {kind:cause?'gap' as const:result.kind,deliveredMs,cues:cause?[]:cues,
        cause,from:cause?undefined:fast.from?.slot,pending:!cause&&result.pending,review}
    } catch(error){this.stop();throw error}
  }
}
