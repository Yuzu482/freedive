import {indicators, name, resolve, unchanged, type Binding} from './effects.js'
import type {Proofs} from './evidence.js'
import {chooseRoutes} from './dependencies.js'
import {DesktopTask, evidenceStrength, type GoalStep} from './plan.js'
import type {Effect, Snapshot} from './protocol.js'
import type {Route, Routes} from './routes.js'
import {block, type GoalRequest as Request, TaskBlock} from './task.js'
import type {Unlocks} from './unlocks.js'

// Expand each route in request order. A disclosure appears only once,
// and its children point back to it even across separate branches.
function expand(requests:readonly Request[], paths:Map<Request,Route>) {
  const layout:GoalStep[] = []
  const openings = new Map<string,number>()
  for (const request of requests) {
    let parent:number|undefined
    for (const effect of paths.get(request)?.steps ?? []) {
      const key = name(effect.label)
      if (!openings.has(key)) {
        openings.set(key,layout.length)
        layout.push({effect,parent})
      }
      parent = openings.get(key)
    }
    layout.push({effect:request.target,part:request.part,parent})
  }
  return layout
}

/** One run shares a single disclosure budget, one detour and one proof
 * history. Goal order breaks ties between currently executable effects. */
export class Goal {
  private readonly exclude = new Set<string>()
  private readonly known = new Map<string,string>()
  private readonly keys = new Map<string,string>()
  private paths = new Map<Request,Route>()
  private task?:DesktopTask
  private changed = false
  private presses = 0

  constructor(private readonly requests:readonly Request[], private readonly title:string, private readonly routes:Routes,
              private readonly proofs:Proofs, private readonly unlocks?:Unlocks) {}

  // Only a local explanation for a blocked request. This cannot add a
  // checkbox to the user's goals or supply an action reference.
  prerequisite(view:Snapshot, language:'en'|'zh'='en') {
    const target = this.task?.lockedGoal(view)
    if (!target || !this.unlocks || this.routes.signal.aborted) return
    const reserved = new Set(this.requests.map(r=>name(r.target.label)))
    const labels = new Set<string>(), duplicates = new Set<string>()
    for (const row of view.controls) {
      const key = name(row.label)
      if (labels.has(key)) duplicates.add(key)
      labels.add(key)
    }
    let hint:{detail:string,support:number,confidence:number}|undefined
    let current:(()=>boolean)|undefined
    for (const row of view.controls) {
      if (!row.enabled || row.role!=='check') continue
      const {label,checked} = row
      const evidence = this.unlocks.support({action:'check',label,checked:!checked},target,view)
      if (!evidence) continue
      const {support,confidence} = evidence
      const key = name(label)
      if (hint || duplicates.has(key) || reserved.has(key) || this.proofs.pinnedNames.has(key)) return
      const from = JSON.stringify(label), to = JSON.stringify(target.label)
      const detail = language==='zh'
        ? '之前有 '+support+' 次'+(checked ? '取消勾选' : '勾选')+from+' 后，'+to+
          ' 变为可用。起始状态相同的对照中，它仍被禁用。未添加操作。'
        : 'In '+support+' prior tasks, '+to+' became available after '+
          (checked ? 'unchecking ' : 'checking ')+from+'. It stayed disabled in comparable tasks without this edit. No action was added.'
      current=evidence.current
      hint = {detail:detail+' '+evidenceStrength(confidence,language),support,confidence}
    }
    if (hint && current?.() && !this.routes.signal.aborted) return Object.freeze(hint)
  }

  key(effect:Effect) {
    // An index can change after a detour. Never confuse a newly exposed
    // action with a completed effect at the same position.
    const label = name(effect.label)
    if (!this.keys.has(label)) this.keys.set(label,'effect-'+this.keys.size)
    return this.keys.get(label)!
  }

  // Observe provenance even on partial frames. An existing identity cannot
  // be recycled under another name to satisfy a new navigation proposal.
  track(view:Snapshot) {
    for (const row of view.controls) {
      const value = row.role+'/'+row.label
      if (!this.known.has(row.ref)) this.known.set(row.ref,value)
      else if (this.known.get(row.ref)!==value) this.known.set(row.ref,'')
    }
  }

  private select(view:Snapshot) {
    if (view.panel) block('panel')
    const visible = new Set(view.controls.map(row=>name(row.label)))
    const hidden:Request[] = [], reserved:Effect[] = []
    for (const request of this.requests) {
      if (visible.has(name(request.target.label))) reserved.push(request.target)
      else hidden.push(request)
    }
    const paths = chooseRoutes(this.routes,view,hidden.map(r=>r.target),{
      exclude:this.exclude,budget:3-this.presses,reserved,pinned:this.proofs.pinnedNames,
    })
    return new Map(hidden.map((request,i)=>[request,paths[i]]))
  }

  plan(view:Snapshot) {
    const paths = this.select(view)
    const task = new DesktopTask(expand(this.requests,paths),this.title,view,this.known,this.unlocks)
    const guards = [...paths.values()].flatMap(path=>path.guards)
    this.track(view)
    for (const effect of [...guards,...task.goals]) {
      for (const item of [effect,...indicators(effect)]) {
        const row = view.controls.find(c=>c.label===item.label)
        if (row && this.known.get(row.ref)!==row.role+'/'+row.label) block('changed')
      }
    }
    for (const effect of guards) {
      const state=resolve(view,effect)
      if (!state.satisfied) block('changed')
      this.proofs.pin(effect,state.satisfied,undefined,false,true)
    }
    this.paths=paths
    this.task=task
    return task
  }

  verified(effect:Effect) {
    if (effect.action!=='press') return
    this.presses++
    this.exclude.add(name(effect.label))
  }

  // A changed grant, lost proof or disabled control never justifies a retry.
  redirect(view:Snapshot, current:Binding) {
    const {effect} = current
    if (view.panel) return
    if (effect.action!=='press') {
      // The user may have finished this exact edit during review. Keep
      // the same bindings and pin the state before retiring the approval.
      if (this.requests.length>1 && !this.changed && this.task &&
          resolve(view,effect).satisfied===current.evidence) {
        this.task.ready(view)
        this.changed=true
        return this.task
      }
      return
    }
    if (!effect.expect) return
    const rows = (label:string)=>view.controls.filter(c=>name(c.label)===name(label))
    const buttons = rows(effect.label), checks = rows(effect.expect.label)
    const branch = [...this.paths].filter(([,path])=>path.steps.some(step=>step.label===effect.label))
    const exposed = branch.filter(([request])=>rows(request.target.label).length)
    // A partially exposed branch is not a replacement for its old evidence.
    if (exposed.length && exposed.length!==branch.length) block('unstable')
    if (buttons.length || checks.length) {
      if (buttons.length!==1 || checks.length!==1 || !unchanged(view,current)) block('changed')
      if (!exposed.length) {
        // Reconsider the whole dependency set. New ambiguity on a sibling
        // can invalidate a shared press even when this button is unchanged.
        for (const [request,selected] of this.select(view)) {
          const prior = this.paths.get(request)
          if (!prior || JSON.stringify([...prior.guards,...prior.steps])!==
              JSON.stringify([...selected.guards,...selected.steps])) block('changed')
        }
        return
      }
    }
    if (this.changed) block('changed')
    if (exposed.some(([request])=>rows(request.target.label).length>1)) block('ambiguous')
    this.exclude.add(name(effect.label))
    return this.alternate(view,buttons.length ? undefined : effect)
  }

  // After dispatch this is reachable only on full, stable, independent
  // proof of the press followed by a completely absent dependent group.
  alternate(view:Snapshot, retired?:Effect) {
    if (this.changed || view.panel) return
    this.changed=true
    this.task?.retain(view,retired)
    let task:DesktopTask
    try { task = this.plan(view) }
    catch (error) {
      // Keep the original stale/missing diagnosis if there is no detour.
      if (error instanceof TaskBlock && error.issue==='no-route') return
      throw error
    }
    task.ready(view,true)
    return task
  }
}
