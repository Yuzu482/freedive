import type { FrameSource, VisualFrame } from '../visual-p1/protocol.ts'
import { VisualTracker, type Report } from '../visual-p1/tracker.ts'
import { Canvas, Changes, changed, intersect, move, rect, type Delta, type Rect } from './canvas.ts'
import { estimate, type Match, type Rejection } from './match.ts'

interface Region {
  visible: Rect
  sample: number
}
interface Anchor {
  readonly pixels: Uint32Array
  readonly body: Rect
  readonly regions: Region[]
}

interface Motion extends Match {
  readonly from: FrameSource
  readonly pixelsPerSecond: number
  readonly overlap: Rect
  readonly exposed: Rect
  readonly fixed: readonly Rect[]
  readonly residual: Delta
  readonly fixedDelta: Delta
  readonly drift: Delta
  readonly brightness?: 'brighter' | 'dimmer'
  readonly driftSamples?: readonly [number,number]
  readonly anchorSample: number
  readonly retained: Rect
}
export interface ScrollReport {
  readonly seq: number
  readonly original: Report
  readonly tileCount: number
  readonly status: 'baseline' | 'unresolved' | 'scroll'
  readonly reason?: Rejection | 'gap' | 'reset' | 'residual'
  readonly motion?: Motion
}

interface ScrollEvent {
  readonly id: number
  readonly kind: 'scroll' | 'residual' | 'fixed' | 'drift' | 'gap' | 'lost-match'
  readonly evidence: ScrollReport
}

function partition({body,dx,dy}: Match, width: number, height: number) {
  const {x,y,w,h} = body
  const overlap = intersect(body,move(body,dx,dy))!
  const exposed = dx
    ? rect(dx>0 ? x : x+w+dx,y,Math.abs(dx),h)
    : rect(x,dy>0 ? y : y+h+dy,w,Math.abs(dy))
  const fixed = Object.freeze([
    rect(0,0,width,y),rect(0,y+h,width,height-y-h),
    rect(0,y,x,h),rect(x+w,y,width-x-w,h),
  ].filter(r=>r.w>0 && r.h>0))
  return {overlap,exposed,fixed}
}

// The analysis-only reference follows the verified displacement. Move rows
// bottom-up on downward scroll. Never write into either raw source canvas.
function advance(pixels: Uint32Array, now: Canvas, overlap: Rect, exposed: Rect, dx: number, dy: number) {
  const w = now.width, off = dy*w+dx
  for (let i=0; i<overlap.h; i++) {
    const y = overlap.y+(dy>0 ? overlap.h-1-i : i)
    const p = y*w+overlap.x
    pixels.copyWithin(p,p-off,p-off+overlap.w)
  }
  for (let y=exposed.y; y<exposed.y+exposed.h; y++) {
    const p = y*w+exposed.x
    pixels.set(now.pixels.subarray(p,p+exposed.w),p)
  }
}

function sameBody(a: Rect, b: Rect) {
  return a.x===b.x && a.y===b.y && a.w===b.w && a.h===b.h
}

function compare(a: Canvas, b: Canvas, from: FrameSource, source: FrameSource, elapsedUs: number,
  match: Match, prior?: Anchor) {
  const {width,height} = a, {body,dx,dy} = match
  const parts = partition(match,width,height)
  const {overlap,fixed} = parts
  const anchor = prior && sameBody(prior.body,body) ? prior :
    {pixels:a.pixels.slice(),body,regions:[{visible:body,sample:from.sample}]}
  const regions: Region[] = []
  const residual = new Changes(width,height), stationary = new Changes(width,height)
  const drift = new Changes(width,height)
  const old = a.pixels, now = b.pixels, offset = dy*width+dx
  let earliest = Infinity, latest = 0
  let brighter = 0, dimmer = 0
  // The previous partition is disjoint. Its clipped translation covers the
  // overlap exactly. A strip that leaves the viewport loses its source age.
  for (const part of anchor.regions) {
    const r = intersect(overlap,move(part.visible,dx,dy))
    if (!r) continue
    regions.push({visible:r,sample:part.sample})
    const start = drift.count
    for (let y=r.y; y<r.y+r.h; y++) {
      for (let x=r.x,p=y*width+x; x<r.x+r.w; x++,p++) {
        const v = now[p], prev = old[p-offset]
        if (v===prev) continue
        // Cohesive light changes can cross the drift threshold on different
        // samples in different strips. Keep this cue alongside local edits.
        const gain = b.gray[p]-a.gray[p-offset]
        if (gain>=2) brighter++
        else if (gain<=-2) dimmer++
        if (changed(v,prev)) residual.add(x,y)
        else {
          // Only the first crossing counts, not each frame of a persistent edit.
          const ref = anchor.pixels[p-offset]
          if (changed(v,ref) && !changed(prev,ref)) drift.add(x,y)
        }
      }
    }
    if (drift.count>start) {
      earliest = Math.min(earliest,part.sample)
      latest = Math.max(latest,part.sample)
    }
  }
  for (const r of fixed) for (let y=r.y; y<r.y+r.h; y++) {
    for (let x=r.x, p=y*width+x; x<r.x+r.w; x++,p++)
      if (changed(now[p],old[p])) stationary.add(x,y)
  }
  // The screen may contain a second moving pane, a modal or a cut. Preserve
  // the raw observation in that case. A good grey fit alone is insufficient.
  if (residual.count > overlap.w*overlap.h*0.15 ||
      stationary.count > Math.max(256,body.w*body.h*0.08)) return
  advance(anchor.pixels,b,overlap,parts.exposed,dx,dy)
  regions.push({visible:parts.exposed,sample:source.sample})
  const track = {body,pixels:anchor.pixels,regions}
  const widespread = overlap.w*overlap.h*0.75
  const motion: Motion = Object.freeze({
    ...match,...parts,from,pixelsPerSecond:(dx||dy)*1e6/elapsedUs,
    residual:residual.result(),fixedDelta:stationary.result(),drift:drift.result(),
    brightness:brighter>=widespread ? 'brighter' : dimmer>=widespread ? 'dimmer' : undefined,
    driftSamples:drift.count ? Object.freeze([earliest,latest] as const) : undefined,
    anchorSample:regions[0].sample,retained:regions[0].visible,
  })
  return {motion,track}
}

// Optional local P1 companion. One observer per target and stream generation.
// Callers keep the original validated tile channel on every outcome.
export class ScrollTracker {
  private readonly p1: VisualTracker
  private current?: Canvas
  private spare?: Canvas
  private anchor?: Anchor
  private latest?: ScrollReport
  private events: ScrollEvent[] = []
  private serial = 0

  constructor(options: {fps?:number} = {}) {
    this.p1 = new VisualTracker({fps:options.fps})
  }

  accept(frame: VisualFrame): ScrollReport {
    const original = this.p1.accept(frame)
    const {coverage,seq} = original, old = this.current, prev = this.latest
    const next = this.spare ?? new Canvas(frame.width,frame.height)
    next.load(frame,old)
    const common = {seq,original,tileCount:frame.tiles.length}
    let report: ScrollReport
    let anchor: Anchor | undefined
    if (!old || !prev) {
      report = {...common,status:'baseline'}
    } else if (coverage.reset || coverage.gap || !coverage.elapsedUs) {
      report = {...common,status:'unresolved',reason:coverage.reset?'reset':'gap'}
    } else {
      const match = estimate(old,next,prev.motion)
      if (typeof match==='string') report = {...common,status:'unresolved',reason:match}
      else {
        const result = compare(old,next,prev.original.source,original.source,coverage.elapsedUs,match,this.anchor)
        if (result) {
          report = {...common,status:'scroll',motion:result.motion}
          anchor = result.track
        } else report = {...common,status:'unresolved',reason:'residual'}
      }
    }
    this.anchor = anchor
    this.current = next
    this.spare = old
    this.latest = Object.freeze(report)
    if (coverage.gap) this.record('gap',report)
    else if (report.motion) {
      const {dx,dy,residual,fixedDelta,drift} = report.motion
      if (prev?.motion?.dx!==dx || prev.motion.dy!==dy || !sameBody(prev.motion.body,report.motion.body))
        this.record('scroll',report)
      if (residual.pixels) this.record('residual',report)
      if (fixedDelta.pixels) this.record('fixed',report)
      if (drift.pixels) this.record('drift',report)
    } else if (prev?.motion) this.record('lost-match',report)
    return report
  }

  read(now = performance.now()) {
    return this.p1.read(now) ? this.latest : undefined
  }

  private record(kind: ScrollEvent['kind'], evidence: ScrollReport) {
    this.events.push(Object.freeze({kind,evidence,id:++this.serial}))
    if (this.events.length>64) this.events.shift()
  }

  since(id = 0) {
    return {
      lost:Math.max(0,(this.events[0]?.id ?? 1)-1-id),
      events:this.events.filter(e=>e.id>id),
    }
  }

  // Independent cursor for the unfiltered P1 events. A rejected translation
  // can never discard the original observation or replace the caller's tiles.
  originalSince(id = 0) {
    return this.p1.since(id)
  }

  stop() {
    this.p1.stop()
    this.current = this.spare = undefined
    this.anchor = this.latest = undefined
    this.events = []
  }
}
