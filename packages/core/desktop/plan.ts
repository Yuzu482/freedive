import {menuButton, effects, indicators, matching, name, resolve, role, sameRegion} from './effects.js'
import {DesktopError, type Effect, type Region, type Snapshot} from './protocol.js'
import {bindDraft, block, clauses, deferred, find, parse, parseVisible, TaskBlock} from './task.js'
import type {Routes} from './routes.js'
import type {Unlocks} from './unlocks.js'

type Step = {effect:Effect, group:number, identity?:string}
type Group = {part:string, steps:Step[], after?:Step, visible:boolean}
type Bound = {step:Step, effect:Effect, identity:string}
type Evidence = NonNullable<ReturnType<Unlocks['support']>>
type Promotion = Evidence & {index:number, targets:number}
export type TaskProgress = Readonly<{
  group:number, label:string,
  condition:'checked'|'unchecked'|'draft-equals'|'press-evidence'|'selected',
  state:'waiting'|'ready'|'satisfied'|'verified'
}>
// The parent is an earlier disclosure in this plan, never a device handle.
export type GoalStep = {effect:Effect, part?:string, parent?:number}

// Display only. This score measures the weight of the observations.
export function evidenceStrength(confidence:number, language:'en'|'zh'='en') {
  const percent=Math.round(confidence*100)+'%'
  return language==='zh' ? '提案时的证据强度 '+percent+'（按时间衰减）。' :
    'Evidence strength '+percent+' at proposal time (weighted by age).'
}

function validate(steps: readonly Step[]) {
  if (steps.length > 9) block('limit')
  try { effects(steps.map(s => s.effect)) }
  catch (e) { block(e instanceof DesktopError && e.code === 'ambiguous' ? 'ambiguous' : 'unsupported') }
}

function locked(view:Snapshot, effect:Effect) {
  if (effect.action==='press' || effect.result) return false
  const row = find(view,role(effect),effect.label)
  return !!row && !row.enabled && (row.role==='check' || row.role==='text' && !row.value)
}

function identity(view: Snapshot, effect: Effect, inFlight = false): string {
  const target = effect.action==='press' && effect.menu ? menuButton(view,effect.menu) :
    find(view,role(effect),effect.label)
  if (!target) block('missing')
  if (target.role === 'text' && effect.action === 'fill' && (target.occupied || target.value && target.value !== effect.value))
    block('occupied')
  if (target.role==='text' && effect.action==='fill' && effect.mode==='insert' &&
      (target.multiline || !target.value && !target.canInsert)) block('unavailable')
  if (target.role === 'popup' && effect.action==='select' && effect.kind==='popup') {
    if (!target.options.length) block('unavailable')
    if (target.options.filter(value=>name(value)===name(effect.value)).length>1) block('ambiguous')
    if (!target.options.includes(effect.value)) block('missing')
  }
  if (effect.result && matching(view,effect.result).length > 1) block('ambiguous')
  const state = resolve(view,effect)
  // A filter can update the field a read before its result. The independent
  // evaluator owns this interval, but the same identities are still required.
  if (!state.identity || !inFlight && effect.result && !state.binding && !state.satisfied &&
      (effect.action !== 'press' && state.base || target.enabled && effect.result.test === 'filter')) block('evidence')
  return state.identity
}

// Refine collection roles and draft escaping once, only at first binding.
// Labels and the source characters in the instruction remain immutable.
function bind(group: Group, title: string, view: Snapshot, inFlight?:Step): Bound[] {
  const parsed = (group.visible ? parseVisible : parse)(group.part,title,view)
  if (parsed.length !== group.steps.length) block('changed')
  return group.steps.map((step,i) => {
    const {effect} = step
    const observed = parsed[i]
    const expected = group.after && effect.result?.role === 'list' && observed.result?.role === 'table'
      ? {...effect,result:{...effect.result,role:'table'}}
      : group.after && effect.action==='fill' && !effect.result
        ? {...effect,value:bindDraft(effect.value,find(view,'text',effect.label))} : effect
    if (JSON.stringify(expected) !== JSON.stringify(observed)) block('changed')
    const key = identity(view,observed,step===inFlight)
    if (step.identity && step.identity !== key) block('changed')
    return {step,effect:observed,identity:key}
  })
}

// A real reference is pinned on its first sighting, even if the other controls
// in this group are still loading. There are no synthetic action references.
class Arrival {
  private readonly seen = new Map<string,string>()
  private readonly prior:Set<string>
  private readonly met = new Set<string>()
  private previous?: {revision:number, flags:boolean[], regions:Region[]}

  constructor(prior?:ReadonlyMap<string,string>) { this.prior=new Set(prior?.keys()) }

  // A renamed, previously visible row cannot become a newly discovered
  // target. This includes controls seen while approval was outstanding.
  remember(view:Snapshot) {
    for (const row of [...view.controls,...(view.regions ?? [])])
      if (!this.seen.has(name(row.label))) this.prior.add(row.ref)
  }

  observe(groups: Group[], title: string, view: Snapshot, commit: boolean, firstGroup?:number,
          waitForEnabled=false) {
    let complete = true
    const flags: boolean[] = []
    const samples: Region[] = []
    const sample = (label:string, expected:string, region=false, desired?:boolean|string, draft=false) => {
      const key = name(label)
      const controls = view.controls.filter(c=>name(c.label)===key)
      const regions = view.regions?.filter(r=>name(r.label)===key) ?? []
      if (controls.length + regions.length > 1) block('ambiguous')
      if (region && !view.regions) block('evidence')
      const row = region ? regions[0] : controls[0]
      if (!row) {
        if (controls.length || regions.length || this.seen.has(key)) block('unstable')
        complete = false
        return
      }
      if (row.label !== label || row.role !== expected && !(region && expected==='list' && row.role==='table'))
        block('unstable')
      const pin = JSON.stringify([row.role,row.ref,
        row.role==='popup' ? row.options : 'multiline' in row && row.multiline])
      if (this.prior.has(row.ref) || this.seen.has(key) && this.seen.get(key)!==pin) block('unstable')
      this.seen.set(key,pin)
      if ('items' in row) {
        if (!row.complete) block('evidence')
        samples.push(row)
      } else {
        flags.push(row.enabled)
        if (row.role==='button') return
        const value = row.role==='check' ? row.checked : 'selected' in row ? row.selected : row.value
        if (draft && row.role==='text' && typeof desired==='string') desired = bindDraft(desired,row)
        if (row.role==='text' && (row.occupied || value && value!==desired)) block('occupied')
        if (value===desired) this.met.add(key)
        else if (this.met.has(key)) block('unstable')
        flags.push(value===desired)
      }
    }
    for (const {steps} of groups) for (const {effect} of steps) {
      sample(effect.label,role(effect),false,effect.action==='check' ? effect.checked :
        effect.action==='fill' ? effect.value : effect.action==='select' ? effect.value ?? true : undefined,
        effect.action==='fill' && !effect.result)
      for (const indicator of indicators(effect)) sample(indicator.label,'check',false,indicator.checked)
      if (effect.result) sample(effect.result.label,effect.result.role,true)
    }
    this.remember(view)
    if (!complete) return false
    const old = this.previous
    const stable = old && old.revision < view.revision &&
      flags.every((flag,i)=>flag===old.flags[i]) && samples.every((r,i)=>sameRegion(r,old.regions[i]))
    this.previous = {revision:view.revision, flags, regions:samples}
    if (!commit || !stable) return false
    // An initially empty table can be populated after its frame appears.
    // Test the filter precondition only on the stable collection.
    const bindings = groups.flatMap(group=>bind(group,title,view))
    if (waitForEnabled) {
      const states = bindings.map(({effect})=>resolve(view,effect))
      if (states.some(s=>!s.satisfied) && !states.some(s=>s.binding)) return false
    }
    // A newly rendered field may not yet be enabled. Later groups can
    // legitimately stay disabled until the intervening action happens.
    for (const {step,effect} of bindings) {
      if (step.group!==firstGroup) continue
      const state = resolve(view,effect)
      if (!state.binding && !state.satisfied) return false
    }
    // Publish all dependencies of one opener together. Nothing has been
    // offered to a model or to the approval UI while this set was partial.
    for (const {step,effect,identity} of bindings) {
      step.effect = effect
      step.identity = identity
    }
    for (const group of groups) group.after = undefined
    return true
  }

  get seenAny() { return this.seen.size>0 }
}

// Inferred navigation goes through exactly the same parser and independent
// verification as explicit presses. Each clause is passed separately.
function entrance(effect:Effect) {
  if (effect.action!=='press' || !effect.expect) block('unsupported')
  return 'Click 「'+effect.label+'」 and verify 「'+effect.expect.label+'」 is '+
    (effect.expect.checked ? 'checked' : 'unchecked')
}

/** One plan in a single granted window. A verified press can reveal its own
 * subsequent section, never a new goal. */
export class DesktopTask {
  private readonly steps: Step[] = []
  private readonly groups: Group[] = []
  private readonly reached = new Set<Step>()
  private readonly performed = new Set<Step>()
  private readonly revealedBy = new Map<Step,Step>()
  private readonly pending = new Map<Step,Arrival>()
  private readonly lateNames = new Set<string>()
  private readonly goalMode:boolean
  private readonly multiple:boolean
  private opened?: Step
  private problem?: TaskBlock
  private promotion?: Promotion

  constructor(goal:string|readonly GoalStep[], private readonly title:string, view:Snapshot,
              prior?:ReadonlyMap<string,string>, private readonly unlocks?:Pick<Unlocks,'support'>) {
    if (view.panel) block('panel')
    const layout = typeof goal==='string' ? undefined : goal
    this.goalMode = !!layout
    this.multiple = !!layout && layout.filter(row=>row.part!==undefined).length>1
    let opener: Step | undefined
    const parts = typeof goal==='string' ? clauses(goal,title) : goal.map(row=>row.part ?? entrance(row.effect))
    for (const [group,part] of parts.entries()) {
      // An explicit script uses the last press. In a goal graph two hidden
      // siblings can share an earlier parent even after a deeper branch.
      if (layout) {
        const {parent} = layout[group]
        opener = parent===undefined ? undefined : this.steps[parent]
        if (parent!==undefined && opener?.effect.action!=='press') block('no-route')
      }
      let rows: Effect[]
      let after: Step | undefined
      try { rows = (layout ? parse : parseVisible)(part,title,view) }
      catch (error) {
        if (!(error instanceof TaskBlock) || error.issue!=='missing' || !opener) throw error
        const late = deferred(part,title,view)
        if (!late?.length) throw error
        if (opener.identity && resolve(view,opener.effect).satisfied) block('missing')
        after = opener
        for (const effect of late) {
          for (const row of [effect,...indicators(effect),...(effect.result ? [effect.result] : [])]) {
            const key = name(row.label)
            if (this.lateNames.has(key)) block('ambiguous')
            this.lateNames.add(key)
          }
        }
        if (!this.pending.has(after)) {
          const arrival = new Arrival(prior)
          arrival.remember(view)
          this.pending.set(after,arrival)
        }
        rows = late
      }
      if (layout && (rows.length!==1 || opener!==after ||
          JSON.stringify(rows[0])!==JSON.stringify(layout[group].effect))) block('changed')
      const steps = rows.map(effect=>({effect,group,identity:after ? undefined : identity(view,effect)}))
      if (after) for (const step of steps) this.revealedBy.set(step,after)
      this.steps.push(...steps)
      this.groups.push({part,steps,after,visible:!layout && !after})
      if (steps[0].effect.action==='press') opener = steps[0]
    }
    validate(this.steps)
    if (layout) {
      for (const {effect} of this.steps)
        for (const row of [effect,...indicators(effect)]) this.lateNames.add(name(row.label))
      this.check(view)
    }
  }

  get goals() { return this.steps.map(s=>s.effect) }

  // A list of final states or a parallel clause does not demonstrate a
  // preference. Each explicit clause must constrain exactly one edit.
  get orderedChecks() {
    return !this.goalMode && this.groups.length===this.steps.length &&
      this.steps.length>=2 && this.steps.every(s=>s.effect.action==='check' && !!s.identity)
  }

  // Labels are for local display. Bindings, option IDs and the contents of
  // text fields stay private. Hidden dependencies have no public identity.
  progress(ready:ReadonlySet<number>):readonly TaskProgress[] {
    return Object.freeze(this.steps.flatMap((step,index)=>{
      if (!step.identity) return []
      const {effect,group} = step
      const condition = effect.action==='check' ? (effect.checked ? 'checked' : 'unchecked') :
        effect.action==='fill' ? 'draft-equals' : effect.action==='press' ? 'press-evidence' : 'selected'
      const state = this.performed.has(step) ? 'verified' : this.reached.has(step) ? 'satisfied' :
        ready.has(index) ? 'ready' : 'waiting'
      return [Object.freeze({group:group+1,label:effect.label,condition,state} as const)]
    }))
  }

  // The first unfinished group is the only source of write candidates.
  // If it has a single member left we may *describe* the next group,
  // provided every remaining target there is already bound and enabled.
  // Never step over an unresolved opener or predict a learned detour.
  preview(view:Snapshot, ready:ReadonlySet<number>):ReadonlySet<number>|undefined {
    if (this.goalMode || this.problem || view.panel || !ready.size) return
    if (ready.size>1) return ready
    const [current] = ready
    const indexes = new Set([current])
    let group: number | undefined
    for (let i=current+1;i<this.steps.length;i++) {
      const step = this.steps[i]
      if (this.reached.has(step)) continue
      group ??= step.group
      if (group!==step.group) break
      if (!step.identity || !resolve(view,step.effect).binding) return
      indexes.add(i)
    }
    return indexes.size>1 ? indexes : undefined
  }

  get summary() {
    // Omit unobserved targets and local arguments from both provider streams.
    const order = this.steps.filter(s=>s.identity && !(this.multiple && this.reached.has(s))).map(({effect,group}) => {
      const action = effect.action === 'press' && effect.menu ? 'Menu item' :
        effect.action === 'fill' ? (effect.mode==='insert' ? 'Insert local draft' : 'Fill with local draft') :
        effect.action === 'select' ? 'Select '+effect.kind : effect.action === 'press' ? 'Press' : effect.checked ? 'Check' : 'Uncheck'
      return [group + 1,action,effect.label]
    })
    return (this.multiple ? 'Complete the remaining goals. ' : 'Complete the requested effects by group. ') +
      'Choose among current options only. ' +
      'An empty list means all effects are satisfied. ' + JSON.stringify(order)
  }

  pendingCount(effect:Effect) {
    return this.groups.reduce((n,g)=>n+(g.after?.effect===effect ? g.steps.length : 0),0)
  }

  unlockHint(effect:Effect) {
    const hint = this.promotion
    if (hint && this.steps[hint.index].effect===effect) return hint
  }

  // Used only to explain an unavailable goal after the regular binding
  // checks. An inferred cause is never appended to this plan.
  lockedGoal(view:Snapshot) {
    if (!this.goalMode || this.problem || view.panel) return
    let target:Effect|undefined
    for (const step of this.steps) {
      if (!step.identity) return
      const state = resolve(view,step.effect)
      if (state.identity!==step.identity) return
      if (state.satisfied) continue
      if (target || this.reached.has(step) || !locked(view,step.effect)) return
      target = step.effect
    }
    return target
  }

  // A last, otherwise blocked goal may still be rendering. Validate the
  // current frame before waiting so a withdrawn proof cannot be skipped.
  canRecheckLast(view:Snapshot) {
    if (!this.multiple || !this.lockedGoal(view)) return false
    this.check(view)
    return true
  }

  // History may move a requested checkbox ahead of another edit, never
  // across an eligible disclosure. Do not guess between competing causes.
  private prefer(eligible:number[], disabled:Effect[], view:Snapshot) {
    const memory = this.unlocks
    if (!memory || !disabled.length) return
    const gate = eligible.find(i=>this.steps[i].effect.action==='press') ?? this.steps.length
    const checks = eligible.filter(i=>this.steps[i].effect.action==='check')
    if (!checks.some(i=>i>eligible[0] && i<gate)) return
    const scores = new Map<number,Evidence[]>()
    for (const target of disabled) {
      const sources = checks.flatMap(index=>{
        const evidence=memory.support(this.steps[index].effect,target,view)
        return evidence ? [{index,evidence}] : []
      })
      if (sources.length!==1 || sources[0].index>=gate) continue
      const {index,evidence} = sources[0]
      scores.set(index,[...(scores.get(index) ?? []),evidence])
    }
    const [best,second] = [...scores].sort((a,b)=>b[1].length-a[1].length)
    if (!best || best[0]===eligible[0] || best[1].length===second?.[1].length) return
    const [index,samples] = best
    // No stronger score can break a tie. Every reason offered for this
    // change of order must still be valid when the edit is released.
    return {index,targets:samples.length,support:Math.min(...samples.map(s=>s.support)),
      confidence:Math.min(...samples.map(s=>s.confidence)),current:(check?:Snapshot)=>samples.every(s=>s.current(check))}
  }

  // A different path must retain every previously bound target and proof.
  // The one vanished entrance is the only binding that may be abandoned.
  retain(view:Snapshot, retired?:Effect) {
    if (this.problem) throw this.problem
    for (const group of this.groups) {
      if (!group.after && group.steps[0].effect!==retired) bind(group,this.title,view)
    }
    this.checkReached(view)
  }

  private checkReached(view:Snapshot) {
    for (const step of this.reached)
      if (resolve(view,step.effect).satisfied!==step.identity) block('changed')
  }

  private check(view:Snapshot, opener?:Step, inFlight?:Step) {
    if (this.problem) throw this.problem
    if (view.panel) block('panel')
    if (this.lateNames.size) {
      // Keep enforcing cross-role uniqueness after publication, including
      // the final approval. A competing label can appear at any time.
      const seen = new Set<string>()
      for (const row of [...view.controls,...(view.regions ?? [])]) {
        const key = name(row.label)
        if (!this.lateNames.has(key)) continue
        if (seen.has(key)) block('ambiguous')
        seen.add(key)
      }
      for (const [step,arrival] of this.pending) if (step!==opener) arrival.remember(view)
    }
    for (const group of this.groups) {
      if (!group.after) bind(group,this.title,view,inFlight)
      else if (group.after!==opener) {
        // Reinterpretation or early appearance during an earlier approval
        // invalidates it, even when the new control has the expected label.
        if (!deferred(group.part,this.title,view)) block('changed')
        if (group.after.identity && resolve(view,group.after.effect).satisfied) block('changed')
      }
    }
    this.checkReached(view)
    // A side effect can complete another requested state. Hold it from
    // first sight, even if it regresses before the next selector runs.
    if (this.multiple) for (const step of this.steps)
      if (step.identity && step!==inFlight && step.effect.action!=='press' &&
          resolve(view,step.effect).satisfied===step.identity) this.reached.add(step)
  }

  // Capture evidence in the existing readback. An invalid dependent target
  // must stop the next action without falsifying the opener's own receipt.
  capture(effect:Effect, view:Snapshot) {
    if (this.problem) return
    try {
      // Direct scripts can also teach prerequisites. A transient loss of a
      // verified earlier effect must invalidate the task even without a gate.
      const opener = this.steps.find(s=>s.effect===effect)
      if (!this.lateNames.size) {
        // An alias collision can be present for a single result frame.
        // Remember it even if the next observation would be unique again.
        // Independent readback still decides the current action's verdict.
        for (const group of this.groups)
          if (group.visible && group.steps.every(s=>!s.effect.result &&
              (s.effect.action==='check' || s.effect.action==='fill')))
            bind(group,this.title,view,opener)
        return this.checkReached(view)
      }
      this.check(view,opener,opener)
      if (opener) this.pending.get(opener)?.observe(
        this.groups.filter(g=>g.after===opener),this.title,view,false)
    } catch (error) {
      if (!(error instanceof TaskBlock)) throw error
      this.problem = error
    }
  }

  // Called only on a fresh observation after the kernel has recorded verified.
  // Revalidation and final confirmation cannot activate a deferred target.
  get waiting() { return !!this.opened }

  settle(view:Snapshot, last:boolean) {
    if (this.problem) throw this.problem
    const opener = this.opened
    if (!opener) return true
    const arrival = this.pending.get(opener)!
    this.check(view,opener)
    const groups = this.groups.filter(g=>g.after===opener)
    const first = this.steps.find(s=>!s.identity || !resolve(view,s.effect).satisfied)
    const waitForEnabled = this.multiple && !this.steps.some(s=>s.identity && resolve(view,s.effect).binding)
    if (!arrival.observe(groups,this.title,view,true,this.multiple ? undefined : first?.group,waitForEnabled)) {
      if (last) block(arrival.seenAny ? 'unstable' : 'not-appeared')
      return false
    }
    this.pending.delete(opener)
    this.opened = undefined
    validate(this.steps)
    return true
  }

  ready(view:Snapshot, initial=false, preferred?:number) {
    this.promotion = undefined
    if (!initial) this.check(view)
    const ready = new Set<number>()
    const disabled:Effect[] = []
    let first: number | undefined
    for (const [i,step] of this.steps.entries()) {
      if (!step.identity) continue
      const state = resolve(view,step.effect)
      if (state.satisfied === step.identity) { this.reached.add(step); continue }
      if (this.reached.has(step)) block('changed')
      // Goals describe states, not a script. Recompute eligibility after
      // each read. A disabled goal may depend on a later, enabled one.
      if (this.multiple) {
        if (state.binding) ready.add(i)
        else if (this.unlocks && state.identity===step.identity && locked(view,step.effect))
          disabled.push(step.effect)
        continue
      }
      first ??= step.group
      if (step.group === first) {
        if (!state.binding) block('unavailable')
        ready.add(i)
      }
    }
    if (!this.multiple) return ready
    if (!ready.size && this.reached.size!==this.steps.length) block('unavailable')
    if (ready.size<2) return ready
    const eligible = [...ready]
    this.promotion = this.prefer(eligible,disabled,view)
    // Rank only independent, fully bound goal sets. A dependency, disclosure,
    // partial state or user-provided sequence always wins over habitual order.
    if (!this.promotion && preferred!==undefined && ready.has(preferred) &&
        ready.size===this.steps.length && this.steps.every(s=>s.effect.action==='check'))
      return new Set([preferred])
    return new Set([this.promotion?.index ?? eligible[0]])
  }

  verified(effect:Effect) {
    const step = this.steps.find(s=>s.effect===effect)
    if (!step) return
    this.reached.add(step)
    this.performed.add(step)
    if (this.pending.has(step)) this.opened = step
  }

  // Only explicit demonstrations ending in an audited success can teach.
  // Do not infer a dependency from co-occurrence or skip intervening edits.
  teach(routes:Routes) {
    for (const target of this.performed) {
      if (target.effect.action==='press' || target.effect.action==='select') continue
      const path:Effect[] = []
      let next = target
      for (let parent = this.revealedBy.get(next); parent; parent = this.revealedBy.get(next)) {
        if (!this.performed.has(parent) || parent.group+1!==next.group) { path.length=0; break }
        path.unshift(parent.effect)
        next = parent
      }
      if (path.length) routes.remember(path,target.effect)
    }
  }
}
