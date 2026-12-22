// No network, DSH process, user observations or model calls.
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { existsSync, readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { buildControlBase } from '../src/host/control-base.ts'
import { canCarry, sameVersion } from '../src/host/next-observer.ts'
import { filterTask } from '../src/host/task-filter.ts'

const cwd = fileURLToPath(new URL('.', import.meta.url))
const version = readFileSync(cwd + 'lean-toolchain', 'utf8').trim().split(':v')[1]
const local = cwd + '../.build/lean-' + version + '-darwin_aarch64/bin/lean'
const lean = process.env.LEAN_BIN || (existsSync(local) ? local : 'lean')
function run(args, input = '') {
  const result = spawnSync(lean, args, { cwd, input, encoding: 'utf8', maxBuffer: 32 << 20 })
  if (result.error) throw result.error
  if (result.status !== 0) throw Error(result.stderr + result.stdout.slice(0, 4000))
  return result.stdout.trim()
}
const banner = run(['--version'])
assert.ok(banner.includes('version ' + version + ','), banner)
console.log(banner)
const args = ['-DwarningAsError=true', 'TaskFilter.lean']
const audit = run(args)
const reports = audit.split('\n')
assert.equal(reports.length, 19)
for (const report of reports) {
  const deps = report.match(/depends on axioms: \[(.*)\]$/)
  assert.ok(deps, report)
  for (const axiom of deps[1].split(', ')) {
    assert.ok(['propext', 'Classical.choice', 'Quot.sound'].includes(axiom), report)
  }
}
console.log('Lean proofs checked, ' + reports.length + ' axiom reports passed')

// Synthetic vocabulary only. Derive the reference inputs independently of
// filterTask's baseline, including which rows are tracked and which are risky.
const riskTokens = ['错误', '失败', '无法保存', '确认删除', 'permission denied']
function frame({ scope, ranked, tree }) {
  return {
    scope,
    unnumbered: tree ? [tree.trim()] : [],
    rows: ranked.map(({ element: e, kind, layer, overlayHint, inactiveMenu, rank }) => {
      const label = e.label.normalize('NFKC').trim().toLowerCase().split(/\s+/u).join(' ')
      const key = JSON.stringify([e.role, label, layer, overlayHint])
      const tracked = kind !== 'content' || typeof e.selected === 'boolean' || typeof e.enabled === 'boolean'
      const risky = e.role === 'AXAlert' || riskTokens.some(t => label.includes(t) || e.value === t)
      return {
        id: rank, key, overlay: !!(layer || overlayHint),
        state: !inactiveMenu && tracked ? JSON.stringify([e.enabled, e.selected, e.value]) : null,
        warning: !inactiveMenu && risky ? JSON.stringify([key, e.value]) : null,
      }
    }),
  }
}
const row = (label = '保存', extra = {}) => ({ role: 'AXButton', label, ...extra })
function ui(rows, scope = 'a', tree = '', offset = 0) {
  const elements = rows.map((r, i) => ({ element_index: i + offset, ...r }))
  return { scope, tree, ranked: buildControlBase({ elements }).ranked }
}
const ids = rows => rows.map(r => r.rank).sort((a, b) => a - b)
const cases = []
const expected = []
const signals = new Set()
const source = { revision: 3, frame: 2, scope: 'a', snapshot: 'one' }
function check(before, now, task = '保存', limit = 0, dest = source, extra = []) {
  const old = before && filterTask(before, '其他').baseline
  const carry = canCarry(source, dest)
  const intent = carry && extra.length ? { role: 'AXButton', label: '格式' } : undefined
  const actual = filterTask({ ...now, intent }, task, old, limit)
  const scenario = { source, dest, extra, old: before ? frame(before) : null, now: frame(now), candidates: ids(actual.candidates) }
  cases.push(JSON.stringify(scenario))
  expected.push({ current: sameVersion(source, dest), carry, saved: ids(actual.protectedRows), combined: ids(actual.combined), changes: actual.changes.sort() })
  for (const flag of actual.changes) signals.add(flag)
}

const variants = [
  [], [row()], [row('保存', { enabled: false })], [row('保存', { enabled: true })],
  [row('保存', { selected: true })], [row('保存', { selected: false })],
  [row('保存', { value: '' })], [row('保存', { value: '失败' })],
  [row(), row()], [row(), row('保存', { selected: true })],
  [row('保存', { selected: true }), row()], [row('保存', { layer: 'menu' })],
  [row('保存', { layer: 'dialog' }), row('错误', { role: 'AXStaticText' })],
  [row('确认删除', { role: 'AXAlert' })], [row('说明', { role: 'AXStaticText' })],
  [row('说明', { role: 'AXStaticText', enabled: false })],
  [row('文件', { role: 'AXMenuBarItem' }), row('错误', { role: 'AXMenuItem', parent_index: 0 })],
  [row(' Ａ  B ')], [row('a b')], [row('permission denied'), row('保存')],
]
const frames = [...variants.map(rows => ui(rows)), ui([], 'a', '  - AXHeading = "无法保存"'),
  ui([], 'a', '- AXAlert'), ui([row()], ''), ui([row('不同窗口')], 'b')]
const hint = ui([row('未标注'), row('保存')])
hint.ranked[0] = { ...hint.ranked[0], overlayHint: 'cancel-group' }
frames.push(hint)
for (const before of [undefined, ...frames]) {
  for (const now of frames) {
    check(before, now, '不要保存', 0)
    check(before, now, '保存', 1)
    check(before, now, '保存 错误', 5)
  }
}
for (const rows of variants) check(ui(rows), ui(rows, 'a', '', 100))
assert.equal(signals.size, 7)
const original = cases.length
for (const revision of [2, 3, 4]) for (const frame of [1, 2, 3, 4]) {
  for (const scope of ['a', 'b']) for (const snapshot of ['one', 'two']) {
    const now = ui([row('保存'), row('格式'), row('错误')], scope)
    check(now, now, '保存', 1, { revision, frame, scope, snapshot }, [2])
  }
}
const lines = run(['-DwarningAsError=true', '--run', 'TaskFilter.lean'], cases.join('\n') + '\n')
  .split('\n').filter(line => line.startsWith('{'))
assert.equal(lines.length, cases.length)
for (const [i, line] of lines.entries()) {
  const result = JSON.parse(line)
  for (const key of ['saved', 'combined']) result[key].sort((a, b) => a - b)
  result.changes.sort()
  assert.deepEqual(result, expected[i], 'Lean/TS mismatch #' + i + ': ' + cases[i])
}
console.log((cases.length - original) + ' version cases included')
console.log(cases.length + ' Lean/TypeScript comparisons passed, ' + signals.size + ' change flags covered')
