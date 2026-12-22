import assert from 'node:assert/strict'
import { test } from 'node:test'
import { Context } from '@deepseek-ai/cordis'
import ComputerUseRegistry from '@deepseek-ai/dsh-computer-use'
import { buildControlBase } from '../src/host/control-base.ts'
import { observeNext } from '../src/host/next-observer.ts'

const name = 'cua_driver_native__get_window_state'
const target = { pid: 42, window_id: 13 }
const ax = (element_index, role, parent_index, extra = {}) => ({ element_index, role, parent_index, ...extra })
const snapshot = {
  ...target, snapshot_id: 'fixture', tree_markdown: '- AXWindow\n  - [0] AXWebArea',
  elements: [
    ax(0, 'AXWebArea'),
    ax(1, 'AXStaticText', 0, { actions: ['AXShowMenu', 'AXScrollToVisible'] }),
    ax(2, 'AXMenuItem', 0, { actions: ['AXCancel', 'AXPress'], frame: { x: 7, y: 12, w: 40, h: 12 } }),
    ax(3, 'AXMenuBar'),
    ax(4, 'AXMenuBarItem', 3),
    ax(5, 'AXMenu', 4),
    ax(6, 'AXMenuItem', 5, { actions: ['AXCancel', 'AXPress'] }),
    ax(7, 'AXMenuBarItem'),
    ax(8, 'AXMenu', 7),
    ax(9, 'AXMenuItem', 8, { actions: ['AXCancel', 'AXPress'] }),
  ],
}

async function setup(t) {
  const ctx = new Context()
  const registry = await ctx.plugin(ComputerUseRegistry)
  const release = ctx.computerUse.register('cua-driver-native')
  t.after(async () => { await release(); await registry.dispose() })
  const received = []
  const contexts = []
  const current = observeNext(ctx, 'selected', (value, context) => {
    received.push(buildControlBase(value))
    contexts.push(context)
  })
  const session = { id: 'selected' }
  const abort = new AbortController()
  const exec = { name, definition: { name }, callId: 'c', rootCallId: 'c', agent: { session },
    arguments: target, signal: abort.signal }
  const message = { toolCallId: 'c', content: [{ type: 'text', text: snapshot.tree_markdown }] }
  const event = (type, data, seqs) => ctx.emit('session/event', session, {
    type, seq: 10, data: { turn: 1, step: 1, ...data }, sourceEventSeqs: seqs,
  })
  return {
    ctx, current, received, abort, exec, session, message, release, contexts, event,
    start: () => event('tool/call', { callId: 'c', name }),
    result: (s = snapshot, isError = false) => ctx.emit('tools/result', exec, { isError, value: { structuredContent: s } }),
    commit: (seqs = [10]) => event('tool/result', { message }, seqs),
    end: () => event('step/end'),
  }
}

test('only explicit user messages set the retrieval task, and query and turn boundaries isolate observations', async t => {
  const f = await setup(t)
  const message = (kind, text) => f.event('user/message', { source: { kind }, content: [{ type: 'text', text }] })
  message('user', '查看插件')
  message('runtime-context', '其他内容')
  f.start(); f.result(); f.commit()
  message('user', '查看设置')
  f.exec.arguments = { ...target, query: '设置' }
  f.start(); f.result(); f.commit()
  f.event('turn/end')
  f.start(); f.result(); f.commit()
  assert.deepEqual(f.contexts.map(c => c.task), ['查看插件', '查看设置', ''])
  assert.notEqual(f.contexts[0].scope, f.contexts[1].scope)
})

test('native NEXT direct menu wins over closed menu bar branches only after commit', async t => {
  const f = await setup(t)
  f.start()
  f.result()
  assert.equal(f.received.length, 0)
  f.commit()
  f.commit()
  assert.equal(f.received.length, 1)
  const { ranked, byIndex } = f.received[0]
  assert.equal(byIndex.size, 10)
  assert.equal(byIndex.get(1).kind, 'content')
  assert.deepEqual(ranked.filter(r => r.layer).map(r => r.element.element_index), [2])
  assert.equal(ranked[0].layer, 'menu')
  assert.equal(ranked[0].kind, 'control')
  assert.equal(ranked[0].rank, 1)
  f.start()
  f.result({ ...snapshot, elements: snapshot.elements.filter(e => e.element_index !== 2) })
  f.commit()
  assert.equal(f.received[1].ranked.filter(r => r.layer).length, 0)
})

test('target syntax accepted, lost or mismatched commits ignored', async t => {
  const f = await setup(t)
  f.exec.arguments = { target: { kind: 'window', ...target } }
  f.start(); f.result(); f.commit([11])
  f.start(); f.result(); f.end(); f.commit()
  f.start(); f.result(); f.commit()
  assert.equal(f.received.length, 1)
})

test('separate sessions, nested or remote calls, and malformed results are ignored', async t => {
  const f = await setup(t)
  f.session.id = 'other'
  f.start(); f.result(); f.commit()
  f.session.id = 'selected'
  for (const field of ['parent', 'host']) {
    f.exec[field] = {}
    f.start(); f.result(); f.commit()
    delete f.exec[field]
  }
  for (const change of [{ pid: 7 }, { window_id: 22 }, { elements: [null] },
    { elements: [ax(0, 'AXButton'), ax(0, 'AXButton')] }, { snapshot_id: undefined }]) {
    f.start(); f.result({ ...snapshot, ...change }); f.commit()
  }
  assert.equal(f.received.length, 0)
})

test('errors, redacted content, aborted calls and unloaded provider never publish', async t => {
  const f = await setup(t)
  f.start(); f.result(snapshot, true); f.commit()
  f.message.isError = true
  f.start(); f.result(); f.commit()
  f.message.isError = false
  f.message.content[0].text = 'redacted'
  f.start(); f.result(); f.commit()
  f.message.content[0].text = snapshot.tree_markdown
  f.start(); f.result(); f.abort.abort(); f.commit()
  f.exec.signal = new AbortController().signal
  f.start(); f.result(); await f.release(); f.commit()
  assert.equal(f.received.length, 0)
})

const user = (f, text) => f.event('user/message', { source: { kind: 'user' }, content: [{ type: 'text', text }] })
const frame = (f, id, rows = [ax(1, 'AXButton', 0, { label: '格式' })]) => {
  f.start(); f.result({ ...snapshot, snapshot_id: id, elements: rows }); f.commit()
}
function action(f, args = {}, kind = 'click', finish = true) {
  const name = 'cua_driver_native__' + kind
  f.event('tool/call', { name, callId: 'op' })
  f.ctx.emit('tools/result', { ...f.exec, name, definition: { name }, callId: 'op', rootCallId: 'op',
    arguments: { ...target, snapshot_id: 'a', element_index: 1, ...args } }, { isError: false })
  if (finish) f.event('tool/result', { message: { toolCallId: 'op', content: [] } }, [10])
}

test('only a committed semantic target can bias the very next frame', async t => {
  const f = await setup(t)
  user(f, '导出')
  frame(f, 'a')
  const v = f.contexts[0].version
  assert.ok(f.current(f.session, v))
  assert.ok(!f.current({ ...f.session }, v))
  action(f)
  assert.ok(!f.current(f.session, v))
  f.end()
  frame(f, 'b')
  assert.deepEqual(f.contexts.at(-1).intent, { role: 'AXButton', label: '格式' })
  assert.ok(!f.current(f.session, v))
  frame(f, 'c')
  assert.equal(f.contexts.at(-1).intent, undefined)
  assert.equal(f.contexts.at(-1).version.frame, 3)
})

test('revisions discard in-flight evidence and invalidate both readers including after turn reset', async t => {
  const f = await setup(t)
  user(f, '导出')
  frame(f, 'a')
  const old = f.contexts[0].version
  action(f, {}, 'click', false)
  user(f, '改为预览')
  f.event('tool/result', { message: { toolCallId: 'op', content: [] } }, [10])
  frame(f, 'b')
  assert.equal(f.contexts.at(-1).intent, undefined)
  assert.equal(f.contexts.at(-1).task, '改为预览')
  f.start(); f.result()
  user(f, '暂停')
  f.commit()
  assert.equal(f.received.length, 2)
  f.event('turn/end')
  user(f, '导出')
  frame(f, 'a')
  assert.equal(f.current(f.session, old), false)
  assert.ok(f.contexts.at(-1).version.revision > old.revision)
})

test('scope, snapshot, conflicting selectors, ambiguity, failures and supersession discard intent', async t => {
  const f = await setup(t)
  user(f, '导出')
  for (const run of [
    () => action(f, { pid: 9 }), () => action(f, { window_id: 2 }),
    () => action(f, { element_token: 'other' }), () => action(f, { x: 0 }),
    () => action(f, { snapshot_id: 'stale' }), () => action(f, { element_index: 22 }),
    () => action(f, {}, 'type_text'), () => action(f, {}, 'click', false),
    () => { action(f); action(f, {}, 'scroll') },
    () => { action(f, {}, 'click', false); f.event('tool/result', { message: { toolCallId: 'op', isError: true } }, [10]) },
    () => { action(f); f.exec.arguments = { ...target, query: 'changed' } },
    () => { frame(f, 'a', [1, 2].map(i => ax(i, 'AXButton', 0, { label: '格式' }))); action(f) },
  ]) {
    f.exec.arguments = target
    frame(f, 'a')
    run()
    frame(f, 'b')
    assert.equal(f.contexts.at(-1).intent, undefined)
  }
  frame(f, 'a'); action(f); frame(f, 'a')
  assert.equal(f.contexts.at(-1).intent, undefined)
  action(f, { value: '不要使用该值' }, 'set_value')
  frame(f, 'b')
  assert.deepEqual(f.contexts.at(-1).intent, { role: 'AXButton', label: '格式' })
})

test('plugin readers share one frozen projection and retire it on dispatch or user change', async t => {
  // Resolve the package's NodeNext .js imports to local TS for this source-only test.
  const { registerHooks } = await import('node:module')
  const entry = new URL('../src/index.ts', import.meta.url).href
  const hooks = registerHooks({
    resolve(specifier, context, next) {
      return next(context.parentURL === entry && specifier.startsWith('./host/')
        ? specifier.replace(/\.js$/, '.ts') : specifier, context)
    },
  })
  const { observeTaskViews } = await import(entry).finally(() => hooks.deregister())
  const f = await setup(t)
  const read = observeTaskViews(f.ctx, 'selected')
  user(f, '导出')
  const rows = [
    ax(0, 'AXToolbar'), ax(1, 'AXButton', 0, { label: '格式', element_token: 'private' }),
    ax(2, 'AXButton', 0, { label: '选项' }), ax(3, 'AXButton', 0, { label: '导出' }),
    ax(4, 'AXTextField', 0, { label: '导出路径', value: 'private' }),
  ]
  frame(f, 'a', rows)
  assert.throws(() => read.subscribe(f.session, () => {}), /not enabled/)
  const one = read(f.session)
  const two = read(f.session)
  assert.equal(one.view, two.view)
  assert.ok(one.isCurrent() && two.isCurrent())
  assert.throws(() => { one.view.rows[0].label = '改写' }, TypeError)
  assert.equal(read({ ...f.session }), undefined)
  action(f)
  assert.equal(read(f.session), undefined)
  assert.ok(!one.isCurrent() && !two.isCurrent())
  frame(f, 'b', rows.map(r => ({ ...r, element_index: r.element_index + 10,
    parent_index: r.parent_index === undefined ? undefined : r.parent_index + 10 })))
  const fresh = read(f.session)
  assert.deepEqual(fresh.view.rows.filter(r => r.local).map(r => r.label), ['格式', '选项'])
  assert.ok(fresh.view.rows.some(r => r.relevant && r.label === '导出'))
  assert.doesNotMatch(JSON.stringify(fresh.view), /private|element_index|snapshot_id|导出路径/)
  assert.ok(!one.isCurrent())
  user(f, '改为预览')
  assert.equal(read(f.session), undefined)
  assert.equal(fresh.isCurrent(), false)
})

test('a superseded read cannot roll the published version back', async t => {
  const f = await setup(t)
  user(f, '预览')
  f.start(); f.result()
  f.event('tool/call', { callId: 'later', name })
  f.ctx.emit('tools/result', { ...f.exec, callId: 'later', rootCallId: 'later' }, {
    value: { structuredContent: { ...snapshot, snapshot_id: 'new' } },
  })
  f.event('tool/result', { message: { ...f.message, toolCallId: 'later' } }, [10])
  f.commit()
  assert.deepEqual(f.contexts.map(c => c.version.snapshot), ['new'])
  assert.equal(f.current(f.session, f.contexts[0].version), true)
})
