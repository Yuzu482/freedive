import type { FrameSource, VisualFrame } from '../visual-p1/protocol.ts'
import { Canvas } from '../visual-p2/canvas.ts'
import { ScrollTracker, type ScrollReport } from '../visual-p2/scroll.ts'
import type { Cloud } from './flow.ts'
import type { Reference } from './regions.ts'
import { layers, type Verification, type Viewport } from './layers.ts'
import type { Refinement } from './refine.ts'
import type { Partition } from './panes.ts'
import { appearance, type Appearance } from './appearance.ts'
import { Tracks, type Region } from './temporal.ts'

export interface MotionReport {
  readonly seq:number
  readonly original:ScrollReport
  readonly status:'baseline'|'observed'|'unresolved'
  readonly reason?:'gap'|'reset'|'insufficient'|'ambiguous'|'no-consensus'|'coverage'|'bounds'
  readonly from?:FrameSource
  readonly reference?:Readonly<Reference>
  readonly verification?:Verification
  readonly refinement?:Refinement
  readonly partition?:Partition
  readonly viewport?:Viewport
  readonly appearance?:Appearance
  readonly regions:readonly Region[]
  readonly omitted:number
  readonly quality?:{
    readonly pitch:number
    readonly sites:number
    readonly corners:number
    readonly stationarySites:number
    readonly matched:number
    readonly rejected:Readonly<Cloud['rejected']>
  }
}

interface Event {
  readonly id:number
  readonly kind:'gap'|'reference'|'start'|'persistent'|'lost'|'recurring'|'viewport'
  readonly regionId?:number
  readonly evidence:MotionReport
}

const empty=Object.freeze([])

// One local analysis reader per validated stream. The frozen P2 report and
// its independent event cursors are available on every fallback path. P3 has
// its own pair of canvases to leave the original P2 observer untouched.
export class MotionTracker {
  private readonly p2:ScrollTracker
  private readonly tracks=new Tracks()
  private image?:Canvas
  private spare?:Canvas
  private latest?:MotionReport
  private events:Event[]=[]
  private serial=0

  constructor(options:{fps?:number}={}) {
    this.p2=new ScrollTracker(options)
  }

  accept(frame:VisualFrame):MotionReport {
    const original=this.p2.accept(frame)
    const {seq}=original
    const {coverage,source}=original.original
    const old=this.image, prev=this.latest
    const next=this.spare??new Canvas(frame.width,frame.height)
    next.load(frame,old)
    const initial={seq,original,regions:empty,omitted:0}
    let report:MotionReport
    if (!old || !prev) report={...initial,status:'baseline'}
    else if (coverage.reset || coverage.gap || !coverage.elapsedUs) {
      this.tracks.clear()
      report={...initial,status:'unresolved',reason:coverage.reset?'reset':'gap'}
    } else {
      const from=prev.original.original.source
      // Explicitly identical frames need not be sent. A known long pause
      // still interrupts a claim of sustained movement, even without loss.
      const paused=coverage.elapsedUs>500_000
      if (paused) this.tracks.clear()
      const {base,parts,omitted,cloud,verification,viewport,refinement,partition,reason:rejection}=layers(old,next,original,
        prev.viewport && !paused?prev.original.motion:undefined)
      const regions=this.tracks.update(old,next,from,source,coverage.elapsedUs,base,parts,cloud.points)
      const local=parts.length || coverage.elapsedUs>250_000?undefined:
        appearance(old,next,original,cloud,base,prev.appearance)
      const observed=regions.length>0 || base.kind==='scene' || base.kind==='scroll'
      const {pitch,sites,corners,points,rejected,stationarySites}=cloud
      const reason=rejection??(corners<5?'insufficient':rejected.ambiguous>=5?'ambiguous':'no-consensus')
      report={seq,original,from,status:observed?'observed':'unresolved',reason:observed?undefined:reason,
        reference:Object.freeze(base),regions:Object.freeze(regions),omitted,verification,viewport,refinement,
        partition,appearance:local,
        quality:Object.freeze({pitch,sites,corners,stationarySites,matched:points.length,rejected:Object.freeze(rejected)})}
    }
    this.image=next
    this.spare=old
    this.latest=Object.freeze(report)
    if (coverage.gap) this.record('gap',report)
    else if (report.reference?.kind!==prev?.reference?.kind) this.record('reference',report)
    if (report.viewport && report.viewport!==prev?.viewport) this.record('viewport',report)
    if (report.appearance?.recurring && !prev?.appearance?.recurring) this.record('recurring',report)
    for (const prior of prev?.regions??empty) {
      if (!report.regions.some(r=>r.id===prior.id)) this.record('lost',report,prior.id)
    }
    for (const r of report.regions) {
      const prior=prev?.regions.find(t=>t.id===r.id)
      if (!prior) this.record('start',report,r.id)
      if (r.persistent && !prior?.persistent) this.record('persistent',report,r.id)
    }
    return report
  }

  private record(kind:Event['kind'],evidence:MotionReport,regionId?:number) {
    this.events.push(Object.freeze({kind,evidence,regionId,id:++this.serial}))
    if (this.events.length>64) this.events.shift()
  }

  read(now=performance.now()) {
    return this.p2.read(now)?this.latest:undefined
  }

  since(id=0) {
    return {lost:Math.max(0,(this.events[0]?.id??1)-1-id),events:this.events.filter(e=>e.id>id)}
  }

  scrollSince(id=0) { return this.p2.since(id) }
  originalSince(id=0) { return this.p2.originalSince(id) }

  stop() {
    this.p2.stop()
    this.tracks.clear()
    this.image=this.spare=undefined
    this.latest=undefined
    this.events=[]
  }
}
