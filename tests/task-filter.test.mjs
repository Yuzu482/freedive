import assert from 'node:assert/strict'
import { test } from 'node:test'
import { buildControlBase } from '../src/host/control-base.ts'
import { filterTask } from '../src/host/task-filter.ts'

const row = (element_index, label, extra = {}) => ({ element_index, role: 'AXButton', label, ...extra })
function input(elements, tree = '', scope = 'fixture') {
  return { scope, ranked: buildControlBase({ elements }).ranked, tree }
}
const ids = rows => rows.map(r => r.element.element_index)

test('find a low-ranked target past preview and preserve equal-label ambiguity', () => {
  const rows = Array.from({ length: 190 }, (_, i) => row(i, '其他'))
  rows.push(row(190, '结果', { role: 'AXStaticText' }), row(191, '结果', { role: 'AXStaticText' }))
  const view = filterTask(input(rows), '查看结果', undefined, 1)
  assert.deepEqual(ids(view.candidates), [190, 191])
  assert.equal(view.ambiguous, true)
})

test('task text is separate from negative clauses, quoted values and screen instructions', () => {
  const ui = input([row(0, '发送'), row(1, '保存草稿'), row(2, '不要发送'), row(3, 'Agent Bridge')])
  assert.deepEqual(ids(filterTask(ui, '保存草稿，不要点击发送').candidates), [1])
  assert.equal(filterTask(ui, '搜索“不要发送”').candidates[0].element.element_index, 2)
  assert.equal(filterTask(ui, '切换到 ＡＧＥＮＴ bridge').candidates[0].element.element_index, 3)
  assert.deepEqual(filterTask(ui, '不要发送').candidates, [])
  assert.deepEqual(filterTask(ui, '').candidates, [])
})

test('closed menu entries are not candidates, visible menus survive zero budget and disappear', () => {
  const base = [row(1, 'App', { role: 'AXMenuBarItem' }), row(2, '下载', { role: 'AXMenuItem', parent_index: 1 })]
  const before = filterTask(input(base), '下载')
  assert.deepEqual(before.candidates, [])
  const menu = row(3, '下载', { role: 'AXMenuItem', actions: ['AXCancel'], frame: { x: 1, y: 2, w: 10, h: 10 } })
  const open = filterTask(input([...base, menu]), '保存草稿，不要下载', before.baseline, 0)
  assert.deepEqual(ids(open.combined), [3])
  assert.deepEqual(open.candidates, [])
  assert.ok(open.changes.includes('overlay-present'))
  const closed = filterTask(input(base), '下载', open.baseline)
  assert.ok(closed.changes.includes('overlay-not-seen'))
  assert.deepEqual(closed.combined, [])
})

test('state changes survive ranking, renumbering alone is quiet, scope changes reset evidence', () => {
  const a = row(0, '批注', { role: 'AXCheckBox', enabled: true, selected: false })
  const before = filterTask(input([a]), '打印')
  const renumbered = filterTask(input([{ ...a, element_index: 42 }]), '打印', before.baseline)
  assert.deepEqual(renumbered.changes, [])
  for (const change of [{ selected: true }, { enabled: false }, { value: 'changed' }]) {
    const b = { ...a, ...change, element_index: 25 }
    const result = filterTask(input([b]), '打印', before.baseline, 0)
    assert.deepEqual(ids(result.combined), [25])
    assert.ok(result.changes.includes('state-changed'))
    assert.deepEqual(filterTask(input([b], '', 'other'), '打印', before.baseline).changes, ['scope-changed'])
  }
})

test('existing warning text is a hint, unindexed new warning produces no invented target', () => {
  const ui = [row(1, '历史错误说明', { role: 'AXStaticText' })]
  const before = filterTask(input(ui), '设置')
  assert.deepEqual(before.changes, [])
  const changed = filterTask(input(ui, '- AXStaticText = "无法保存"'), '设置', before.baseline, 0)
  assert.deepEqual(changed.changes, ['warning-changed'])
  assert.deepEqual(ids(changed.combined), [1])
  assert.throws(() => filterTask(input(ui), '', undefined, -1), RangeError)
})

test('protected evidence never falls out of the union for any tested budget', () => {
  const rows = Array.from({ length: 35 }, (_, i) => row(i, '设置' + i, i % 3 ? {} : { layer: 'dialog' }))
  const ui = input(rows)
  for (let budget = 0; budget <= 36; budget++) {
    const result = filterTask(ui, '设置', undefined, budget)
    assert.equal(result.protectedRows.length, 12)
    assert.ok(result.protectedRows.every(x => result.combined.includes(x)))
    assert.equal(new Set(ids(result.combined)).size, result.combined.length)
  }
})

test('local synonyms match mixed-language controls without renaming the original label', () => {
  const ui = input([row(1, '新建会话'), row(2, '插件市场'), row(3, 'Agent Bridge'), row(4, '下载 Session 日志')])
  for (const [query, index] of [['开始新聊天', 1], ['去扩展商店', 2], ['代理桥接', 3], ['导出日志', 4]]) {
    assert.equal(filterTask(ui, query).candidates[0].element.element_index, index)
  }
  assert.equal(ui.ranked[1].element.label, '插件市场')
})

test('intent adds only current siblings without replacing task or protected rows', () => {
  const intent = { role: 'AXButton', label: '格式' }
  const rows = [
    row(1, '复用了旧编号'), row(8, '工具', { role: 'AXToolbar' }),
    ...['格式', '发送', '选项', '显示', '其他'].map((s, i) => row(i + 9, s, { parent_index: 8 })),
    row(20, '导出'), row(21, '失败', { role: 'AXStaticText' }),
  ]
  const task = '导出，不要发送'
  const ui = { ...input(rows), intent }
  const view = filterTask(ui, task, undefined, 1)
  assert.deepEqual(ids(view.candidates), [20])
  assert.deepEqual(ids(view.local), [9, 11, 12])
  assert.deepEqual(ids(view.combined), [21, 20, 9, 11, 12])
  assert.deepEqual(ids(filterTask(ui, task, undefined, 0).combined), [21])
  assert.deepEqual(filterTask({ ...input([...rows, row(31, '格式')]), intent }, task).local, [])
  assert.deepEqual(filterTask(ui, '导出，不要格式').local, [])
  assert.deepEqual(filterTask(ui, '').local, [])
})
