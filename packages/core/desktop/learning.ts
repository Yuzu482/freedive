import {behaviorTable} from '@freedive/core'
import {advance, currentStability, decayPolicy, strength, type DecayOptions, type DecayPolicy,
  type Stability} from './decay.js'
import type {Effect, Snapshot} from './protocol.js'

/** An observation describes the application's response, never user preference,
 * permission to act, or proof that the same response will happen again. */
export type EffectPrediction = Readonly<{
  support: number
  success: number
  partial: number
  ineffective: number
  consistent: boolean
  prediction: 'success' | 'partial' | 'ineffective' | 'unknown'
}>
export interface EffectLearning {
  /** Cumulative accepted samples in this generation. Each prediction uses a
   * bounded history and at most one vote per session for that action. */
  count(): number
  predict(effect: Effect): EffectPrediction
  /** Decayed evidence strength, zero when abstaining. Not a probability. */
  confidence(effect: Effect): number
  /** Current half-life for this action. Older votes retain their own lifetimes. */
  halfLifeMs(effect: Effect): number
  clear(): void
}

// Node 24's synchronous built-in keeps the optional learning path free of
// awaits between admission and dispatch. The SDK has no @types/node dependency.
declare const process: {
  getBuiltinModule(name: 'node:crypto'): {
    createHmac(algorithm: 'sha256', key: Uint8Array): {update(s: string): {digest(format: 'hex'): string}}
  }
}

const outcomes = ['success','partial','ineffective'] as const
type State = {
  table: ReturnType<typeof behaviorTable>
  policy: DecayPolicy
  secret: Uint8Array<ArrayBuffer>
  voters: WeakMap<object, object>
  ordinal: number
}
const owners = new WeakMap<EffectLearning, State>()

/** Private, per-owner equality tags. Never exposed in predictions or audits. */
export function localTag(secret:Uint8Array, data:unknown) {
  return process.getBuiltinModule('node:crypto').createHmac('sha256',secret)
    .update(JSON.stringify(data)).digest('hex')
}

// The table key is a pair of local integers. Never index document content,
// drafts, queries, window titles, PIDs or device refs. Keep the control name,
// direction and type of requested evidence distinguishable within this owner.
function key(state: State, effect: Effect) {
  const goal = effect.result
  const indicator = effect.action === 'press' ? effect.expect : undefined
  // A multi-indicator result is distinct from either single assertion.
  // Conjunction order and the caller's skip policy do not change app behavior.
  const group = effect.action === 'press' ? effect.expectAll?.map(item=>
    JSON.stringify([item.label,item.checked])).sort() : undefined
  const shape = [effect.action, effect.label, effect.action === 'check' ? effect.checked : null,
    indicator?.label, indicator?.checked, group, goal?.role, goal?.label, goal?.test,
    // Never borrow regular press/fill votes for an untrained dispatch mode.
    !!(effect.action==='press' && effect.menu || effect.action==='fill' && effect.mode)]
  const tag = localTag(state.secret,shape)
  return {before:parseInt(tag.slice(0,12),16), target:parseInt(tag.slice(12,24),16)}
}

function reset(state: State) {
  state.table.clear()
  state.voters = new WeakMap()
  state.ordinal = 0
  crypto.getRandomValues(state.secret)
}

function observeTime(state: State) {
  const generation = state.voters
  const at = state.policy.now()
  if (generation !== state.voters) return
  if (at === undefined) reset(state)
  return at
}

/** Keep one instance per trusted application, document and version. Passing
 * the same handle to another session explicitly opts into sharing that scope. */
export function createEffectLearning(options?: DecayOptions): EffectLearning {
  const policy=decayPolicy(options)
  // The table owns a small, independent profile per action. Clearing or
  // evicting a row retires the profile together with its evidence.
  const table=behaviorTable(()=>{
    let prior:Stability|undefined
    return {
      observe(at,outcome) {
        prior=advance(policy,prior,at,outcome)
        return prior.halfLifeMs
      },
      current(now) {
        return currentStability(policy,prior,now)?.halfLifeMs ?? policy.halfLifeMs
      },
    }
  })
  const state: State = {policy,table,secret:crypto.getRandomValues(new Uint8Array(32)),voters:new WeakMap(),ordinal:0}
  function evidence(effect: Effect) {
    const now = observeTime(state)
    const {before,target} = key(state,effect)
    const {prediction:row,hits,halfLifeMs}=table.timed(before,target,now ?? Infinity)
    // Keep the three-session gate. For effects the most recent independent
    // readback itself must be fresh, even if older votes carry enough mass.
    const score = row.consistent && now !== undefined ? strength(hits,hits.at(-1),now,policy.halfLifeMs) : undefined
    return {row,confidence:score?.confidence ?? 0,halfLifeMs:halfLifeMs ?? policy.halfLifeMs}
  }
  const memory: EffectLearning = Object.freeze({
    count:state.table.count,
    predict(effect: Effect): EffectPrediction {
      const {row,confidence} = evidence(effect)
      const counts = {success:0,partial:0,ineffective:0}
      for (const group of row.outcomes) counts[outcomes[group.after]] = group.count
      return Object.freeze({...counts,support:row.support,consistent:confidence>0,
        prediction:confidence>0 ? outcomes[row.outcomes[0].after] : 'unknown'})
    },
    confidence:(effect: Effect) => evidence(effect).confidence,
    halfLifeMs:(effect: Effect) => evidence(effect).halfLifeMs,
    clear:() => reset(state),
  })
  owners.set(memory,state)
  return memory
}

export type LearningTicket = {
  observe(after: Snapshot, verdict: EffectPrediction['prediction']): (() => boolean) | undefined
}

// This is package-private. Only the trusted driver integration has a producer.
// Separating capture from commit keeps a delayed callback from retaining any
// arguments, device state or session handles in the learned history.
export function prepareLearning(memory: EffectLearning | undefined, session: object,
                                before: Snapshot, effect: Effect): LearningTicket | undefined {
  const state = memory && owners.get(memory)
  // Do not pool different local options under a label, or retain the option as a key.
  if (!state || before.panel || effect.action==='select' ||
      effect.action==='press' && effect.menu || effect.action==='fill' && effect.mode) return
  const voter = state.voters.get(session) ?? {}
  state.voters.set(session,voter)
  return ticket(state,voter,before.revision,key(state,effect))
}

function ticket(state: State, voter: object, revision: number, tag: ReturnType<typeof key>): LearningTicket {
  const generation = state.voters
  let consumed = false
  return {
    observe(after, verdict) {
      if (consumed) return
      consumed = true
      if (state.voters !== generation || verdict === 'unknown' || after.panel || after.revision <= revision) return
      const result = outcomes.indexOf(verdict)
      if (result < 0) return
      // Timestamp the verified observation, never the later approval. Commit
      // invokes no user-supplied clock after the driver's final live check.
      const at = observeTime(state)
      if (at === undefined) return
      const ordinal = ++state.ordinal
      const sample = {
        ...tag, after:result,verified:verdict === 'success',
        delta:{effect:verdict === 'ineffective' ? 'local-unchanged' as const : 'local-change' as const,changes:[]},
        // Timings belong to the independent audit stream, not this table.
        receiptMs:0,readbackMs:0,settledMs:0,
      }
      let pending = true
      return () => {
        if (!pending || state.voters !== generation) return false
        pending = false
        return state.table.record(voter,sample,at,ordinal)
      }
    },
  }
}
