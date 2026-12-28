import {conditional, privateGoal, risky} from '#desktop-language'
import {draft, type MenuTarget, plain, requireDesktop, type ButtonIndicator, type Control, type Effect, type Region, type ResultGoal,
  type Snapshot, type Target} from './protocol.js'

export const name = (text: string) => text.normalize('NFKC').trim().replace(/\s+/gu, ' ').toLowerCase()
export const role = (effect: Effect) => effect.action === 'select' ? effect.kind :
  effect.action === 'fill' ? 'text' : effect.action === 'press' ? 'button' : 'check'

export function indicators(effect: Effect): readonly ButtonIndicator[] {
  return effect.action !== 'press' ? [] : effect.expectAll ?? (effect.expect ? [effect.expect] : [])
}

function goalOf(row: Effect): ResultGoal | undefined {
  if (row.result === undefined) return
  requireDesktop(row.result && typeof row.result === 'object','invalid')
  const {role,label,test,value} = row.result
  requireDesktop((role === 'text' || role === 'table' || role === 'list') &&
    plain(label,256) && (label === '' || name(label)) && plain(value,512),'invalid')
  if (test === 'appears') {
    requireDesktop(row.action === 'press' && name(label) && value === '', 'invalid')
    return {role,label,test,value}
  }
  requireDesktop(name(value) &&
    (test === 'equals' || test === 'contains' ||
      (test === 'selected' && role !== 'text') ||
      (test === 'filter' && role !== 'text' && row.action === 'fill' && row.value === value)), 'invalid')
  return {role,label,test,value}
}

// Keep the device projection exact. A namesake in the ordinary button tree
// must never be usable in place of a menu item, or the other way around.
export function menuTarget(input: MenuTarget): MenuTarget {
  requireDesktop(input && (input.scope==='window' || input.scope==='bar') &&
    Array.isArray(input.path) && input.path.length>=2 && input.path.length<=5,'invalid')
  const path = Array.from(input.path,(label:string)=>{
    requireDesktop(plain(label,96) && name(label) && label.trim()===label &&
      !/[>›→]/u.test(name(label)) && !conditional.test(label) && !privateGoal(name(label)) &&
      !risky.test(name(label)), 'invalid')
    return label
  })
  return Object.freeze({scope:input.scope,path:Object.freeze(path)})
}

export function menuButton(view:Snapshot, requested:MenuTarget) {
  const item = view.menu
  if (item && item.scope===requested.scope && requested.path.length===item.path.length &&
      requested.path.every((v,i)=>item.path[i]===v)) return {...item,role:'button' as const}
}

/** Bind values before any model, grant or approval callback can run. */
export function effects(input: readonly Effect[]) {
  requireDesktop(Array.isArray(input) && input.length > 0 && input.length <= 9, 'invalid')
  let projected = false
  const targets = new Set<string>(), outcomes = new Set<string>()
  function claim(key: string) {
    requireDesktop(!outcomes.has(key),'ambiguous')
    outcomes.add(key)
  }
  function indicator(value: ButtonIndicator | undefined): ButtonIndicator {
    const {label,checked} = value ?? {}
    requireDesktop(plain(label,256) && name(label) && typeof checked === 'boolean','invalid')
    claim('check/' + name(label))
    return {label,checked}
  }
  return Array.from(input, (row: Effect): Effect => {
    requireDesktop(row && plain(row.label, 256) && name(row.label), 'invalid')
    const {label, action} = row
    requireDesktop((action==='press' || !('menu' in row)) && (action==='fill' || !('mode' in row)),'invalid')
    const target = role(row) + '/' + name(label)
    requireDesktop(!targets.has(target), 'ambiguous')
    targets.add(target)
    const result = goalOf(row)
    if (result) claim('region/' + result.role + '/' + name(result.label))
    if (action !== 'press') {
      requireDesktop(!('expect' in row || 'expectAll' in row || 'requirePress' in row),'invalid')
      claim(target)
    }
    if (action === 'select') {
      const {kind,value} = row
      requireDesktop(!result && !('checked' in row),'invalid')
      if (kind === 'popup') {
        requireDesktop(plain(value,256) && name(value),'invalid')
        return {label,action,kind,value}
      }
      requireDesktop((kind === 'radio' || kind === 'tab') && value === undefined,'invalid')
      return {label,action,kind}
    }
    if (action === 'fill') {
      requireDesktop(draft(row.value) && row.value.trim(), 'invalid')
      if (row.mode!==undefined) {
        requireDesktop(row.mode==='insert' && result?.test==='filter' && !row.value.includes('\n'),'invalid')
        return {label,action,value:row.value,result,mode:'insert'}
      }
      return {label, action, value:row.value,result}
    }
    if (action === 'check') {
      requireDesktop(typeof row.checked === 'boolean', 'invalid')
      return {label, action, checked:row.checked,result}
    }
    requireDesktop(action === 'press','invalid')
    const {requirePress,expect,expectAll} = row
    const menu = row.menu===undefined ? undefined : menuTarget(row.menu)
    if (menu) {
      requireDesktop(!projected && menu.path.at(-1)===label,'invalid')
      projected = true
    }
    requireDesktop(requirePress === undefined || typeof requirePress === 'boolean','invalid')
    if (result) {
      requireDesktop(expect === undefined && expectAll === undefined,'invalid')
      return {label,action,result,requirePress,menu}
    }
    if (expectAll !== undefined) {
      requireDesktop(expect === undefined && Array.isArray(expectAll) &&
        (expectAll.length === 2 || expectAll.length === 3),'invalid')
      const first = indicator(expectAll[0]), second = indicator(expectAll[1])
      return {label,action,requirePress,menu,expectAll:expectAll.length === 2 ? [first,second] :
        [first,second,indicator(expectAll[2])]}
    }
    return {label,action,requirePress,menu,expect:indicator(expect)}
  })
}

function unique(view: Snapshot, role: Control['role'], label: string) {
  const matches = view.controls.filter(row => row.role === role && name(row.label) === name(label))
  if (matches.length === 1 && matches[0].label === label) return matches[0]
}

export function matching(view: Snapshot, goal: ResultGoal) {
  return view.regions?.filter(r => r.role === goal.role && (!goal.label || name(r.label) === name(goal.label))) ?? []
}

export function filtered(region: Region, query: string) {
  const term = name(query)
  return region.items.filter(item => name(item).includes(term))
}

export function resultMet(region: Region, goal: ResultGoal) {
  const rows = region.items
  switch (goal.test) {
    case 'appears': return region.complete && region.label === goal.label
    case 'filter': return rows.length > 0 && filtered(region,goal.value).length === rows.length
    case 'equals': return rows.length === 1 && rows[0] === goal.value
    case 'contains': return rows.some(row => row.includes(goal.value))
    case 'selected': return region.selectionKnown && region.selected.length === 1 &&
      rows[region.selected[0]] === goal.value && rows.filter(row => row === goal.value).length === 1
  }
}

export function sameRegion(a?: Region, b?: Region) {
  return a === b || !!a && !!b && a.ref === b.ref && a.label === b.label && a.role === b.role &&
    a.complete === b.complete && a.selectionKnown === b.selectionKnown &&
    a.selected.length === b.selected.length && a.selected.every((v,i) => v === b.selected[i]) &&
    a.items.length === b.items.length && a.items.every((v,i) => v === b.items[i])
}

export type Binding = {ref: string, evidence: string, effect: Effect, region?: Region, priorValue?:string, absence?:readonly Region[], matches?: readonly boolean[]}
type State = {binding?: Binding, satisfied?: string, identity?: string, region?: Region, base?: boolean,
  result?: boolean, matches?: readonly boolean[]}
export function resolve(view: Snapshot, effect: Effect): State {
  if (view.panel) return {}
  const target = effect.action==='press' && effect.menu ? menuButton(view,effect.menu) :
    unique(view, role(effect), effect.label)
  if (!target) return {}
  if (effect.action === 'fill' && target.role === 'text' &&
      (target.occupied || effect.mode==='insert' && (target.multiline || !target.value && !target.canInsert) ||
       (!target.multiline && effect.value.includes('\n')))) return {}
  if (effect.action === 'select' && target.role === 'popup' &&
      (effect.kind !== 'popup' || !target.options.includes(effect.value) ||
       target.options.filter(item=>name(item)===name(effect.value)).length !== 1)) return {}
  // Bind by proof order, never by the application's traversal order. Replacing
  // an indicator with one of the same name and value changes the identity.
  const refs: string[] = [target.ref]
  const bits: boolean[] = []
  for (const marker of indicators(effect)) {
    const proof = unique(view,'check',marker.label)
    if (proof?.role !== 'check') return {}
    refs.push(proof.ref)
    bits.push(proof.checked === marker.checked)
  }
  let region: Region | undefined
  const goal = effect.result
  const appears = goal?.test === 'appears'
  if (appears) {
    // An omitted or partial projection cannot prove absence. A namesake of
    // another role cannot serve as a new result, even after the press.
    if (!view.regions || view.regions.some(r=>!r.complete) ||
        view.controls.some(row=>name(row.label)===name(goal.label))) return {}
    const rows = view.regions.filter(row=>name(row.label)===name(goal.label))
    if (rows.length > 1 || rows.length && (rows[0].role!==goal.role || rows[0].label!==goal.label)) return {}
    region = rows[0]
  } else if (goal) {
    const rows = matching(view,goal)
    if (rows.length !== 1 || rows[0].label !== goal.label || !rows[0].complete ||
      (goal.test === 'selected' && !rows[0].selectionKnown)) return {}
    region = rows[0]
  }
  // The list of admissible values belongs to the binding. The selected
  // value may change only after dispatch. Neither enters the public view.
  const identity = JSON.stringify([refs,appears ? null : region?.ref,
    target.role === 'popup' ? target.options : target.role === 'text' && !!target.multiline])
  const base = effect.action === 'select' ? (target.role === 'popup' ? target.value === effect.value :
    'selected' in target && target.selected) :
    effect.action === 'fill' ? target.role === 'text' && target.value === effect.value :
    effect.action === 'press' ? bits.every(Boolean) :
    target.role === 'check' && target.checked === effect.checked
  const result = region && goal ? resultMet(region,goal) : !appears
  const matches = bits.length > 1 ? bits : undefined
  const state = {identity,region,base,result,matches}
  if (base && result) return {...state,satisfied:identity}
  // Never re-type, toggle back, or click a second time to fix a missing result.
  if (!target.enabled || effect.action !== 'press' && base || target.role === 'text' && target.value !== '' ||
      goal?.test === 'filter' && region && (!filtered(region,goal.value).length || result)) return state
  return {...state,binding:{effect,ref:target.ref,evidence:identity,region,matches,
    priorValue:target.role === 'popup' ? target.value : undefined, absence:appears ? view.regions : undefined}}
}

export function unchanged(view: Snapshot, original: Binding) {
  const next = resolve(view, original.effect).binding
  return !!next && next.ref === original.ref && next.evidence === original.evidence && sameRegion(next.region,original.region) &&
    next.priorValue === original.priorValue &&
    (!original.absence || original.absence.length === next.absence?.length &&
      original.absence.every((r,i)=>sameRegion(r,next.absence?.[i]))) &&
    (!original.matches || original.matches.every((bit,i)=>bit===next.matches?.[i]))
}

function quoted(text: string) {
  return /[「」]/u.test(text) ? JSON.stringify(text) : '「' + text + '」'
}

function verify(result: ResultGoal, zh: boolean) {
  const {role,label,test,value} = result
  if (test === 'appears') {
    const kind = role === 'text' ? '' : role + ' '
    return zh ? '，核验' + ({text:'文本',list:'列表',table:'表格'}[role]) + quoted(label) + '出现' :
      ' → ' + kind + JSON.stringify(label) + ' appears'
  }
  const suffix = test === 'filter' ? '' : ' ' + JSON.stringify(value)
  if (zh) return '，核验' + ({text:'文本',list:'列表',table:'表格'}[role]) + (label ? quoted(label) : '（无名称）') +
    ({filter:'已按输入值筛选',contains:'包含',equals:'等于',selected:'已选中'}[test]) + suffix
  return ' → ' + role + ' ' + (label ? JSON.stringify(label) : '(unnamed)') + ' ' +
    (test === 'filter' ? 'filtered by input' : test) + suffix
}

function chinese(effect: Effect) {
  const control = quoted(effect.label)
  if (effect.action === 'fill') return '在' + control + (effect.mode==='insert' ? '中插入 ' : '中输入 ') + JSON.stringify(effect.value)
  if (effect.action === 'select') return effect.kind === 'popup'
    ? '在下拉框' + control + '中选择 ' + JSON.stringify(effect.value)
    : '选择' + (effect.kind === 'tab' ? '标签页' : '单选按钮') + control
  if (effect.action === 'check') return (effect.checked ? '勾选' : '取消勾选') + control
  const checks = indicators(effect).map(item=>quoted(item.label) + (item.checked ? '已勾选' : '未勾选'))
  if (effect.menu) return (effect.requirePress ? '必须选择' : '选择') +
    (effect.menu.scope==='bar' ? '菜单栏' : '窗口菜单') + effect.menu.path.map(quoted).join(' > ') +
    (checks.length ? '，核验' + checks.join('且') : '')
  return (effect.requirePress ? '必须点击' : '点击') + control + (checks.length ? '，核验' + checks.join('且') : '')
}

export function describe(target: Target, effect: Effect, key: string, language: 'en' | 'zh' = 'en') {
  const label = effect.action === 'fill' ? (effect.mode==='insert' ? 'Insert ' : 'Fill ') + effect.label :
    effect.action === 'select' ? 'Select ' + effect.kind + ' ' + effect.label :
    effect.action === 'press' && effect.menu ? 'Menu item ' + effect.label :
    effect.action === 'press' ? 'Press ' + effect.label :
    (effect.checked ? 'Check ' : 'Uncheck ') + effect.label
  const identity = 'PID ' + target.pid + ' · ' + JSON.stringify(target.title) + ' [' + target.window + ']'
  const proof = effect.result ? verify(effect.result,language === 'zh') : ''
  const checks = indicators(effect).map((item,_,all)=>
    (all.length>1 ? JSON.stringify(item.label) : item.label) + ' = ' + item.checked)
  const required = effect.action === 'press' && effect.requirePress ? 'Must ' : ''
  const local = effect.action==='press' && effect.menu ?
    (effect.menu.scope==='bar' ? 'Menu bar ' : 'Window menu ') + effect.menu.path.join(' > ') : label
  const detail = language === 'zh' ? chinese(effect) + proof + '\n' + identity : identity + ' · ' + required + local +
    (effect.action === 'fill' || effect.action === 'select' && effect.kind === 'popup' ? ' ← ' + JSON.stringify(effect.value) :
      checks.length ? ' → ' + checks.join(' AND ') : '') + proof
  return {key, label, detail}
}
