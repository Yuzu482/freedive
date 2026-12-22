import assert from 'node:assert/strict'
import { test } from 'node:test'
import { buildControlBase } from '../src/host/control-base.ts'

const row = (element_index, role, extra = {}) => ({ element_index, role, ...extra })
const frame = (x, y) => ({ x, y, w: 10, h: 10 })
const ids = items => items.map(item => item.element.element_index)

test('all six Freefall priority groups precede geometric ordering', () => {
  const elements = [
    row(0, 'AXStaticText'),
    row(1, 'AXRow', { enabled: false }),
    row(2, 'AXTextArea'),
    row(3, 'AXImage', { layer: 'popover' }),
    row(4, 'AXMenuItem', { layer: 'menu', enabled: false }),
    row(5, 'AXButton', { layer: 'sheet', enabled: true }),
  ]
  const { ranked, byIndex } = buildControlBase({ elements })
  assert.deepEqual(ids(ranked), [5, 4, 3, 2, 1, 0])
  assert.deepEqual(ranked.map(x => x.kind), ['control', 'disabled', 'content', 'control', 'disabled', 'content'])
  assert.equal(byIndex.get(2).element.enabled, undefined)
})

test('eight-unit reading bands, stable ties, missing geometry and NEXT-specific actions', () => {
  const elements = Object.freeze([
    row(3, 'AXButton'),
    row(5, 'AXButton', { frame: frame(0, 8) }),
    row(7, 'AXButton', { frame: frame(60, 0) }),
    row(1, 'AXButton', { frame: frame(60, 1) }),
    row(2, 'AXCustom', { frame: frame(50, 7), actions: ['AXPress'] }),
    row(0, 'AXCell', { frame: frame(NaN, 0) }),
  ])
  assert.deepEqual(ids(buildControlBase({ elements }).ranked), [2, 7, 1, 5, 3, 0])
})

test('parent index zero, nearest layer, out-of-order rows and incomplete chains', () => {
  const elements = [
    row(5, 'AXButton', { parent_index: 4 }),
    row(3, 'AXButton', { parent_index: 0 }),
    row(4, 'AXMenu', { parent_index: 0 }),
    row(0, 'AXWindow', { subrole: 'AXApplicationAlertDialog' }),
    row(6, 'AXButton', { parent_index: 7 }),
    row(7, 'AXGroup', { parent_index: 6 }),
    row(8, 'AXButton', { parent_index: 99 }),
  ]
  const { byIndex } = buildControlBase({ elements })
  assert.equal(byIndex.get(5).layer, 'menu')
  assert.equal(byIndex.get(3).layer, 'dialog')
  for (const id of [6, 7, 8]) assert.equal(byIndex.get(id).layer, undefined)
})

test('unindexed NEXT layers provide hints only for unique matching rows', () => {
  const tree_markdown = [
    '- AXWindow',
    '  - AXSheet',
    '    - AXGroup',
    '      - [9] AXButton "取消"',
    '    - [8] AXButton',
    '    - [7] AXLink',
    '    - [6] AXButton',
    '  - [8] AXButton',
    '  - [0] AXButton "取消"',
  ].join('\n')
  const elements = [0, 7, 8, 9].map(i => row(i, 'AXButton'))
  const { ranked, byIndex } = buildControlBase({ elements, tree_markdown })
  assert.deepEqual(ids(ranked), [9, 0, 7, 8])
  assert.equal(byIndex.get(9).layer, 'sheet')
  assert.equal(byIndex.has(6), false)
})

test('preview cap never drops low-priority rows or replaces original references', () => {
  const target = Object.freeze(row(0, 'AXStaticText', { label: '结果', element_token: 'fixture' }))
  const elements = [target, ...Array.from({ length: 1999 }, (_, i) => row(i + 1, 'AXButton'))]
  const { ranked, preview, byIndex, previewTruncated } = buildControlBase({ elements })
  assert.equal(preview.length, 150)
  assert.equal(previewTruncated, true)
  assert.equal(ranked.length, 2000)
  assert.equal(byIndex.get(0).rank, 2000)
  assert.equal(byIndex.get(0).element, target)
  assert.equal(buildControlBase({ elements: [target] }, 0).preview.length, 0)
  assert.equal(buildControlBase({ elements: [] }).previewTruncated, false)
})

test('reject ambiguous identifiers and invalid preview limits', () => {
  const a = row(0, 'AXButton')
  assert.throws(() => buildControlBase({ elements: [a, a] }), /duplicate/)
  assert.throws(() => buildControlBase({ elements: [row(-1, 'AXButton')] }), /Invalid/)
  assert.throws(() => buildControlBase({ elements: [] }, -1), RangeError)
})

const scope = 'fixture/window-1/full'
const previous = { scope, elements: [row(66, 'AXPopUpButton')] }
const opened = { previous, openerIndex: 66 }
const anonymousMenu = [
  row(542, 'AXGroup'),
  row(543, 'AXUnknown', { parent_index: 542 }),
  row(544, 'AXUnknown', { parent_index: 542 }),
]

test('DSH view picker survives the preview cap even after the opener was renumbered', () => {
  const background = Array.from({ length: 542 }, (_, i) => row(i, i === 67 ? 'AXPopUpButton' : 'AXButton'))
  const observation = { scope, elements: [...background, ...anonymousMenu] }
  const { preview, byIndex } = buildControlBase(observation, 2, opened)
  assert.deepEqual(ids(preview), [543, 544])
  assert.equal(byIndex.get(542).rank, 3)
  for (const item of preview) {
    assert.equal(item.overlayHint, 'new-menu-group')
    assert.equal(item.kind, 'content')
    assert.equal(item.layer, undefined)
  }
  assert.equal(byIndex.get(67).overlayHint, undefined)
  assert.equal(buildControlBase(previous).ranked[0].overlayHint, undefined)
})

test('Cancel is a local hint, inherited by descendants, below explicit layers', () => {
  for (const extra of [{ secondaryActions: ['Cancel'] }, { actions: ['AXCancel'] }]) {
    const elements = [
      row(0, 'AXToggleButton'),
      row(1, 'AXStaticText', { layer: 'dialog' }),
      row(2, 'AXStaticText', { parent_index: 543 }),
      ...anonymousMenu.slice(1),
      row(542, 'AXGroup', extra),
    ]
    const { ranked, byIndex } = buildControlBase({ elements })
    assert.equal(ranked[0].layer, 'dialog')
    assert.equal(byIndex.get(2).overlayHint, 'cancel-group')
    assert.equal(byIndex.get(542).kind, 'content')
    assert.equal(ranked.at(-1).kind, 'control')
    assert.equal(ranked.at(-1).element.element_index, 0)
  }
})

test('no weak promotion across scopes, missing triggers or disabled openers', () => {
  const observation = { scope, elements: anonymousMenu }
  for (const transition of [
    undefined,
    { previous, openerIndex: 67 },
    { ...opened, previous: { ...previous, scope: 'other' } },
    { ...opened, previous: { scope, elements: [row(66, 'AXButton')] } },
    { ...opened, previous: { scope, elements: [row(66, 'AXMenuButton', { enabled: false })] } },
  ]) {
    assert.ok(buildControlBase(observation, 150, transition).ranked.every(x => !x.overlayHint))
  }
})

test('ignore tooltips, list refreshes, duplicate groups and text claiming Cancel', () => {
  const other = [row(0, 'AXGroup'), row(1, 'AXUnknown', { parent_index: 0 }), row(2, 'AXUnknown', { parent_index: 0 })]
  for (const elements of [
    [row(0, 'AXGroup', { label: 'Cancel' }), row(1, 'AXStaticText', { parent_index: 0 })],
    [row(0, 'AXGroup'), row(1, 'AXRow', { parent_index: 0 }), row(2, 'AXRow', { parent_index: 0 })],
    [...other, ...anonymousMenu],
  ]) {
    assert.ok(buildControlBase({ scope, elements }, 150, opened).ranked.every(x => !x.overlayHint))
  }
  const refreshed = { scope, elements: [...anonymousMenu, row(545, 'AXUnknown', { parent_index: 542 })] }
  const transition = { ...opened, previous: { scope, elements: [...previous.elements, ...other] } }
  assert.ok(buildControlBase(refreshed, 150, transition).ranked.every(x => !x.overlayHint))
})
