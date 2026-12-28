import {decayConfig, decayPolicy, type DecayOptions} from './decay.js'
import {name} from './effects.js'
import {requireDesktop, type ButtonIndicator, type Control, type Effect, type Region, type Snapshot} from './protocol.js'
import {block, parse, reusableLabel as safe, TaskBlock} from './task.js'
import {Unlocks} from './unlocks.js'

/** An explicit local sharing scope for hosts recreated under one grant.
 * Demonstrated routes and observed prerequisites share the same lifetime. */
export type RouteMemory = Readonly<{clear():void}>
type Store = {sessions:WeakMap<object,{grant:object,table:Routes}>, life:AbortController, decay:DecayOptions}
const stores = new WeakMap<RouteMemory,Store>()
/** Decay applies only to observed prerequisites. Each grant owns its clock. */
export function createRouteMemory(options:DecayOptions={}):RouteMemory {
  const decay = decayConfig(options)
  const handle:RouteMemory = Object.freeze({clear(){
    const previous = stores.get(handle)
    stores.set(handle,{sessions:new WeakMap(),life:new AbortController(),decay})
    previous?.life.abort()
  }})
  handle.clear()
  return handle
}

export function routesFor(handle:RouteMemory, session:object, grant:object) {
  const store = stores.get(handle)
  requireDesktop(store,'invalid')
  const previous = store.sessions.get(session)
  if (previous?.grant===grant) return previous.table
  const table = new Routes(store.life.signal,store.decay)
  store.sessions.set(session,{grant,table})
  return table
}

type Entry = {label:string, expect:ButtonIndicator}
type Path = {action:'check'|'fill', label:string, entries:Entry[]}
type Visible = ReadonlyMap<string,Control|Region|null>
export type Route = {steps:Effect[], guards:Effect[]}

// An explicit user press can be valid without being a navigation shortcut.
// In particular, never infer a reload from controls it happened to reveal.
function navigation(label:string) {
  return safe(label) &&
    !/清除|清理|重新加载|重载|刷新|取消|撤[消销回]|还原|恢复|重做|重启|关闭|丢弃|停止|禁用|停用|断开|导入|导出|应用更改|折叠|收起|隐藏|格式化/u.test(label) &&
    !/\b(?:reload|refresh|clear|cancel|discard|undo|redo|revert|restore|restart|close|exit|stop|disable|disconnect|import|export|apply|collapse|hide|format|log out|sign out)\b/iu.test(name(label))
}

// Only an already verified chain can be remembered. Copy the few public
// labels and indicator bits so no instruction, draft, reference, or observed
// state survives in the cache. Direction and text come from the new task.
function describe(route:readonly Effect[], target:Effect):Path | undefined {
  if (target.action==='press' || target.action==='select' || target.result || !safe(target.label) || !route.length || route.length>3) return
  const names = new Set([name(target.label)])
  const entries:Entry[] = []
  for (const step of route) {
    if (step.action!=='press' || step.menu || !step.expect || !navigation(step.label) || !safe(step.expect.label)) return
    for (const key of [name(step.label),name(step.expect.label)]) {
      if (names.has(key)) return
      names.add(key)
    }
    entries.push({label:step.label,expect:{label:step.expect.label,checked:step.expect.checked}})
  }
  return {action:target.action,label:target.label,entries}
}

// Keep only a suffix whose prefix is visibly satisfied. The next button and
// its own evidence must exist and all later pairs must still be absent.
function suffix(path:Path, visible:Visible, exclude:ReadonlySet<string>) {
  function unique(label:string) {
    const row = visible.get(name(label))
    if (row===null) block('ambiguous')
    return row
  }
  let start = -1
  for (const [i,{label,expect}] of path.entries.entries()) {
    const button = unique(label), marker = unique(expect.label)
    if (start>=0) {
      if (button || marker || exclude.has(name(label))) return
      continue
    }
    if (button?.role!=='button' || button.label!==label ||
        marker?.role!=='check' || marker.label!==expect.label) return
    if (marker.checked===expect.checked) continue
    if (!button.enabled || exclude.has(name(label))) return
    start = i
  }
  if (start>=0) return {pending:path.entries.slice(start),prefix:path.entries.slice(0,start)}
}

function options(paths:Path[], visible:Visible, exclude:ReadonlySet<string>) {
  const choices = new Map<string,Route>()
  const press = ({label,expect}:Entry):Effect=>({action:'press',label,requirePress:false,expect:{...expect}})
  for (const path of paths) {
    const route = suffix(path,visible,exclude)
    if (route) choices.set(JSON.stringify(route),{
      steps:route.pending.map(press),guards:route.prefix.map(press),
    })
  }
  return [...choices.values()].sort((a,b)=>a.steps.length-b.steps.length)
}

/** Private to one granted window. Output is a suggestion for the host's
 * regular fresh binding, approval and evidence checks, never a capability. */
export class Routes {
  private readonly history = new Map<string,Path>()
  readonly unlocks:Unlocks
  constructor(readonly signal:AbortSignal, decay:DecayOptions) {
    this.unlocks = new Unlocks(decayPolicy(decay))
  }

  remember(route:readonly Effect[], target:Effect) {
    if (this.signal.aborted) return
    const path = describe(route,target)
    if (!path) return
    const key = JSON.stringify(path)
    this.history.delete(key)
    this.history.set(key,path)
    if (this.history.size>32) this.history.delete(this.history.keys().next().value!)
  }

  // A longer, demonstrated route may share its prefix with another goal.
  // Keep all viable alternatives in the same evidence tier until scheduling.
  candidates(view:Snapshot, target:Effect, exclude:ReadonlySet<string>):Route[] {
    if (this.signal.aborted) block('changed')
    if (view.panel || target.action==='press' || target.action==='select' || target.result || !safe(target.label)) return []
    const visible = new Map<string,Control|Region|null>()
    for (const row of [...view.controls,...(view.regions ?? [])]) {
      const key = name(row.label)
      visible.set(key,visible.has(key) ? null : row)
    }
    if (visible.has(name(target.label))) return []
    const learned = [...this.history.values()].filter(p=>p.action===target.action && p.label===target.label)
    const demonstrated = options(learned,visible,exclude)
    if (demonstrated.length) return demonstrated

    // Never replace an unavailable learned proof with a guessed indicator
    // for the same button, including any button from a longer chain.
    const known = new Set(learned.flatMap(path=>path.entries.map(step=>name(step.label))))
    // Cold start admits exact disclosure names only. Reuse the command
    // parser's conventional, independent, uniquely named check indicator.
    const exact:string[] = [], generic:string[] = []
    for (const {role,label} of view.controls) {
      if (role!=='button' || exclude.has(name(label)) || known.has(name(label))) continue
      const subject = /^(?:show |expand |显示 ?|展开 ?)(.+)$/iu.exec(label)?.[1]
      if (subject===target.label) exact.push(label)
      else if (label==='Advanced' || label==='高级') generic.push(label)
    }
    for (const labels of [exact,generic]) {
      if (!labels.length) continue
      const candidates:Path[] = []
      for (const label of labels) {
        if (!navigation(label)) continue
        try {
          const path = describe(parse('Click "' + label + '"','',view),target)
          if (path) candidates.push(path)
        } catch (error) {
          if (!(error instanceof TaskBlock) || error.issue==='ambiguous') throw error
        }
      }
      // An unavailable exact disclosure cannot justify a generic press.
      return options(candidates,visible,exclude)
    }
    return []
  }

  clear() {
    this.history.clear()
    this.unlocks.clear()
  }
}
