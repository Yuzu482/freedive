import type { AxElement, RankedControl } from './control-base.js'
import type { Anchor } from './next-observer.js'

type Item = RankedControl<AxElement>
export interface TaskFilterInput {
  /** One observation domain. Include the window generation and query bounds. */
  scope: string
  ranked: readonly Item[]
  tree?: string
  intent?: Anchor
}
export interface FilterBaseline {
  scope: string
  states: Map<string, string[]>
  overlays: string[]
  warnings: string[]
}

const segmenter = new Intl.Segmenter('zh', { granularity: 'word' })
const noise = new Set(['帮我', '请帮', '打开', '点击', '选择', '查看', '当前', '一下', '找到', '切换', '进入', '请在'])
const risk = /错误|失败|权限请求|需要授权|无法保存|确定要|不可撤销|确认删除|是否替换|\b(error|failed|permission denied|are you sure)\b/i
const normalize = (s: string) => s.normalize('NFKC').toLowerCase().replace(/\s+/g, ' ').trim()

// Retrieval synonyms only. Never rewrite the user's task or feed these to tools.
const aliases = [
  ['会话', '对话', '聊天', 'session'],
  ['创建', '新建', '新增', '添加', '增加', '新聊天', '新会话', '新对话'],
  ['查找', '搜索', '寻找', '检索'],
  ['插件', '扩展'],
  ['市场', '商店'],
  ['复制', '拷贝'],
  ['日志', 'log'],
  ['代理桥接', 'agent bridge'],
]

// This is a retrieval query, never a source of authorization.
function query(task: string) {
  const positive: string[] = []
  const excluded: string[] = []
  const quotes: string[] = []
  const masked = task.replace(/“([^”]+)”|「([^」]+)」|"([^"]+)"/g, (_, a, b, c) => {
    quotes.push(a ?? b ?? c)
    return '\u0000' + (quotes.length - 1) + '\u0000'
  })
  const restore = (s: string) => s.replace(/\u0000(\d+)\u0000/g, (_, n) => normalize(quotes[n] ?? ''))
  const clauses = normalize(masked.replaceAll('\n', ',')).split(/[,。;]|(?=不要|别点|禁止|不得)/u)
  for (const clause of clauses) {
    const negative = /^(?:不要|别点|禁止|不得|do not |don't )/.exec(clause.trim())
    if (negative) {
      const phrase = restore(clause.trim().slice(negative[0].length).replace(/^(点击|执行|选择|打开)/, '').trim())
      if (phrase) excluded.push(phrase)
    } else positive.push(restore(clause))
  }
  const text = positive.join(' ')
  const terms = new Set<string>()
  for (const word of segmenter.segment(text)) {
    if (word.isWordLike && word.segment.length >= 2 && !noise.has(word.segment)) terms.add(word.segment)
    if (terms.size === 24) break
  }
  // Segmenters can join an action and a target or split a mixed-language label.
  const concepts = aliases.filter(group => group.some(term => text.includes(term)))
  const pairs = new Set<string>()
  for (const match of text.matchAll(/(?=(\p{Script=Han}{2}))/gu)) {
    if (!noise.has(match[1])) pairs.add(match[1])
    if (pairs.size >= 40) break
  }
  return { text: text.trim(), excluded, terms, concepts, pairs }
}

function score(item: Item, label: string, q: ReturnType<typeof query>) {
  if (!label || !q.text || item.inactiveMenu || q.excluded.some(term => label.includes(term))) return 0
  const exact = label === q.text || (label.length >= 2 && q.text.includes(label))
  let hits = 0
  for (const term of q.terms) if (label.includes(term)) hits++
  let concepts = 0
  for (const group of q.concepts) if (group.some(term => label.includes(term))) concepts++
  let overlap = 0
  for (const pair of q.pairs) if (label.includes(pair)) overlap++
  if (!exact && !hits && !concepts && !overlap) return 0
  const literal = label === q.text ? 200 : exact ? (label.length > 2 ? 100 : 6) : 0
  return literal + hits * 12 + concepts * 12 + overlap * 4
    + (item.kind === 'content' ? 0 : 16) + (item.layer || item.overlayHint ? 8 : 0)
    - Math.min(10, label.length / 10)
}

function different(a: string[], b: string[]) {
  return a.length !== b.length || a.some((value, i) => value !== b[i])
}

// Only add current-frame rows. Never search with tool text, or trade away a task hit.
function nearby(input: TaskFilterInput, q: ReturnType<typeof query>, candidates: Item[]) {
  const hint = input.intent
  if (!hint || !q.text || !hint.label.trim()) return []
  const matches = input.ranked.filter(({ element: e }) =>
    e.role === hint.role && e.label === hint.label)
  if (matches.length !== 1) return []
  const anchor = matches[0]
  const allowed = (r: Item) => !r.inactiveMenu && r.kind === 'control' && !!r.element.label?.trim()
    && !q.excluded.some(term => normalize(r.element.label!).includes(term))
  if (!allowed(anchor)) return []
  const parent = anchor.element.parent_index
  const group = parent === undefined ? undefined : input.ranked.find(r => r.element.element_index === parent)
  const siblings = group && ['AXGroup', 'AXToolbar', 'AXForm', 'AXMenu'].includes(group.element.role)
    ? input.ranked.filter(r => r !== anchor && r.element.parent_index === parent && allowed(r)
      && r.layer === anchor.layer && r.overlayHint === anchor.overlayHint)
    : []
  siblings.sort((a, b) => Math.abs(a.rank - anchor.rank) - Math.abs(b.rank - anchor.rank))
  return [anchor, ...siblings].filter(r => !candidates.includes(r)).slice(0, 3)
}

/** Recompute candidates from all rows. Keep change evidence outside the top-k budget. */
export function filterTask(input: TaskFilterInput, task: string, previous?: FilterBaseline, limit = 5) {
  if (!Number.isSafeInteger(limit) || limit < 0) throw new RangeError('Invalid task budget')
  const q = query(task)
  const prior = input.scope && input.scope === previous?.scope ? previous : undefined
  const states = new Map<string, string[]>()
  const overlays: string[] = []
  const warnings: string[] = []
  const protectedItems = new Set<Item>()
  const matches: { item: Item; score: number; key: string }[] = []
  const groups = new Map<string, Item[]>()
  const changes = new Set<string>()
  if (previous && !prior) changes.add('scope-changed')

  for (const item of input.ranked) {
    const e = item.element
    const label = normalize(e.label ?? '')
    const key = JSON.stringify([e.role, label, item.layer, item.overlayHint])
    if (item.layer || item.overlayHint) {
      overlays.push(key)
      protectedItems.add(item)
    }
    if (!item.inactiveMenu && (e.role === 'AXAlert' || risk.test(label) || risk.test(e.value ?? ''))) {
      warnings.push(JSON.stringify([key, e.value]))
      protectedItems.add(item)
    }
    if (!item.inactiveMenu && (item.kind !== 'content' || e.selected !== undefined || e.enabled !== undefined)) {
      // Compare multisets, not per-frame indices. Duplicate controls remain ambiguous.
      const values = states.get(key) ?? []
      values.push(JSON.stringify([e.enabled, e.selected, e.value]))
      states.set(key, values)
      const rows = groups.get(key) ?? []
      rows.push(item)
      groups.set(key, rows)
    }
    const weight = score(item, label, q)
    if (weight) matches.push({ item, score: weight, key })
  }
  for (const line of input.tree?.split('\n') ?? []) {
    // Unnumbered text has no execution target. Report its presence without creating one.
    if (/^\s*- AXAlert\b/.test(line) || (/^\s*- AX(?:StaticText|Heading)\b/.test(line) && risk.test(line))) {
      warnings.push(line.trim())
    }
  }
  overlays.sort()
  warnings.sort()
  if (different(overlays, prior?.overlays ?? [])) changes.add(overlays.length ? 'overlay-present' : 'overlay-not-seen')
  if (prior && different(warnings, prior.warnings)) changes.add('warning-changed')
  for (const [key, values] of states) {
    values.sort()
    const before = prior?.states.get(key)
    if (before && different(values, before)) {
      changes.add('state-changed')
      for (const item of groups.get(key)!) protectedItems.add(item)
    } else if (prior && !before) {
      changes.add('new-control')
      for (const item of groups.get(key)!) protectedItems.add(item)
    }
  }
  if (prior && [...prior.states.keys()].some(k => !states.has(k))) changes.add('control-not-seen')

  matches.sort((a, b) => b.score - a.score || a.item.rank - b.item.rank)
  const chosen = new Set(matches.slice(0, limit).map(m => m.key))
  const candidates = matches.filter(m => chosen.has(m.key)).map(m => m.item)
  const local = limit ? nearby(input, q, candidates) : []
  const protectedRows = [...protectedItems]
  return {
    candidates, local, protectedRows,
    combined: [...new Set([...protectedRows, ...candidates, ...local])],
    ambiguous: candidates.length > chosen.size,
    changes: [...changes],
    baseline: { scope: input.scope, states, overlays, warnings },
  }
}
