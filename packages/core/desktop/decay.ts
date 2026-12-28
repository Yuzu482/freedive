import {requireDesktop} from './protocol.js'

export type DecayOptions = Readonly<{
  /** Synchronous elapsed milliseconds. A rollback invalidates existing evidence. */
  now?:()=>number
  /** Base half-life. Supplying this alone preserves a fixed interval. */
  halfLifeMs?:number
  /** Auto-tune subsequent observations. Default on for the bundled hosts. */
  adaptive?:boolean
}>
export type DecayPolicy = ReturnType<typeof decayPolicy>
export type ObservationTime = Readonly<{at:number, halfLifeMs:number}>
export type Stability = ObservationTime & Readonly<{run:number}>

function validHalfLife(ms:number) {
  return Number.isSafeInteger(ms) && ms>0 && Number.isSafeInteger(4*ms)
}

// Wall time covers suspend on platforms where the steady clock pauses.
// Carry the larger elapsed value forward with every steady tick so a wall
// correction cannot freeze decay. Avoid summing rounded wall-clock deltas.
function elapsedClock() {
  let origin=Date.now(), lastWall=origin, tick=performance.now(), elapsed=0
  return ()=>{
    const wall=Date.now(), next=performance.now()
    elapsed=Math.max(wall-origin,elapsed+Math.max(0,next-tick))
    if (wall<lastWall) origin=wall-elapsed
    lastWall=wall
    tick=next
    return elapsed
  }
}

export function decayConfig(options:DecayOptions={}) {
  requireDesktop(options && typeof options==='object' && !Array.isArray(options),'invalid')
  const {halfLifeMs:base,adaptive=base===undefined,now}=options
  const halfLifeMs=base===undefined ? 30*60*1000 : base
  requireDesktop(typeof adaptive==='boolean' && validHalfLife(halfLifeMs) &&
    (!adaptive || validHalfLife(3*halfLifeMs)) && (now===undefined || typeof now==='function'),'invalid')
  return Object.freeze({halfLifeMs,adaptive,now})
}

export function decayPolicy(options:DecayOptions={}) {
  const {halfLifeMs,adaptive,now}=decayConfig(options)
  const maxHalfLifeMs=adaptive ? 3*halfLifeMs : halfLifeMs
  const read=now ?? elapsedClock()
  let previous=0
  return Object.freeze({
    halfLifeMs,adaptive,maxHalfLifeMs,
    now():number|undefined {
      try {
        const time=read()
        if (Number.isFinite(time) && time>=0 && time<=Number.MAX_SAFE_INTEGER-maxHalfLifeMs) {
          const rollback=time<previous
          previous=time
          return rollback ? undefined : time
        }
      } catch { /* An unavailable clock invalidates this generation. */ }
      previous=0
      return undefined
    },
  })
}

/** Only verified observations advance a run. Reads cannot extend it. */
export function currentStability(policy:DecayPolicy, prior:Stability|undefined, at:number) {
  if (policy.adaptive && prior && at>=prior.at && at-prior.at<4*prior.halfLifeMs) return prior
}

/** A conflict cuts the horizon immediately. Recover at the base rate
 * before earning a longer one. Never resize an existing observation. */
export function advance(policy:DecayPolicy, previous:Stability|undefined, at:number,
                        outcome:'match'|'conflict'):Stability {
  const base=policy.halfLifeMs
  if (!policy.adaptive) return {at,run:0,halfLifeMs:base}
  const prior=currentStability(policy,previous,at)
  const reduced=prior && prior.halfLifeMs<base
  if (outcome==='conflict') {
    return {at,run:0,halfLifeMs:Math.max(1,Math.round(base/(reduced ? 4 : 2)))}
  }
  const run=Math.min(8,(prior?.run ?? 0)+1)
  if (reduced) {
    if (run<4) return {at,run,halfLifeMs:prior.halfLifeMs}
    return {at,run:1,halfLifeMs:base}
  }
  return {at,run,halfLifeMs:base*(run>=8 ? 3 : run>=4 ? 2 : 1)}
}

type Time = number|ObservationTime
function ageInHalfLives(value:Time, now:number, base:number) {
  const at=typeof value==='number' ? value : value?.at
  const interval=typeof value==='number' ? base : value?.halfLifeMs
  if (!Number.isFinite(at) || at<0 || at>now || !validHalfLife(interval)) return
  return (now-at)/interval
}

/** Freshness-adjusted evidence for a matched alternative, not a probability. */
export function strength(hits:readonly Time[], controlAt:Time|undefined, now:number, halfLifeMs:number) {
  if (!validHalfLife(halfLifeMs) || !Number.isFinite(now) || controlAt===undefined) return
  const controlAge=ageInHalfLives(controlAt,now,halfLifeMs)
  if (controlAge===undefined || controlAge>=1) return
  let support=0, weight=0
  for (let i=Math.max(0,hits.length-8);i<hits.length;i++) {
    const age=ageInHalfLives(hits[i],now,halfLifeMs)
    if (age===undefined) return
    if (age>=4) continue
    support++
    weight+=2**(-age)
  }
  if (support<2 || weight<1.5) return
  return {support,confidence:Math.min(1,weight/2,2**(-controlAge))}
}
