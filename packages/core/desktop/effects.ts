import {plain, requireDesktop, type Control, type Effect, type Snapshot, type Target} from './protocol.js'

export const name = (text: string) => text.normalize('NFKC').trim().replace(/\s+/gu, ' ').toLowerCase()
const role = (action: Effect['action']) => action === 'fill' ? 'text' : action === 'press' ? 'button' : 'check'

/** Bind values before any model, grant or approval callback can run. */
export function effects(input: readonly Effect[]) {
  requireDesktop(Array.isArray(input) && input.length > 0 && input.length <= 9, 'invalid')
  const targets = new Set<string>(), outcomes = new Set<string>()
  return Array.from(input, (row: Effect): Effect => {
    requireDesktop(row && plain(row.label, 256) && name(row.label), 'invalid')
    const {label, action} = row
    const target = role(action) + '/' + name(label)
    const outcome = action === 'press' ? row.expect?.label : label
    requireDesktop(plain(outcome, 256) && name(outcome), 'invalid')
    const evidence = (action === 'press' ? 'check' : role(action)) + '/' + name(outcome)
    requireDesktop(!targets.has(target) && !outcomes.has(evidence), 'ambiguous')
    targets.add(target)
    outcomes.add(evidence)
    if (action === 'fill') {
      requireDesktop(plain(row.value, 1024) && row.value.trim(), 'invalid')
      return {label, action, value:row.value}
    }
    if (action === 'check') {
      requireDesktop(typeof row.checked === 'boolean', 'invalid')
      return {label, action, checked:row.checked}
    }
    requireDesktop(action === 'press' && typeof row.expect.checked === 'boolean', 'invalid')
    return {label, action, expect:{label:outcome, checked:row.expect.checked}}
  })
}

function unique(view: Snapshot, role: Control['role'], label: string) {
  const matches = view.controls.filter(row => row.role === role && name(row.label) === name(label))
  // Fold only to detect ambiguity. The actual label must match exactly.
  if (matches.length === 1 && matches[0].label === label) return matches[0]
}

export type Binding = {ref: string, evidence: string, effect: Effect}
export function resolve(view: Snapshot, effect: Effect): {binding?: Binding, satisfied?: string} {
  if (view.panel) return {}
  const target = unique(view, role(effect.action), effect.label)
  const proof = effect.action === 'press' ? unique(view, 'check', effect.expect.label) : target
  if (!proof) return {}
  if (effect.action === 'fill') {
    if (proof.role !== 'text') return {}
    if (proof.value === effect.value) return {satisfied:proof.ref}
    if (proof.value !== '') return {}
  } else {
    if (proof.role !== 'check') return {}
    if (proof.checked === (effect.action === 'check' ? effect.checked : effect.expect.checked))
      return {satisfied:proof.ref}
  }
  if (!target?.enabled) return {}
  return {binding:{effect, ref:target.ref, evidence:proof.ref}}
}

export function unchanged(view: Snapshot, original: Binding) {
  const next = resolve(view, original.effect).binding
  return !!next && next.ref === original.ref && next.evidence === original.evidence
}

function quoted(text: string) {
  return /[「」]/u.test(text) ? JSON.stringify(text) : '「' + text + '」'
}

// Derive both presentations directly from the pinned effect. Never translate
// a provider's prose or parse the human-readable approval back into an action.
function chinese(effect: Effect) {
  const control = quoted(effect.label)
  if (effect.action === 'fill') return '在' + control + '中输入 ' + JSON.stringify(effect.value)
  if (effect.action === 'check') return (effect.checked ? '勾选' : '取消勾选') + control
  return '点击' + control + '，核验' + quoted(effect.expect.label) + (effect.expect.checked ? '已勾选' : '未勾选')
}

export function describe(target: Target, effect: Effect, key: string, language: 'en' | 'zh' = 'en') {
  const label = effect.action === 'fill' ? 'Fill ' + effect.label :
    effect.action === 'press' ? 'Press ' + effect.label :
    (effect.checked ? 'Check ' : 'Uncheck ') + effect.label
  const identity = 'PID ' + target.pid + ' · ' + JSON.stringify(target.title) + ' [' + target.window + ']'
  const detail = language === 'zh' ? chinese(effect) + '\n' + identity : identity + ' · ' + label +
    (effect.action === 'fill' ? ' ← ' + JSON.stringify(effect.value) :
      effect.action === 'press' ? ' → ' + effect.expect.label + ' = ' + effect.expect.checked : '')
  return {key, label, detail}
}
