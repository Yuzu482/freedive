import { TileCache, type VisualFrame } from '../visual-p1/protocol.ts'
import { MotionTracker, type MotionReport } from '../visual-p3/tracker.ts'
import { Cadence, MAX_STRIDE, SLOT_MS, type Policy } from './cadence.ts'
import { ChangeProbe, type Preview } from './preview.ts'

// Experimental offline input. Times ending in Ms share a monotone local
// clock. The native display clock has a different origin and stays intact.
export const FRESH_MS = 250
const MAX_WAIT_MS = 2*SLOT_MS
type Capture = () => Omit<VisualFrame,'full'> | undefined
interface Pending {
  slot: number
  capturedMs: number
  generation: number
  frame: VisualFrame
}
export interface Work {
  readonly slot: number
  readonly capturedMs: number
  readonly startedMs: number
  readonly generation: number
  readonly seq: number
}
export interface Observation extends Work {
  readonly finishedMs: number
  readonly report: MotionReport
}
export interface Result extends Observation {
  readonly disposition: 'current' | 'expired' | 'superseded'
}

// A single observer, one running job and at most one waiting packet. Every
// admitted packet must pass through TileCache, including a replaced delta.
// The caller drives begin/finish so service can be physical or replayed.
export class MotionLane {
  private cache = new TileCache()
  private readonly cadence: Cadence
  private readonly adaptive: boolean
  private readonly probe?: ChangeProbe
  private tracker = new MotionTracker({fps:10})
  private generation = 1
  private tracking = 1
  private clock = -1
  private lastSlot?: number
  private lastCapture?: number
  private stamp?: {display: number | undefined, captured: number, breaks: number, coalesced: number}
  private pending?: Pending
  private running?: {work: Work, report: MotionReport}
  private latest?: Observation
  private closed = false
  private previousSeq = 0
  private minimumSeq = 0
  private readonly counts = {opportunities:0, absent:0, paced:0, busy:0, samples:0, silent:0,
    packets:0, replaced:0, abandoned:0, resets:0, started:0, finished:0, expired:0, superseded:0,
    previews:0, hints:0}

  constructor(policy: Policy | 'preview' = 'adaptive') {
    if (policy === 'preview') this.probe = new ChangeProbe()
    this.cadence = new Cadence(policy === 'preview' ? 'adaptive' : policy)
    this.adaptive = policy === 'adaptive' || policy === 'preview'
  }

  get state() {
    return {...this.counts, generation:this.generation, targetMs:this.cadence.targetMs, promoted:this.cadence.promotions,
      waiting:!!this.pending, active:!!this.running, closed:this.closed}
  }

  private advance(now: number) {
    if (this.closed) throw Error('Closed motion lane')
    if (!Number.isFinite(now) || now < 0 || now < this.clock) throw RangeError('Invalid local time')
    this.clock = now
  }

  private invalidate(keepWaiting = false) {
    if (this.tracking !== this.generation && !this.pending) return
    this.generation++
    this.counts.resets++
    this.latest = undefined
    if (this.pending && keepWaiting) this.pending.generation = this.generation
    else if (this.pending) {
      this.counts.abandoned++
      this.pending = undefined
    }
  }

  // Capture is synchronous and lazy. Undefined means the encoder saw no
  // change. No call at all means the source was deliberately rate limited.
  offer(slot: number, capturedMs: number, capture: Capture, preview?: Preview) {
    this.advance(capturedMs)
    if (!Number.isSafeInteger(slot) || slot < 0 || (this.lastSlot !== undefined && slot <= this.lastSlot))
      throw RangeError('Invalid source opportunity')
    const active = this.running?.work
    const missing = this.lastSlot === undefined ? 0 : slot-this.lastSlot-1
    let hint = false
    if (this.probe) {
      if (missing || !preview) this.probe.clear()
      if (preview) {
        try { hint = this.probe.inspect(preview) }
        catch (error) { this.stop(); throw error }
        this.counts.previews++
        if (hint) this.counts.hints++
      }
    }
    const choice = this.cadence.select(slot,active && capturedMs-active.startedMs,!!this.pending,hint)
    this.counts.absent += missing
    this.counts.opportunities++
    this.lastSlot = slot
    if (missing) this.invalidate()
    if (choice !== 'sample') {
      this.counts[choice]++
      return choice
    }
    // Beyond the supported sampling interval we cannot attest continuous
    // movement, even if no accepted packet number was lost.
    if (!missing && this.lastCapture !== undefined &&
        capturedMs-this.lastCapture > (MAX_STRIDE+0.5)*SLOT_MS) this.invalidate()
    this.lastCapture = capturedMs
    this.counts.samples++
    try {
      const packet = capture()
      if (!packet) {
        this.counts.silent++
        return choice
      }
      const frame = this.cache.accept(packet)
      const src = frame.source
      if (!src) throw Error('Tracked source required')
      if (this.probe && preview && (preview.width !== frame.width || preview.height !== frame.height))
        throw Error('Preview and encoded frame sizes differ')
      const prev = this.stamp, display = src.displayUs
      // Compare elapsed intervals, never absolute timestamps across clocks.
      // Native gaps remain visible to P1/P3 with their original counters.
      if (prev && display !== undefined && prev.display !== undefined && display > prev.display &&
          src.breaks === prev.breaks && src.coalesced === prev.coalesced &&
          Math.abs((display-prev.display)/1000-(capturedMs-prev.captured)) > SLOT_MS)
        this.invalidate()
      if (display === undefined || (prev && (src.breaks !== prev.breaks || src.coalesced !== prev.coalesced ||
          (prev.display !== undefined && display <= prev.display)))) {
        this.probe?.clear()
        this.latest = undefined
        this.minimumSeq = frame.seq
      }
      this.stamp = {display,captured:capturedMs,breaks:src.breaks,coalesced:src.coalesced}
      this.counts.packets++
      if (this.pending) this.counts.replaced++
      this.pending = {slot,capturedMs,generation:this.generation,frame}
      return choice
    } catch (error) {
      this.stop()
      throw error
    }
  }

  begin(startedMs: number): Work | undefined {
    this.advance(startedMs)
    if (this.running) throw Error('Analysis already running')
    const next = this.pending
    if (!next) return
    if (this.adaptive && startedMs-next.capturedMs > MAX_WAIT_MS) {
      this.invalidate()
      return
    }
    this.pending = undefined
    const {slot,capturedMs,generation,frame} = next
    const restart = this.tracking !== generation
    if (restart) {
      this.tracker.stop()
      this.tracker = new MotionTracker({fps:10})
      this.tracking = generation
    }
    const input = restart || this.previousSeq+1 !== frame.seq ? this.cache.snapshot()! : frame
    const work = Object.freeze({slot,capturedMs,startedMs,generation,seq:frame.seq})
    try {
      const report = this.tracker.accept(input)
      this.running = {work,report}
      this.previousSeq = frame.seq
      this.counts.started++
      return work
    } catch (error) {
      this.stop()
      throw error
    }
  }

  // Diagnostic results can include stale evidence for scoring. Only read()
  // exposes current observations. A late completion cannot refresh their TTL.
  finish(work: Work, finishedMs: number): Result {
    this.advance(finishedMs)
    if (work !== this.running?.work || !this.running) throw Error('Unexpected completion')
    const {report} = this.running
    this.running = undefined
    this.cadence.observe(finishedMs-work.startedMs)
    this.counts.finished++
    const observation = Object.freeze({...work,finishedMs,report})
    const disposition = work.generation !== this.generation || work.seq < this.minimumSeq ? 'superseded' :
      finishedMs-work.capturedMs >= FRESH_MS ? 'expired' : 'current'
    if (disposition === 'current') this.latest = observation
    else {
      this.counts[disposition]++
      if (disposition === 'expired') this.invalidate(true)
    }
    return Object.freeze({...observation,disposition})
  }

  read(nowMs: number): Observation | undefined {
    if (this.closed) return
    this.advance(nowMs)
    if (this.latest && nowMs-this.latest.capturedMs < FRESH_MS) return this.latest
  }

  stop() {
    this.closed = true
    this.probe?.clear()
    this.tracker.stop()
    this.pending = this.running = this.latest = undefined
    this.cache = new TileCache()
  }
}
