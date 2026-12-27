import {choices, name as literal, privateGoal, requestText, risky, type Direct} from '#desktop-language'
import {effects, name, resolve} from './effects.js'
import {DesktopError, type Control, type Effect, type Snapshot} from './protocol.js'

export type HostIssue = 'unsupported' | 'ambiguous' | 'missing' | 'indicator' | 'unavailable' |
  'occupied' | 'changed' | 'sensitive' | 'limit' | 'panel'

export class TaskBlock extends Error {
  readonly issue: HostIssue
  constructor(issue: HostIssue) {
    super(issue)
    this.issue = issue
  }
}

function block(issue: HostIssue): never { throw new TaskBlock(issue) }

// Split only outside balanced quotes. In particular a literal containing a
// semicolon, a second verb or "then" must remain a single local argument.
function clauses(raw: string, title: string) {
  if (raw.length > 800 || /[\p{C}\p{Zl}\p{Zp}]/u.test(raw)) block('unsupported')
  if (privateGoal(name(raw))) block('sensitive')
  const input = requestText(raw, title).replace(/^(?:先\s*|first\s+)/iu,'')
  const parts: string[] = []
  const separators = /“[^“”]*”|「[^「」]*」|"[^"]*"|[“”「」"]|[,，;；]?\s*(?:然后\s*再?|接着|最后|再(?=\s*(?:请|点击|勾选|取消|选中|把|将|在|向|按下|点按|点一下|启用))|\bthen\b)\s*|[;；]|[,，]\s*(?=点击|勾选|取消勾选|在|向|按下|点按|点一下|(?:check|uncheck|type|click|press)\b)/giu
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
  if (parts.length > 9) block('limit')
  if (parts.some(part => !part)) block('unsupported')
  return parts
}

function find(view: Snapshot, role: Control['role'], label: string) {
  const key = name(label)
  const rows = view.controls.filter(c => c.role === role && name(c.label) === key)
  if (rows.length > 1) block('ambiguous')
  const row = rows[0]
  // Fold to detect collisions. Keep exact spelling for the action binding.
  return row?.label === label ? row : undefined
}

function targets(item: Direct) {
  return item.op === 'ensure' ? item.labels : [item.label]
}

function parse(part: string, title: string, view: Snapshot): Effect[] {
  let text = requestText(part,title)
    .replace(/^(?:enable\b|turn on\b)/iu,'check')
    .replace(/^(?:disable\b|turn off\b)/iu,'uncheck')
    .replace(/^press\s+/iu,'click ')
    .replace(/^启用/u,'勾选')
  // A button can only be checked against an independently readable value.
  // Never create a check operation to manufacture its expected result.
  let expect: {label:string, checked:boolean} | undefined
  if (/^(?:点击|点按|按下|点一下|按一下|click\b)/iu.test(text)) {
    const match = /^(.+?)\s*(?:并核验|并检查|and verify\s+)\s*(.+?)\s*(已勾选|未勾选|is checked|is unchecked)$/iu.exec(text)
    if (match) {
      const label = literal(match[2])
      if (!label || label.length > 96 || risky.test(name(label))) block('unsupported')
      text = match[1]
      expect = {label,checked:/^(?:已勾选|is checked)$/iu.test(match[3])}
    }
  }
  const options = choices(text,title)
  if (!options.length) block('unsupported')
  const role = options[0].op === 'click' ? 'button' : options[0].op === 'type' ? 'text' : 'check'
  const fits = options.filter(option => targets(option).every(label => find(view,role,label)))
  if (!fits.length) block('missing')
  if (fits.length !== 1) block('ambiguous')
  const hit = fits[0]
  if (targets(hit).some(label => risky.test(name(label)) || privateGoal(name(label)))) block('sensitive')
  if (hit.op === 'type') return [{action:'fill',label:hit.label,value:hit.text}]
  if (hit.op === 'ensure') return hit.labels.map(label => ({action:'check',label,checked:hit.checked}))
  if (!expect) {
    const markers = [hit.label + ' active', hit.label + ' enabled', hit.label + ' 已启用', '已启用' + hit.label]
      .filter(label => find(view,'check',label))
    if (markers.length > 1) block('ambiguous')
    if (!markers.length) block('indicator')
    expect = {label:markers[0], checked:true}
  }
  if (!find(view,'check',expect.label)) block('indicator')
  return [{action:'press',label:hit.label,expect}]
}

function analyze(goal: string, title: string, view: Snapshot) {
  if (view.panel) block('panel')
  const steps = clauses(goal,title).flatMap((part,group) =>
    parse(part,title,view).map(effect => ({effect,group})))
  if (steps.length > 9) block('limit')
  try { effects(steps.map(s => s.effect)) }
  catch (e) { block(e instanceof DesktopError && e.code === 'ambiguous' ? 'ambiguous' : 'unsupported') }
  return steps.map(({effect,group}) => {
    const role = effect.action === 'press' ? 'button' : effect.action === 'fill' ? 'text' : 'check'
    const target = find(view,role,effect.label)!
    const proof = effect.action === 'press' ? find(view,'check',effect.expect.label)! : target
    if (target.role === 'text' && effect.action === 'fill' && target.value && target.value !== effect.value)
      block('occupied')
    return {effect,group,ref:target.ref,evidence:proof.ref}
  })
}

// A plan belongs to one run. Recompute all interpretations on each fresh
// observation, including competing interpretations introduced during review.
export class DesktopTask {
  readonly goals: readonly Effect[]
  readonly summary: string
  private readonly steps: ReturnType<typeof analyze>
  private readonly reached = new Set<number>()
  private readonly goal: string
  private readonly title: string

  constructor(goal: string, title: string, view: Snapshot) {
    this.goal = goal
    this.title = title
    this.steps = analyze(goal,title,view)
    this.goals = this.steps.map(s => s.effect)
    // Build the provider instruction from public effects only. Never use
    // replacement on the original goal to redact private input literals.
    const order = this.steps.map(({effect,group}) => {
      const action = effect.action === 'fill' ? 'Fill with local draft' :
        effect.action === 'press' ? 'Press' : effect.checked ? 'Check' : 'Uncheck'
      return [group + 1,action,effect.label]
    })
    this.summary = 'Complete the requested effects by group. Choose among current options only. ' +
      'An empty list means all effects are satisfied. ' + JSON.stringify(order)
  }

  ready(view: Snapshot, initial = false) {
    if (!initial) {
      const now = analyze(this.goal,this.title,view)
      if (now.length !== this.steps.length || now.some((step,i) => {
        const old = this.steps[i]
        return step.ref !== old.ref || step.evidence !== old.evidence || step.group !== old.group ||
          JSON.stringify(step.effect) !== JSON.stringify(old.effect)
      })) block('changed')
    }
    const ready = new Set<number>()
    let first: number | undefined
    for (const [i,step] of this.steps.entries()) {
      const state = resolve(view,step.effect)
      if (state.satisfied === step.evidence) { this.reached.add(i); continue }
      if (this.reached.has(i)) block('changed')
      first ??= step.group
      if (step.group === first) {
        if (!state.binding) block('unavailable')
        ready.add(i)
      }
    }
    return ready
  }

  verified(effect: Effect) { this.reached.add(this.goals.indexOf(effect)) }
}
