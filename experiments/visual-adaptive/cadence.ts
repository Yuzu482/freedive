// One opportunity per 30 Hz source slot, *before* FrameSender.offer.
// Slot numbers are independent of packet sequences. Optional source-side
// color hints can request one early sample without changing history.
export const SLOT_MS = 1000 / 30
export const MAX_STRIDE = 5
export type Policy = 'adaptive' | 'idle' | 'fixed30' | 'fixed15' | 'fixed10'
export type Decision = 'sample' | 'paced' | 'busy'
const fixed = {fixed30:1, fixed15:2, fixed10:3}
const maximum = SLOT_MS * MAX_STRIDE

export class Cadence {
  private readonly policy: Policy
  private readonly recent: number[] = []
  private budget = SLOT_MS
  private phase = 0
  private selected?: number
  private healthy = 0
  private estimate = 0
  private lastBusySlot = 0
  private hintSlot = -Infinity
  private promoted = 0
  private previous?: number

  constructor(policy: Policy = 'adaptive') {
    if (policy !== 'idle' && policy !== 'adaptive' && !Object.hasOwn(fixed,policy))
      throw RangeError('Unknown sampling policy')
    this.policy = policy
    if (policy !== 'adaptive' && policy !== 'idle') this.budget *= fixed[policy]
  }

  get targetMs() { return this.budget }
  get promotions() { return this.promoted }

  // Only completed service costs enter the estimator. An isolated stall
  // should close the gate while it lasts, not poison the next few seconds.
  observe(serviceMs: number) {
    if (!Number.isFinite(serviceMs) || serviceMs < 0) throw RangeError('Invalid service time')
    if (this.policy !== 'adaptive') return
    this.lastBusySlot = this.previous ?? 0
    if (this.recent.length === 5) this.recent.shift()
    this.recent.push(serviceMs)
    if (this.recent.length < 2) return
    // A scene change can reduce the cost by an order of magnitude. Two
    // consecutive cheap completions are stronger evidence than a single dip.
    const tail = this.recent.slice(-2)
    if (this.budget > SLOT_MS && Math.max(...tail)*1.05 < this.budget*0.60) {
      this.recent.splice(0,this.recent.length-2)
      this.budget = Math.max(SLOT_MS,Math.max(...tail)*1.05)
      this.healthy = 0
    }
    const costs = this.recent.toSorted((a,b)=>a-b)
    this.estimate = costs[Math.ceil(costs.length*0.75)-1]
    const desired = Math.min(maximum, Math.max(SLOT_MS,this.estimate*1.05))
    if (desired > this.budget*1.04) {
      this.budget = desired
      this.healthy = 0
    } else if (desired < this.budget*0.88 || (desired === SLOT_MS && this.budget > SLOT_MS)) {
      if (++this.healthy >= 2) {
        this.budget = Math.max(desired,this.budget*0.65)
        this.healthy = 0
      }
    } else this.healthy = 0
  }

  // A fractional period carries only the phase error of the last selection.
  // Never bank permits during a stall. An already queued packet consumes the
  // only spare credit. A short predicted wait can fill a fractional slot.
  select(slot: number, activeMs: number | undefined, pending: boolean, hint = false): Decision {
    if (!Number.isSafeInteger(slot) || slot < 0 || (this.previous !== undefined && slot <= this.previous)
        || (activeMs !== undefined && (!Number.isFinite(activeMs) || activeMs < 0)))
      throw RangeError('Invalid sampling clock')
    const delta = this.previous === undefined ? 0 : slot-this.previous
    this.previous = slot
    const p = this.policy
    if (p !== 'adaptive' && p !== 'idle') return slot % fixed[p] === 0 ? 'sample' : 'paced'
    if (p === 'idle') return activeMs === undefined && !pending ? 'sample' : 'busy'
    if (activeMs !== undefined || pending) this.lastBusySlot = slot
    else if (this.recent.length && slot-this.lastBusySlot >= 15) {
      // A silent encoder supplies no completion feedback. Probe after idle
      // instead of indefinitely inheriting a busy scene's service estimate.
      this.recent.length = this.healthy = this.estimate = 0
      this.budget = SLOT_MS
    }
    const elapsed = this.selected === undefined || delta !== 1 ? this.budget : (slot-this.selected)*SLOT_MS
    if (delta !== 1) this.phase = 0
    const early = elapsed+this.phase+1e-6 < this.budget
    // One high observation restricts speculative queuing immediately, even
    // when it was not enough to change the sustained rate.
    const forecast = Math.max(this.estimate,this.recent.at(-1) ?? 0)
    const unsafe = activeMs !== undefined && (this.recent.length < 2 ||
      forecast > maximum || activeMs > forecast + SLOT_MS*0.4)
    const wait = activeMs === undefined ? 0 : forecast-activeMs
    // At most one priority admission in six slots. Pay for it by restarting
    // the sampling period, never by replacing a waiting observation.
    const headroom = Math.min(SLOT_MS*1.8,maximum+SLOT_MS*0.60-forecast)
    if (hint && !pending && !unsafe && wait <= headroom && slot-this.hintSlot>=6) {
      this.hintSlot = slot
      if (early || wait > SLOT_MS*0.72) {
        this.promoted++
        this.phase = 0
        this.selected = slot
        return 'sample'
      }
    }
    if (early) return 'paced'
    if (pending || unsafe || wait > SLOT_MS*0.72) {
      this.phase = 0
      return 'busy'
    }
    const excess = elapsed+this.phase-this.budget
    this.phase = excess >= SLOT_MS-1e-6 ? 0 : Math.max(0,excess)
    this.selected = slot
    return 'sample'
  }
}
