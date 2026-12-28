import {choices, conditional, name as literal, privateGoal, requestText, risky, type Direct} from '#desktop-language'
import {menuButton, menuTarget, name} from './effects.js'
import {ground, safeGroundLabel, type Grounding} from './grounding.js'
import {natural} from './natural.js'
import type {ButtonIndicator, Control, Effect, MenuTarget, ResultGoal, Snapshot} from './protocol.js'

export type HostIssue = 'unsupported' | 'ambiguous' | 'missing' | 'indicator' | 'unavailable' |
  'occupied' | 'changed' | 'sensitive' | 'limit' | 'panel' | 'evidence' | 'already-satisfied' |
  'not-appeared' | 'unstable' | 'no-route'

export class TaskBlock extends Error {
  readonly issue: HostIssue
  constructor(issue: HostIssue, readonly labels?:readonly string[]) {
    super(issue)
    this.issue = issue
  }
}

export function block(issue: HostIssue, labels?:readonly string[]): never { throw new TaskBlock(issue,labels) }

// Both route demonstrations and observed prerequisites must be reusable
// as unambiguous, ordinary labels in a later request.
export function reusableLabel(label:string) {
  const key = name(label)
  return label.length<=96 && literal(label)===label && /[\p{L}\p{N}]/u.test(key) &&
    !privateGoal(key) && !conditional.test(key) && !risky.test(key)
}

export type Clarification = Readonly<{
  kind:'duplicate'|'alternatives'|'ambiguous', labels:readonly string[], detail:string
}>

// This hint carries no answer token. Disambiguation is a new instruction
// against a new observation. A pair of identical names cannot be quoted apart.
export function clarification(error:TaskBlock, language:'en'|'zh'='en'):Clarification {
  const rows = error.labels ?? []
  const keys = new Set(rows.map(name))
  const labels = Object.freeze(rows.every(row=>reusableLabel(row) && safeGroundLabel(row)) ? [...new Set(rows)].slice(0,4) : [])
  const kind = keys.size<rows.length ? 'duplicate' : labels.length>1 ? 'alternatives' : 'ambiguous'
  const zh = language==='zh'
  const list = labels.map(label=>'「'+label+'」').join(zh?'、':', ')
  const detail = kind==='duplicate' ? (zh ?
    '存在同名控件。请让目标在窗口内名称唯一后重新提交。' :
    'Duplicate names. Make the target unique in this window and submit again.') :
    kind==='alternatives' ? (zh ?
      '有多个匹配项，请用引号写出目标全名后重新提交。候选有'+list+'。' :
      'Quote the exact name in a new request. Matches include '+list+'.') :
      (zh ? '有多种解释，请分别写出操作和控件全名。' :
        'Ambiguous request. Specify each action and exact control name.')
  return Object.freeze({kind,labels,detail})
}

// Split only outside balanced quotes. In particular a literal containing a
// semicolon, a second verb or "then" must remain a single local argument.
function split(input:string, separators:RegExp, limit:number) {
  const parts: string[] = []
  let from = 0
  for (const entry of input.matchAll(separators)) {
    if (/^[“”「」"]/u.test(entry[0])) {
      if (entry[0].length === 1) block('unsupported')
      continue
    }
    parts.push(input.slice(from,entry.index).trim())
    from = entry.index + entry[0].length
  }
  parts.push(input.slice(from).trim())
  if (parts.length > limit) block('limit')
  if (parts.some(part => !part)) block('unsupported')
  return parts
}

function validate(raw:string) {
  if (raw.length > 800 || /[\p{C}\p{Zl}\p{Zp}]/u.test(raw)) block('unsupported')
  if (privateGoal(name(raw))) block('sensitive')
}

export function clauses(raw: string, title: string) {
  validate(raw)
  const input = requestText(raw, title).replace(/^(?:先\s*|first\s+)/iu,'')
  const separators = /“[^“”]*”|「[^「」]*」|"[^"]*"|[“”「」"]|[,，;；]?\s*(?:然后\s*再?|接着|最后|再(?=\s*(?:请|点击|勾选|取消|选中|把|将|在|向|按下|点按|点一下|启用|打开|关闭|开启|显示|隐藏|填入|让|关掉|设置))|\b(?:and\s+)?then\b)\s*|[;；]|[,，]\s*(?=点击|勾选|取消勾选|在|向|按下|点按|点一下|(?:check|uncheck|type|click|press)\b)/giu
  return split(input,separators,9)
}

export function find(view: Snapshot, role: Control['role'], label: string) {
  const key = name(label)
  const rows = view.controls.filter(c => c.role === role && name(c.label) === key)
  if (rows.length > 1) block('ambiguous',rows.map(row=>row.label))
  const row = rows[0]
  // Fold to detect collisions. Keep exact spelling for the action binding.
  return row?.label === label ? row : undefined
}

function targets(item: Direct) {
  return item.op === 'ensure' ? item.labels : [item.label]
}

function resultLabel(span: string) {
  const label = literal(span)
  if (!label || label.length > 96 || conditional.test(label) || risky.test(name(label)) ||
      privateGoal(name(label))) block('unsupported')
  return label
}

// Only explicit result clauses can opt a task into additional regional reads.
// Parse quoted values before any action verb. Never infer a filter from a field name.
function withResult(text: string, title: string): {action:string,result:ResultGoal,insert?:true} | undefined {
  const insert = /^insert\s+"([^"]+)"\s+into\s+(.+?)\s+and filter\s+(.+)$/iu.exec(text)
  const insertZh = /^(?:在|向)\s*(.+?)\s*中插入\s*(?:“([^“”"]+)”|"([^"]+)")\s*并筛选\s*(.+)$/u.exec(text)
  if (insert || insertZh) {
    const value = insert?.[1] ?? insertZh![2] ?? insertZh![3]
    const field = resultLabel(insert?.[2] ?? insertZh![1])
    const label = resultLabel(insert?.[3] ?? insertZh![4])
    const action = 'Type "' + value + '" into ' + field
    const options = choices(action,title)
    if (options.length!==1 || options[0].op!=='type' || options[0].label!==field || options[0].text!==value)
      block('unsupported')
    return {action,insert:true,result:{role:'list',label,test:'filter',value}}
  }
  const en = /^filter\s+(.+?)\s+by\s+"([^"]+)"\s+in\s+(.+)$/iu.exec(text)
  const zh = /^((?:在|向).+?(?:输入|填入|填写)\s*(?:“[^“”"]+”|"[^"]+"))\s*并筛选\s*(.+)$/u.exec(text)
  if (en || zh) {
    const action = en ? 'Type "' + en[2] + '" into ' + en[3] : zh![1]
    const draft = choices(action,title)[0]
    if (draft?.op !== 'type') block('unsupported')
    return {action,result:{role:'list',label:resultLabel(en?.[1] ?? zh![2]),test:'filter',value:draft.text}}
  }
  const appears = /^((?:点击|点按|按下|点一下|按一下|click\s+|press\s+).+?)(?:\s*并核验|\s*并检查|\s+and verify\s+)\s*(.+?)(?:\s+appears|\s*出现)$/iu.exec(text)
  if (appears) return {action:appears[1].replace(/^press\s+/iu,'click '),
    result:{role:'text',label:resultLabel(appears[2]),test:'appears',value:''}}
  const check = /^((?:点击|点按|按下|点一下|按一下|click\s+|press\s+).+?)\s*(?:并核验|并检查|\s+and verify\s+)\s*(.+?)\s*(\s+equals\s+|\s+contains\s+|\s+selected\s+|等于|包含|已选中)\s*(?:"([^"]+)"|“([^“”"]+)”)$/iu.exec(text)
  if (!check) return
  const verb = check[3].trim().toLowerCase()
  const test = /^(?:selected|已选中)$/u.test(verb) ? 'selected' :
    /^(?:contains|包含)$/u.test(verb) ? 'contains' : 'equals'
  return {action:check[1].replace(/^press\s+/iu,'click '),result:{
    role:test === 'selected' ? 'list' : 'text',label:resultLabel(check[2]),test,value:check[4] ?? check[5]}}
}

function instruction(part: string, title: string) {
  const raw = requestText(part,title)
  const text = raw.replace(/^(?:必须\s*(?=点击|点按|按下|点一下|按一下)|must\s+(?=click\s|press\s))/iu,'')
  return {text,requirePress:raw!==text}
}

// Split only after a complete checked/unchecked predicate, outside labels.
// "A and B is checked" describes one label. Never turn an assertion into an action.
function buttonChecks(raw: string, view: Snapshot) {
  const checks: ButtonIndicator[] = []
  const starts: number[] = []
  const end = /“[^“”]+”|「[^「」]+」|"[^"]+"|[“”「」"]|(已勾选|未勾选|\s+is (?:un)?checked)(?:\s+and\s+|\s*(?:并且|且|以及|和)\s*|$)/giu
  let from = 0
  for (const m of raw.matchAll(end)) {
    if (!m[1]) {
      if (m[0].length===1) block('unsupported')
      continue
    }
    const span = raw.slice(from,m.index).trim()
    if (!/^[“「"]/u.test(span) && /已勾选|未勾选|\bis (?:un)?checked\b|或者|或|并核验|并检查|\band verify\b/iu.test(span))
      block('unsupported')
    // A single literal control may include a whole predicate and conjunction.
    // Never silently switch an old single-label command to multiple controls.
    for (const start of starts) {
      const combined = literal(raw.slice(start,m.index))
      if (combined && view.controls.some(row=>row.role==='check' && name(row.label)===name(combined)))
        block('ambiguous')
    }
    starts.push(from)
    checks.push({label:resultLabel(span),checked:/^(?:已勾选|is checked)$/iu.test(m[1].trim())})
    if (checks.length > 3) block('limit')
    from = m.index + m[0].length
  }
  if (!checks.length || from !== raw.length || !/(?:已勾选|未勾选|is (?:un)?checked)$/iu.test(raw)) block('unsupported')
  return checks
}

function menuSpec(part:string,title:string) {
  const text = instruction(part,title).text
  const match = /^(window menu\s+|menu bar\s+|选择窗口菜单\s*|选择菜单栏\s*)(.+?)(?:\s+and verify\s+|\s*并核验\s*)(.+)$/iu.exec(text)
  if (!match) return
  const path = match[2].split(/[>›]/u).map(p=>resultLabel(p.trim()))
  const scope = /^(?:window|选择窗口)/iu.test(match[1]) ? 'window' : 'bar'
  let menu: MenuTarget
  try { menu = menuTarget({path,scope}) }
  catch { block('unsupported') }
  return {menu,proof:match[3]}
}

// Resolve only a requested path, without enumerating unrelated menu text.
export function requestedMenu(goal:string,title:string) {
  try {
    if (goalPrefix.test(goal.trim())) return
    const queries = clauses(goal,title).flatMap(part=>menuSpec(part,title)?.menu ?? [])
    if (queries.length===1) return queries[0]
  } catch { /* The compiler reports the issue without granting any projection. */ }
}

const goalPrefix = /^(?:(goals?)\s*[:：]|目标\s*[:：]|(?:我的)?目标是)\s*/iu

export function wantsRegions(goal: string, title: string) {
  // Neither goal mode accepts a regional operation, even in a later clause.
  if (goalPrefix.test(goal.trim())) return false
  try { return clauses(goal,title).some(part => !!withResult(instruction(part,title).text,title)) }
  catch (error) { if (error instanceof TaskBlock) return false; throw error }
}

export type GoalRequest = {part:string,target:Effect}

// Navigation is opt-in. Only explicit semicolons introduce unordered goals.
// Never add implicit steps to a direct instruction, or reinterpret a
// sequence, a label containing a conjunction or quoted draft data as a plan.
export function goalRequests(raw:string, title:string, view:Snapshot):GoalRequest[]|undefined {
  const match = goalPrefix.exec(raw.trim())
  if (!match) return
  if (view.panel) block('panel')
  validate(raw)
  const body = raw.trim().slice(match[0].length)
  if (match[1]?.toLowerCase()==='goal') return [single(body,title,view)]
  const parts = split(body,/“[^“”]*”|「[^「」]*」|"[^"]*"|[“”「」"]|[;；]/gu,6)
  if (parts.length===1) {
    if (match[1]) block('unsupported')
    return [single(body,title,view)]
  }
  const labels = new Set<string>()
  return parts.map(part=>{
    const unquoted = name(part.replace(/“[^“”]*”|「[^「」]*」|"[^"]*"/gu,'\0'))
    if (/以及|同时|[、,和与且&]|\band\b/u.test(unquoted)) block('ambiguous')
    if (/^(?:先|first\b)/u.test(requestText(unquoted,title))) block('unsupported')
    const request = single(part,title,view)
    const key = name(request.target.label)
    if (labels.has(key)) block('ambiguous')
    labels.add(key)
    return request
  })
}

function single(body:string, title:string, view:Snapshot) {
  const parts = clauses(body,title)
  if (parts.length!==1) block('unsupported')
  let part = parts[0]
  const state = /^(.+?)(已勾选|未勾选|\s+is (?:un)?checked)$/iu.exec(part)
  if (state) {
    const label = resultLabel(state[1])
    if (!/^[“「"]/u.test(state[1]) && /以及|[、,，和与且&]|\band\b/iu.test(label)) block('ambiguous')
    part = (/^(?:已勾选|is checked)$/iu.test(state[2].trim()) ? 'Check ' : 'Uncheck ')+'「'+label+'」'
  }
  let rows:Effect[]|undefined
  try { rows = parse(part,title,view) }
  catch (error) {
    if (!(error instanceof TaskBlock) || error.issue!=='missing') throw error
    rows = deferred(part,title,view)
  }
  if (!rows || rows.length!==1 || rows[0].action==='press' || rows[0].action==='select' || rows[0].result) block('unsupported')
  return {part,target:rows[0]}
}

function syntax(part: string, title: string, view: Snapshot) {
  const command = instruction(part,title)
  let text = command.text
    .replace(/^(?:enable\b|turn on\b)/iu,'check')
    .replace(/^(?:disable\b|turn off\b)/iu,'uncheck')
    .replace(/^press\s+/iu,'click ')
    .replace(/^(?:启用|打开)/u,'勾选')
  // A button can only be checked against an independently readable value.
  // Never create a check operation to manufacture its expected result.
  let checks: ButtonIndicator[] | undefined
  const extra = withResult(text,title)
  if (extra) {
    text = extra.action
    // A collection command does not distinguish a native table from a list.
    // Only a unique, exact label across both roles can supply this decision.
    if (extra.result.role === 'list') {
      const rows = view.regions?.filter(r => r.role !== 'text' && name(r.label) === name(extra.result.label)) ?? []
      if (rows.length > 1) block('ambiguous')
      if (rows[0]?.role === 'table') extra.result = {...extra.result,role:'table'}
    }
  } else if (/^(?:点击|点按|按下|点一下|按一下|click\b)/iu.test(text)) {
    const match = /^(.+?)(?:并核验|并检查|\s+and verify\s+)\s*(.+)$/iu.exec(text)
    if (match) {
      text = match[1].trim()
      checks = buttonChecks(match[2],view)
    }
  }
  const options = choices(text,title)
  if (!options.length) block('unsupported')
  return {options, checks, insert:extra?.insert, result:extra?.result, requirePress:command.requirePress}
}

// Roles are explicit. In particular "Select X" is never a guess between
// a checkbox, a mutually exclusive choice and a tab.
function selection(part:string,title:string):Extract<Effect,{action:'select'}>|undefined {
  const text = requestText(part,title)
  const item = /^(?:select\s+(radio|tab)\s+|选择\s*(单选按钮|单选项|标签页|选项卡)\s*)(.+)$/iu.exec(text)
  const en = /^choose\s+"([^"]+)"\s+from\s+(.+)$/iu.exec(text)
  const zh = /^(?:在|从)\s*(.+?)\s*中选择\s*(?:"([^"]+)"|“([^“”]+)”)$/u.exec(text)
  const span = item?.[3] ?? en?.[2] ?? zh?.[1]
  if (!span) return
  if (!/^[“「"]/u.test(span) && /以及|[、,，且&]|\band\b/iu.test(span)) block('ambiguous')
  const label = resultLabel(span)
  if (item) return {action:'select',kind:/^(?:tab|标签页|选项卡)$/iu.test(item[1] ?? item[2]) ? 'tab' : 'radio',label}
  const value = en?.[1] ?? zh![2] ?? zh![3]
  if (!value.trim() || value.length>256) block('unsupported')
  if (risky.test(name(value)) || privateGoal(name(value))) block('sensitive')
  return {action:'select',kind:'popup',label,value}
}

export function parse(part: string, title: string, view: Snapshot): Effect[] {
  const request = menuSpec(part,title)
  if (request) {
    const {menu,proof} = request
    const checks = buttonChecks(proof,view)
    if (checks.length!==1 || !find(view,'check',checks[0].label)) block('indicator')
    const item = menuButton(view,menu)
    if (!item) block('missing')
    return [{action:'press',menu,label:item.label,expect:checks[0]}]
  }
  const select = selection(part,title)
  if (select) {
    if (!find(view,select.kind,select.label)) block('missing')
    return [select]
  }
  const spec = syntax(part,title,view)
  const {options} = spec
  const role = options[0].op === 'click' ? 'button' : options[0].op === 'type' ? 'text' : 'check'
  const fits = options.filter(option => targets(option).every(label => find(view,role,label)))
  if (!fits.length) block('missing')
  if (fits.length !== 1) block('ambiguous',fits.flatMap(targets))
  // “打开” can also mean opening a file or pressing a button. Only accept
  // a unique, visible checkbox interpretation, including across roles.
  if (/^打开/u.test(requestText(part,title)) && options.some(option =>
    targets(option).some(label=>view.controls.some(c=>c.role!=='check' && name(c.label)===name(label)))))
    block('ambiguous')
  return describe(fits[0],spec,view)
}

// Only ordinary, visible state requests may use alternate phrasing. Keep
// navigation, buttons, selectors and result clauses on the literal grammar.
// Re-run the complete resolution on every snapshot, including after approval.
export function parseVisible(part:string, title:string, view:Snapshot):Effect[] {
  const matches = new Map<string,Effect[]>()
  let failure:TaskBlock|undefined
  try {
    const rows = parse(part,title,view)
    if (rows.some(e=>e.result || e.action==='press' || e.action==='select')) return rows
    matches.set(JSON.stringify(rows),rows)
  } catch (error) {
    if (!(error instanceof TaskBlock) || error.issue!=='missing' && error.issue!=='unsupported') throw error
    failure = error
  }
  const readings = natural(part,title)
  // Partitioning a conjunction often repeats the same spans. Reuse a
  // resolution only inside this one group and observation.
  const resolved = new Map<string,Grounding>()
  if (readings) for (const reading of readings) {
    const hits = reading.map(t=>{
      const key = JSON.stringify([t.role,t.label,t.exact])
      let hit = resolved.get(key)
      if (!hit) {
        hit = ground(view,t.role,t.label,t.exact)
        resolved.set(key,hit)
      }
      return hit
    })
    // A partial interpretation is never a plan, even when some controls
    // are enabled or were already in the requested state.
    if (hits.some(hit=>hit.kind==='missing')) continue
    const rows:Effect[] = []
    for (const [i,target] of reading.entries()) {
      const hit = hits[i]
      if (hit.kind==='ambiguous') block('ambiguous',hit.labels)
      if (hit.kind!=='match') block(hit.kind)
      const {label} = hit
      rows.push(target.role==='check' ? {action:'check',label,checked:target.checked} :
        {action:'fill',label,value:bindDraft(target.value,find(view,'text',label))})
    }
    if (rows.length) matches.set(JSON.stringify(rows),rows)
  }
  if (matches.size>1) block('ambiguous',[...matches.values()].flat().map(row=>row.label))
  const [rows] = matches.values()
  if (rows) return rows
  if (!readings && failure) throw failure
  block('missing')
}

// The field type may be unknown until a verified opener reveals it.
// Keep literal paths in single-line fields and decode a multiline draft once.
export function bindDraft(raw:string, row?:Control) {
  const value = row?.role==='text' && row.multiline
    ? raw.replace(/\\(\\|n)/gu,(_,char)=>char==='n' ? '\n' : '\\') : raw
  if (!value.trim()) block('unsupported')
  return value
}

function describe(hit: Direct, spec: ReturnType<typeof syntax>, view?: Snapshot): Effect[] {
  const {result,requirePress} = spec
  let {checks} = spec
  if (targets(hit).some(label => risky.test(name(label)) || privateGoal(name(label)))) block('sensitive')
  if (hit.op === 'type') {
    const row = view && find(view,'text',hit.label)
    const value = result ? hit.text : bindDraft(hit.text,row)
    if (spec.insert && result) return [{action:'fill',mode:'insert',label:hit.label,value,result}]
    return [{action:'fill',label:hit.label,value,result}]
  }
  if (hit.op === 'ensure') return hit.labels.map(label => ({action:'check',label,checked:hit.checked}))
  const press = {action:'press' as const,label:hit.label,requirePress}
  if (result) return [{...press,result}]
  if (!checks) {
    if (!view) block('indicator')
    const markers = [hit.label + ' active', hit.label + ' enabled', hit.label + ' 已启用', '已启用' + hit.label]
      .filter(label => find(view,'check',label))
    if (markers.length > 1) block('ambiguous')
    if (!markers.length) block('indicator')
    checks = [{label:markers[0], checked:true}]
  }
  if (view && !checks.every(marker=>find(view,'check',marker.label))) block('indicator')
  if (checks.length === 1) return [{...press,expect:checks[0]}]
  return [{...press,expectAll:checks.length === 2 ? [checks[0],checks[1]] : [checks[0],checks[1],checks[2]]}]
}

// Only the plan may defer a missing group behind a verified button. This
// describes the user's exact effects without manufacturing identities. The
// first real binding must parse the same instruction against a fresh view.
export function deferred(part: string, title: string, view: Snapshot): Effect[] | undefined {
  if (view.panel || menuSpec(part,title) || /^打开/u.test(requestText(part,title))) return
  const select = selection(part,title)
  if (select) {
    if ([...view.controls,...(view.regions ?? [])].some(row=>name(row.label).startsWith(name(select.label)))) return
    return [select]
  }
  const spec = syntax(part,title,view)
  if (spec.options.length !== 1) return
  const [hit] = spec.options
  if (hit.op === 'click' && !spec.checks && !spec.result) return
  // A missing region projection may mean the driver has no region support.
  // Only an actual projection can establish that a named region is absent.
  if (spec.result && (!view.regions || spec.result.test==='appears')) return
  // The regular matcher also offers whole labels with conjunctions. Without
  // a tree, even "Check A and A" or a trailing separator must not become a
  // literal target. Quoted labels and quoted input values remain indivisible.
  const unquoted = name(part.replace(/“[^“”]*”|「[^「」]*」|"[^"]*"/gu,'\0'))
  const required = [...targets(hit),...(spec.checks?.map(row=>row.label) ?? [])]
  if (spec.result) required.push(spec.result.label)
  const existing = [...view.controls,...(view.regions ?? [])].map(row=>name(row.label))
  const seen = new Set<string>()
  for (const label of required) {
    const key = name(label)
    if (!/[\p{L}\p{N}]/u.test(key) || seen.has(key) || existing.some(other=>other.startsWith(key))) return
    if (unquoted.includes(key) && /以及|[、,和与且&]|\band\b/u.test(key)) return
    seen.add(key)
  }
  return describe(hit,spec)
}
