import type { FrameSource, VisualFrame } from './protocol.ts'
import { displacement, Reference, Regions, SIDE, type Shift } from './regions.ts'

// Experimental subscriber only. It consumes validated frames from FrameHub or
// TileCache and never emits actions, control labels, coordinates for input or images.
const SHORT_US = 250_000
const LONG_US = 2_000_000
const RESET_US = 500_000
const COLOR_STEP = 24
const MIN_SHIFT = 0.65
const CONFIRM_US = 40_000
const EVENT_LIMIT = 64

type Reset = 'first' | 'interrupted' | 'untimed' | 'clock' | 'long-gap'
type Scale = 'previous' | 'short' | 'long' | 'anchor'
type Mode = 'multi' | 'previous'
interface Stamped {
  seq: number
  source: FrameSource
}
interface Coverage {
  readonly reset?: Reset
  readonly elapsedUs?: number
  readonly nativeSkipped: number
  readonly readerSkipped: number
  readonly unchanged: number
  readonly irregular: boolean
  readonly gap: boolean
}
interface Evidence {
  readonly cell: number
  readonly scale: Scale
  readonly fromSample: number
  readonly fromUs: number
  readonly spansGap: boolean
  readonly cells: number
}
export interface Report extends Stamped {
  readonly coverage: Coverage
  readonly appearance?: Evidence & { readonly delta: number; readonly widespread: boolean }
  readonly structure?: Evidence & Readonly<Shift>
  readonly reason?: 'gap' | 'confirming' | 'ambiguous'
  readonly uncertain: boolean
}
export interface ObservationEvent {
  readonly id: number
  readonly kind: 'gap' | 'appearance' | 'edge-shift' | 'settled'
  readonly evidence: Report
  // First region entering this state. The frame peak in evidence can be
  // elsewhere, for example when a quieter control changes beside a video.
  readonly firstCell?: number
}

function coverage(frame: Stamped, last: Stamped | undefined, periodUs: number): Coverage {
  const src = frame.source, prior = last?.source
  const nativeSkipped = prior ? src.coalesced - prior.coalesced : 0
  const readerSkipped = last ? frame.seq - last.seq - 1 : 0
  const unchanged = prior ? src.unchanged - prior.unchanged : 0
  const elapsedUs = src.displayUs === undefined || prior?.displayUs === undefined
    ? undefined : src.displayUs - prior.displayUs
  const reset: Reset | undefined = src.displayUs === undefined ? 'untimed'
    : !prior ? 'first'
    : src.breaks !== prior.breaks ? 'interrupted'
    : elapsedUs === undefined || elapsedUs <= 0 ? 'clock'
    : elapsedUs > Math.max(RESET_US, periodUs * (unchanged + 2.5)) ? 'long-gap' : undefined
  // A cadence anomaly is uncertainty, not an estimate of unobserved frame count.
  const irregular = !!prior && elapsedUs !== undefined &&
    elapsedUs > periodUs * (src.sample - prior.sample + 1.5)
  const gap = !!(nativeSkipped || readerSkipped || irregular || (reset && reset !== 'first'))
  return Object.freeze({reset, elapsedUs, nativeSkipped, readerSkipped, unchanged, irregular, gap})
}

interface Pending {
  axis: Shift['axis']
  sign: number
  start: number
}

class History {
  readonly regions: Regions
  private banks: [Scale, Reference][]
  private previous: Reference
  private hold: Reference
  private motion = new Map<number, Pending>()
  private mode: Mode
  private live: Uint8Array
  private lastGap = 0

  constructor(width: number, height: number, mode: Mode) {
    this.mode = mode
    this.regions = new Regions(width, height)
    const n = this.regions.count
    this.live = new Uint8Array(n)
    this.previous = new Reference(n)
    this.hold = new Reference(n)
    this.banks = [['previous', this.previous]]
    if (mode === 'multi') {
      for (const scale of ['short','long','anchor'] as const) this.banks.push([scale, new Reference(n)])
    }
  }

  private seed(i: number) {
    for (const [, ref] of this.banks) ref.copy(i, this.regions.current)
    this.live[i] = 0
    this.motion.delete(i)
    this.hold.sample[i] = 0
  }

  private confirmed(i: number, shift: Shift | undefined, at: number) {
    if (!shift || Math.abs(shift.pixels) < MIN_SHIFT) {
      this.motion.delete(i)
      return false
    }
    const candidate = this.motion.get(i)
    const sign = Math.sign(shift.pixels)
    if (!candidate || candidate.axis !== shift.axis || candidate.sign !== sign) {
      this.motion.set(i, {axis:shift.axis, sign, start:at})
      return false
    }
    return at - candidate.start >= CONFIRM_US
  }

  // Never roll the persistent anchor just because a timer fired. Only this
  // region may rebase, after a reported change and fresh, stable observations.
  private stable(i: number, at: number) {
    const current = this.regions.current, hold = this.hold
    if (!hold.sample[i] || current.difference(i, hold) > 2 ||
        Math.abs(displacement(i, current, hold)?.pixels ?? 0) > 0.035) {
      hold.copy(i, current)
      return false
    }
    return at - hold.time[i] >= SHORT_US && current.sample[i] - hold.sample[i] >= 6
  }

  compare(frame: VisualFrame, stamp: Stamped, timeline: Coverage) {
    const {regions, banks} = this
    const {current, count} = regions
    const dirty = regions.update(frame)
    const at = stamp.source.displayUs ?? 0
    if (timeline.gap) {
      this.motion.clear()
      this.lastGap = stamp.source.sample
    }
    let appearance: Report['appearance'], structure: Report['structure']
    let colorCount = 0, edgeCount = 0, bright = 0, dim = 0
    let visible = false, comparable = false
    let newColor: number | undefined, newEdge: number | undefined, settled: number | undefined
    for (let i = 0; i < count; i++) {
      if (!timeline.reset && !dirty[i] && !this.live[i] && !this.motion.has(i)) continue
      current.sample[i] = stamp.source.sample
      current.time[i] = at
      if (timeline.reset) {
        this.seed(i)
        continue
      }
      let delta = 0, colorIndex = 0, motionIndex = 0
      let shift: Shift | undefined
      for (let k = 0; k < banks.length; k++) {
        const ref = banks[k][1]
        const diff = current.difference(i, ref)
        if (diff > delta) { delta = diff; colorIndex = k }
        const d = displacement(i, current, ref)
        // A flash can land exactly on a timed refresh. When the reliable
        // event anchor agrees with the current edge, that stale excursion
        // must not turn into a persistent movement in the opposite direction.
        const returned = banks[k][0] === 'anchor' && d && Math.abs(d.pixels) < MIN_SHIFT
        if (d && (returned || !shift || Math.abs(d.pixels) > Math.abs(shift.pixels))) {
          shift = d
          motionIndex = k
        }
      }
      const [scale, ref] = banks[colorIndex]
      if (delta >= 8 || (delta >= 2 && current.coherent(i, ref))) {
        visible = true
        if (shift) comparable = true
      }
      const gain = current.mean[i] - ref.mean[i]
      // A darker region can respond less strongly to the very same gain.
      // Only report a widespread response when a full threshold crossing
      // elsewhere in the frame also supplies an appearance event.
      if (gain >= COLOR_STEP / 2) bright++
      if (gain <= -COLOR_STEP / 2) dim++
      const previous = this.live[i]
      let flags = 0
      if (delta >= COLOR_STEP) {
        if (!appearance || delta > appearance.delta)
          appearance = {cell:i, scale, fromSample:ref.sample[i], fromUs:ref.time[i],
            spansGap:ref.sample[i] < this.lastGap, cells:0, delta, widespread:false}
        colorCount++
        flags |= 1
        if (!(previous & 1)) newColor ??= i
      }
      if (this.confirmed(i, shift, at) && shift) {
        const [scale, ref] = banks[motionIndex]
        if (!structure || Math.abs(shift.pixels) > Math.abs(structure.pixels))
          structure = {cell:i, scale, fromSample:ref.sample[i], fromUs:ref.time[i],
            spansGap:ref.sample[i] < this.lastGap, cells:0, ...shift}
        edgeCount++
        flags |= 2
        if (!(previous & 2)) newEdge ??= i
      }
      this.live[i] = flags
      if (timeline.gap || !flags || flags !== previous) this.hold.sample[i] = 0
      if (flags && this.mode === 'multi' && this.stable(i, at)) {
        this.seed(i)
        settled ??= i
        continue
      }
      this.previous.copy(i, current)
      if (this.mode === 'multi') {
        const short = banks[1][1], long = banks[2][1]
        if (at - short.time[i] >= SHORT_US) short.copy(i, current)
        if (at - long.time[i] >= LONG_US) long.copy(i, current)
      }
    }
    if (appearance) appearance = Object.freeze({...appearance, cells:colorCount,
      widespread:Math.max(bright, dim) >= count * 0.75})
    if (structure) structure = Object.freeze({...structure, cells:edgeCount})
    const reason = timeline.gap ? 'gap' : structure ? undefined
      : this.motion.size ? 'confirming' : visible && !comparable ? 'ambiguous' : undefined
    const report: Report = Object.freeze({...stamp, coverage:timeline, appearance, structure,
      reason, uncertain:reason !== undefined})
    return {report, newColor, newEdge, settled}
  }
}

export class VisualTracker {
  private history?: History
  private latest?: Report
  private received = 0
  private serial = 0
  private events: ObservationEvent[] = []
  private stopped = false
  private mode: Mode
  private periodUs: number

  constructor(options: {fps?: number; mode?: Mode} = {}) {
    const fps = options.fps ?? 30
    if (!Number.isInteger(fps) || fps < 1 || fps > 30) throw RangeError('Invalid capture rate')
    this.periodUs = 1_000_000 / fps
    this.mode = options.mode ?? 'multi'
  }

  accept(frame: VisualFrame): Report {
    if (this.stopped) throw Error('Closed visual observer')
    const source = frame.source, last = this.latest
    if (!source) throw Error('Source tracking required')
    if (!last && !frame.full) throw Error('Missing visual baseline')
    if (last && (last.source.epoch !== source.epoch || source.sample <= last.source.sample ||
        source.coalesced < last.source.coalesced || source.unchanged < last.source.unchanged ||
        source.breaks < last.source.breaks || last.seq >= frame.seq ||
        ((frame.seq !== last.seq + 1 || source.breaks !== last.source.breaks) && !frame.full)))
      throw Error('Stale or incomplete visual frame')
    const history = this.history ??= new History(frame.width, frame.height, this.mode)
    if (history.regions.width !== frame.width || history.regions.height !== frame.height)
      throw Error('Visual stream changed size')
    const stamp = {seq:frame.seq, source}
    const timeline = coverage(stamp, last, this.periodUs)
    const {report, newColor, newEdge, settled} = history.compare(frame, stamp, timeline)
    this.latest = report
    this.received = performance.now()
    if (timeline.gap) this.record('gap', report)
    if (newColor !== undefined) this.record('appearance', report, newColor)
    if (newEdge !== undefined) this.record('edge-shift', report, newEdge)
    if (settled !== undefined) this.record('settled', report, settled)
    return report
  }

  // Expiry is local to the reader. Source timestamps alone cannot establish
  // the age of a packet in another process's clock domain.
  read(now = performance.now()) {
    return now >= this.received && now - this.received <= RESET_US / 1000 ? this.latest : undefined
  }

  private record(kind: ObservationEvent['kind'], evidence: Report, firstCell?: number) {
    this.events.push(Object.freeze({kind, evidence, firstCell, id:++this.serial}))
    if (this.events.length > EVENT_LIMIT) this.events.shift()
  }

  since(id = 0) {
    const lost = Math.max(0, (this.events[0]?.id ?? 1) - 1 - id)
    return {lost, events:this.events.filter(event=>event.id > id)}
  }

  stop() {
    this.stopped = true
    this.history = this.latest = undefined
    this.events = []
  }
}

export { SIDE }
