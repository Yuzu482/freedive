import {backgroundChanges, contextTag, value} from './contrast.js'
import {advance, currentStability, strength, type DecayPolicy, type ObservationTime, type Stability} from './decay.js'
import {localTag} from './learning.js'
import type {Control, Effect, Snapshot} from './protocol.js'

type Toggle = Extract<Effect,{action:'check'}>
type Comparisons = Map<string,Stability>
// A conflict removes all hits immediately. Its cutoff also excludes
// comparisons made before or during quarantine, for just this target.
type Target = {
  trend:Stability
  cutoff?:number
  comparisons?:Comparisons
  formerSource?:string
  vote?:{source:string, hits:ObservationTime[]}
}
type Scene = {targets:Map<string,Target>, controls:Comparisons}
type Memory = {secret:Uint8Array, scenes:Map<string,Scene>, tags:WeakMap<Snapshot,string|undefined>}
type Trial = {at:number, scene:string, source:string, enabled:Set<string>}
type Sample = Trial & {stamp:string, confirmations:number, waiting?:Set<number>}
const capacity = 64

function fresh():Memory {
  return {secret:crypto.getRandomValues(new Uint8Array(32)),scenes:new Map(),tags:new WeakMap()}
}

// Snapshot objects are fresh, internal protocol copies. Do the sort and
// keyed comparison just once when several candidates share a frame.
function context(memory:Memory, view:Snapshot) {
  if (!memory.tags.has(view)) memory.tags.set(view,contextTag(memory.secret,view))
  return memory.tags.get(view)
}

function actionKey(memory:Memory, source:Toggle) {
  return localTag(memory.secret,['toggle',source.label,source.checked])
}

function targetKey(memory:Memory, row:{role:'text'|'check',label:string}) {
  return localTag(memory.secret,['dependent',row.role,row.label])
}

// Within one sample, identity and exact values must survive. These tags
// only live until the next dispatch. They are never part of a scene key.
function ordered(view:Snapshot) {
  return [...view.controls].sort((a,b)=>a.ref<b.ref ? -1 : a.ref>b.ref ? 1 : 0)
}

function stamp(memory:Memory, rows:Control[], mask?:Set<number>) {
  return localTag(memory.secret,['frame',rows.map((r,i)=>
    [r.ref,r.role,r.label,mask?.has(i) ? false : r.enabled,value(r)])])
}

function sample(memory:Memory, before:Snapshot, after:Snapshot, source:Effect):Omit<Sample,'at'>|undefined {
  if (source.action!=='check' || source.result || after.panel || after.regions?.length ||
      before.controls.length!==after.controls.length || after.revision<=before.revision) return
  const scene = context(memory,before)
  if (!scene) return
  const rows = new Map(before.controls.map(row=>[row.ref,row]))
  const observed = ordered(after)
  const enabled = new Set<string>()
  const waiting = new Set<number>()
  let toggled = false
  for (const [index,next] of observed.entries()) {
    const row = rows.get(next.ref)
    if (!row || next.role!==row.role || next.label!==row.label) return
    rows.delete(row.ref)
    if (row.label===source.label) {
      if (row.role!=='check' || !row.enabled || !next.enabled || row.checked===source.checked ||
          value(next)!==source.checked) return
      toggled=true
      continue
    }
    if (value(row)!==value(next)) return
    if (row.enabled || row.role!=='check' && (row.role!=='text' || row.occupied || row.value!=='')) {
      if (row.enabled!==next.enabled) return
      continue
    }
    if (next.enabled) {
      enabled.add(targetKey(memory,row))
      if (enabled.size>3) return
    } else waiting.add(index)
  }
  if (!toggled || !enabled.size && !waiting.size) return
  return {scene,source:actionKey(memory,source),enabled,stamp:stamp(memory,observed),
    confirmations:0,waiting:enabled.size ? undefined : waiting}
}

// Allow one observation of lag. A control trial needs the entire interval
// used by a late positive, including the independent confirmation.
function confirms(memory:Memory, sample:Sample, view:Snapshot) {
  const rows=ordered(view)
  const frame=stamp(memory,rows)
  const {waiting}=sample
  sample.waiting=undefined
  if (frame===sample.stamp) {
    sample.confirmations++
    return true
  }
  if (!waiting || stamp(memory,rows,waiting)!==sample.stamp) return false
  for (const index of waiting) {
    const row=rows[index]
    if (!row.enabled || row.role!=='text' && row.role!=='check') continue
    sample.enabled.add(targetKey(memory,row))
    if (sample.enabled.size>3) return false
  }
  sample.stamp=frame
  return sample.enabled.size>0
}

function touch(memory:Memory, key:string) {
  const table = memory.scenes
  const scene:Scene = table.get(key) ?? {targets:new Map(),controls:new Map()}
  table.delete(key)
  table.set(key,scene)
  return scene
}

function trim(memory:Memory) {
  // Evict a whole starting state, never just an inconvenient counterexample.
  let size = 0
  for (const scene of memory.scenes.values()) size += Math.max(1,scene.targets.size)
  for (const [key,scene] of memory.scenes) {
    if (size<=capacity) break
    memory.scenes.delete(key)
    size -= Math.max(1,scene.targets.size)
  }
}

function expire(scene:Scene, at:number, policy:DecayPolicy) {
  for (const [source,history] of scene.controls) {
    if (at-history.at>=history.halfLifeMs && !currentStability(policy,history,at)) scene.controls.delete(source)
  }
  for (const [key,target] of scene.targets) {
    const {vote,cutoff,trend}=target
    if (vote) {
      vote.hits=vote.hits.filter(t=>at-t.at<4*t.halfLifeMs)
      if (vote.hits.length) continue
      target.vote=undefined
    }
    // A neutral observation from before quarantine may have earned a
    // longer lifetime. Keep the cutoff until even that one is unusable.
    if (cutoff!==undefined && at-cutoff<policy.maxHalfLifeMs) continue
    if (!currentStability(policy,trend,at)) scene.targets.delete(key)
  }
}

function retract(scene:Scene, key:string, at:number, policy:DecayPolicy, rival:boolean) {
  const target=scene.targets.get(key)
  const trend=advance(policy,target?.trend,at,'conflict')
  // A miss only cancels the source's support. A competing or passive
  // enablement also requires fresh comparisons after a quiet interval.
  // A shorter horizon applies prospectively. A second conflict cannot
  // bring an already scheduled end of quarantine forward.
  const cutoff=rival ? Math.max(target?.cutoff ?? 0,at+trend.halfLifeMs) : target?.cutoff
  // Only an established relation can be treated as a change of source.
  // Frequent switches keep their shorter horizon even with a fresh miss.
  const formerSource=policy.adaptive && target && target.trend.halfLifeMs>policy.halfLifeMs
    ? target.vote?.source : undefined
  // Give a disputed target its own two comparison slots. Controls seen
  // during its cooldown can still teach its unaffected siblings.
  const comparisons=rival && policy.adaptive ? new Map<string,Stability>() : target?.comparisons
  if (rival || policy.adaptive || cutoff!==undefined) scene.targets.set(key,{trend,cutoff,formerSource,comparisons})
  else scene.targets.delete(key)
}

function compare(controls:Comparisons, source:string, at:number, policy:DecayPolicy) {
  const history=advance(policy,controls.get(source),at,'match')
  controls.delete(source)
  controls.set(source,history)
  if (controls.size>2) controls.delete(controls.keys().next().value!)
}

function applyTrial(memory:Memory, trial:Trial, completed:boolean, policy:DecayPolicy) {
  const {scene:key,source,enabled,at}=trial
  const scene = completed ? touch(memory,key) : memory.scenes.get(key)
  if (!scene) return
  expire(scene,at,policy)
  for (const [target,{vote}] of scene.targets) {
    if (!vote) continue
    if (vote.source===source && !enabled.has(target)) retract(scene,target,at,policy,false)
    if (vote.source!==source && enabled.has(target)) retract(scene,target,at,policy,true)
  }
  // An audited blocked prefix can invalidate a previous neutral run.
  // It cannot contribute positive observations or new comparisons.
  if (policy.adaptive && enabled.size) {
    scene.controls.delete(source)
    for (const target of scene.targets.values()) target.comparisons?.delete(source)
  }
  if (!completed) return
  if (!enabled.size) {
    // Track the comparison independently. A long run of successful
    // toggles must never extend the life of a single old comparison.
    compare(scene.controls,source,at,policy)
    for (const target of scene.targets.values()) {
      if (target.comparisons && at>=(target.cutoff ?? 0)) compare(target.comparisons,source,at,policy)
    }
    return
  }
  for (const target of enabled) {
    const prior = scene.targets.get(target)
    if (prior?.cutoff!==undefined && at<prior.cutoff) continue
    // The old activator is now an independently verified neutral edit
    // and a different one enables the target. Start that new relation
    // at the base rate. Never transfer votes or an earned extension.
    const former=prior?.formerSource
    const neutral=former && former!==source ? (prior.comparisons ?? scene.controls).get(former) : undefined
    const replaced=prior && neutral && neutral.at>=Math.max(prior.cutoff ?? 0,prior.trend.at) &&
      at-neutral.at<neutral.halfLifeMs
    const trend=advance(policy,replaced ? undefined : prior?.trend,at,'match')
    const hits=prior?.vote?.hits.slice(-7) ?? []
    hits.push({at,halfLifeMs:trend.halfLifeMs})
    scene.targets.set(target,{trend,cutoff:prior?.cutoff,comparisons:prior?.comparisons,vote:{source,hits}})
  }
}

function score(scene:Scene, target:string, source:string, at:number, halfLife:number) {
  const entry=scene.targets.get(target)
  if (entry?.vote?.source!==source) return
  // A newer but shorter-lived comparison might already have expired.
  // Take the strongest eligible one, without combining their weights.
  let control:ObservationTime|undefined, bestAge=1
  for (const [other,history] of entry.comparisons ?? scene.controls) {
    if (other===source || entry.cutoff!==undefined && history.at<entry.cutoff) continue
    const age=(at-history.at)/history.halfLifeMs
    if (age<bestAge) {
      bestAge=age
      control=history
    }
  }
  return strength(entry.vote.hits,control,at,halfLife)
}

export interface UnlockRun {
  passive(view:Snapshot):void
  proposed(view:Snapshot):void
  observe(before:Snapshot, after:Snapshot, action:Effect):void
  confirm(view:Snapshot):void
  invalidateChanged(view:Snapshot):void
  seal():void
  commitBackground(allowNew:boolean):void
  /** An audited, verified prefix ending blocked can retract an old
   * priority. It cannot teach a new edit or supply a comparison. */
  commit(allowPositive?:boolean):void
}

/** One issued window grant. Evidence can prioritize a requested toggle,
 * never create an action, confer authority or replace a readback. */
export class Unlocks {
  #memory = fresh()

  constructor(private readonly decay:DecayPolicy) {}

  #time(memory:Memory) {
    if (memory!==this.#memory) return
    const at=this.decay.now()
    if (memory!==this.#memory) return
    if (at===undefined) this.clear()
    return at
  }

  clear() {
    this.#memory.scenes.clear()
    this.#memory.secret.fill(0)
    this.#memory=fresh()
  }

  // The lease captures keyed tags only. Asking whether it is still
  // usable never refreshes a hit, a comparison or the scene's LRU rank.
  #lease(memory:Memory, key:string, target:string, source:string) {
    const scene=memory.scenes.get(key)
    if (!scene?.targets.has(target)) return
    const compute=()=>{
      const at=this.#time(memory)
      if (at===undefined || memory.scenes.get(key)!==scene) return
      return score(scene,target,source,at,this.decay.halfLifeMs)
    }
    const evidence=compute()
    if (evidence) return {...evidence,current:(view?:Snapshot)=>
      !!compute() && (!view || context(memory,view)===key)}
  }

  support(source:Effect, target:Effect, view:Snapshot) {
    const memory = this.#memory
    if (!memory.scenes.size || source.action!=='check' || target.action==='press' || target.action==='select' ||
        source.result || target.result) return
    const key = context(memory,view)
    if (!key) return
    const tag = targetKey(memory,{role:target.action==='check'?'check':'text',label:target.label})
    return this.#lease(memory,key,tag,actionKey(memory,source))
  }

  begin():UnlockRun {
    const memory = this.#memory
    const staged = new Map<string,Trial|null>()
    const background = new Map<string,Map<string,number>>()
    const policy = this.decay
    const now = ()=>this.#time(memory)
    let first:Snapshot|undefined
    let pending:Sample|undefined
    let proposed:string|undefined
    let revision = -1, closed = false, dispatched = false
    const live = ()=>!closed && memory===this.#memory
    function seal(requireComparison=true) {
      first=undefined
      const candidate = pending
      pending = undefined
      if (!live() || !candidate?.confirmations) return
      const {at,scene,source,enabled,confirmations} = candidate
      // Never use two edits in one task as independent comparisons.
      // An incomplete wait can revoke a priority but cannot establish
      // that a different action left the target disabled throughout.
      if (requireComparison && !enabled.size && confirmations<2) return
      staged.set(scene,staged.has(scene) ? null : {at,scene,source,enabled})
    }
    function commitBackground(allowNew=true) {
      for (const [key,targets] of background) {
        const scene = allowNew ? touch(memory,key) : memory.scenes.get(key)
        if (!scene) continue
        for (const [target,at] of targets) {
          if (allowNew || scene.targets.has(target)) retract(scene,target,at,policy,true)
        }
      }
    }
    return {
      passive(view) {
        if (!live() || dispatched) return
        if (!first) {
          if (view.controls.some(r=>!r.enabled && r.role!=='button')) first=view
          return
        }
        const changed = backgroundChanges(first,view)
        if (!changed.length) return
        const tag = context(memory,first)
        if (!tag) return
        const at=now()
        if (at===undefined) return
        const targets = background.get(tag) ?? new Map<string,number>()
        for (const row of changed) targets.set(targetKey(memory,row),at)
        background.set(tag,targets)
      },
      proposed(view) {
        proposed=live() && !view.panel && !view.regions?.length &&
          view.controls.some(r=>!r.enabled && r.role!=='button') ? stamp(memory,ordered(view)) : undefined
      },
      observe(before,after,action) {
        pending = undefined
        const start=proposed
        proposed=undefined
        if (!live() || !start || before.revision<revision || after.revision<=before.revision ||
            stamp(memory,ordered(before))!==start) return
        revision=after.revision
        // Timestamp the first verified frame. A delayed final approval
        // or a later confirmation must never make old evidence young.
        const observed=sample(memory,before,after,action)
        if (!observed) return
        const at=now()
        if (at!==undefined) pending={...observed,at}
      },
      confirm(view) {
        if (!live() || !pending) return
        if (view.revision<=revision || view.panel || view.regions?.length ||
            !confirms(memory,pending,view)) {
          pending=undefined
          return
        }
        revision=view.revision
      },
      invalidateChanged(view) {
        // A last execution check may disqualify an observation, but may
        // never turn a partial control into a completed comparison.
        if (pending && (view.revision<=revision || view.panel || view.regions?.length ||
            stamp(memory,ordered(view))!==pending.stamp)) pending=undefined
      },
      seal() {
        dispatched=true
        seal()
      },
      commitBackground(allowNew) {
        if (!live() || dispatched) return
        first=undefined
        closed=true
        commitBackground(allowNew)
        trim(memory)
      },
      commit(allowPositive=true) {
        if (!live()) return
        seal(allowPositive)
        closed=true
        commitBackground(allowPositive)
        for (const trial of staged.values()) if (trial) applyTrial(memory,trial,allowPositive,policy)
        trim(memory)
      },
    }
  }
}
