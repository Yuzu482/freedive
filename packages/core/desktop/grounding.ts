import {conditional, privateGoal, risky} from '#desktop-language'
import {name} from './effects.js'
import type {Control, Snapshot} from './protocol.js'

type Role = 'check' | 'text' | 'button'
export type Grounding =
  | {kind:'match', label:string}
  | {kind:'ambiguous', labels?:readonly string[]}
  | {kind:'missing'|'sensitive'|'unsupported'|'panel'}

// Keep a small set of whole concepts. Never remove qualifiers such as
// "relative", "current file", "color" or "only". Opposite-polarity labels
// are not aliases: a checkbox called "Hide X" cannot stand in for "X".
function concepts(groups:readonly string[][]) {
  const index = new Map<string,number>()
  for (const [i,group] of groups.entries()) for (const text of group) index.set(text,i)
  return index
}
const checks = concepts([
  ['行号','line numbers','line numbering'],
  ['自动换行','自动折行','软换行','软折行','word wrap','wrap lines','wrap text','soft wrap','soft wraps'],
  ['网格','grid'],
  ['标尺','ruler','rulers'],
  ['参考线','辅助线','guide','guides'],
  ['空白字符','空白符','whitespace','white space','whitespace characters'],
])
const fields = concepts([
  ['标题','title'],
  ['备注','note','notes'],
  ['说明','description'],
  ['图注','caption'],
])
const suffix = {
  check: /\s*(?:的|这个)?(?:复选框|勾选框|选项|开关)$| (?:check ?box|switch)$/u,
  text: /\s*(?:的|这个)?(?:文本框|输入框|文本域)$| (?:(?:text|input) )?(?:field|box)$| (?:textbox|input)$/u,
  button: /\s*(?:这个)?按钮$| button$/u,
}

function concept(role:Role, text:string):string|number {
  // Presentation only: label punctuation, a terminal accelerator and the
  // role noun. Keep punctuation inside the name and all word boundaries.
  let key = text.replace(/:$/u,'').replace(/ *\(&[a-z0-9]\)$/u,'').replace(/^&(?=[a-z])/u,'')
    .trim().replace(/^the /u,'').replace(suffix[role],'').trim()
  if (role==='check') {
    // Do not split short nouns such as 显示器 into an action and a
    // single character. A literal name is always available in quotes.
    key = key.replace(/^(?:显示|启用|打开|开启)\s*(?=[\p{L}\p{N}]{2})|^(?:show|enable|display) (?:the )?/u,'')
    return checks.get(key.replace(/[-_]/gu,' ')) ?? key
  }
  return role==='text' ? fields.get(key) ?? key : key
}

function unsafe(text:string) {
  const compact = text.replace(/[\s._-]/gu,'')
  const words = text.replace(/[\s._/-]+/gu,' ')
  return privateGoal(text) || privateGoal(compact) || privateGoal(words) ||
    risky.test(text) || risky.test(compact) || risky.test(words) ||
    /私钥|证件号|身份证|安全问题|卡号|\b(?:passphrase|one time code|private key|security code)\b/iu.test(words)
}
function valid(text:string) {
  return text.length<=96 && /[\p{L}\p{N}]/u.test(text) &&
    !/[\p{C}\p{Zl}\p{Zp}「」“”"；;]/u.test(text) && !conditional.test(text)
}

// The literal and semantic parsers can both supply local conflict labels.
export function safeGroundLabel(label:string) {
  const folded = name(label)
  return valid(label) && valid(folded) && !unsafe(folded)
}

/** Resolve a name only. The desktop plan binds and rechecks the actual
 * identity, state and proof in the current window before every write. */
export function ground(view:Snapshot, role:Role, target:string, exact=false):Grounding {
  if (view.panel) return {kind:'panel'}
  const key = name(target)
  if (unsafe(key)) return {kind:'sensitive'}
  if (!valid(target) || !valid(key)) return {kind:'unsupported'}
  const requested = exact ? undefined : concept(role,key)
  if (requested==='') return {kind:'unsupported'}

  // Count every competitor, including a disabled twin at the very end
  // of the tree. A value, position or enabled state cannot break a tie.
  const matches:Control[] = []
  for (const row of view.controls) {
    const actual = name(row.label)
    if (actual===key || requested!==undefined && concept(role,actual)===requested) matches.push(row)
  }
  if (!matches.some(row=>row.role===role)) return {kind:'missing'}
  if (matches.length>1) {
    const labels = matches.map(row=>row.label)
    if (!labels.every(safeGroundLabel)) return {kind:'ambiguous'}
    // Preserve at least two equal names for an unresolved duplicate. A
    // long run of duplicates must not hide a distinct spelling at the end.
    const unique = [...new Set(labels)]
    return {kind:'ambiguous',labels:(unique.length===1 ? labels : unique).slice(0,4)}
  }
  const label = matches[0].label
  if (exact && label!==target) return {kind:'missing'}
  if (unsafe(name(label))) return {kind:'sensitive'}
  if (!valid(label) || !valid(name(label))) return {kind:'unsupported'}
  return {kind:'match',label}
}
