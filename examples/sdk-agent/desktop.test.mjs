// Exercise the installed SDK's public desktop contract without starting a
// native process. Only this fixture simulates user decisions and UI effects.
import assert from 'node:assert/strict'
import test from 'node:test'
import {createDesktopKernel, openDesktop} from '@freedive/core/desktop'
import {demo} from './desktop.mjs'

test('both model streams see only public choices and a truncated review never reaches the device', async () => {
  for (const truncateReview of [false,true]) {
    const {outcome,prompts,events,filled} = await demo({truncateReview})
    assert.equal(filled,!truncateReview)
    assert.equal(outcome.dispatched,Number(!truncateReview))
    assert.equal(outcome.verified,Number(!truncateReview))
    assert.equal(outcome.status === 'done', !truncateReview)
    for (const name of ['select','review']) {
      assert.equal(prompts.filter(v => v.model === name).length,truncateReview ? 1 : 2)
    }
    assert.doesNotMatch(JSON.stringify({prompts,events}), /local-only|privateRef|Local worksheet/)
  }
})

const pid = 42
const secret = 'local-only-水蓝'
const grid = {action:'check', label:'Grid', checked:true}
const note = {action:'fill', label:'Note', value:secret}
const apply = {action:'press', label:'Apply', expect:{label:'Applied', checked:true}}
const allowed = q => ({id:q.id, outcome:'allowed-once'})

async function fixture(t, actions = [grid]) {
  const box = (ref, label) => ({ref, role:'check', label, enabled:true, checked:false})
  const state = {
    grid:box('701', 'Grid'),
    note:{ref:'702', role:'text', label:'Note', enabled:true, value:''},
    apply:{ref:'703', role:'button', label:'Apply', enabled:true},
    indicator:box('704', 'Applied'),
    other:box('705', 'Private control'),
  }
  const calls = [], events = [], views = [], questions = [], bad = []
  let revision = 0
  const app = {
    controls:Object.values(state), panel:false, permitted:true,
    effect(target, command) {
      if (command.action === 'check') target.checked = command.checked
      if (command.action === 'fill') target.value = command.value
      if (command.action === 'press') state.indicator.checked = true
      // Position is not an identity. The same logical targets move between steps.
      app.controls.reverse()
    },
    approve:allowed,
  }
  const transport = {
    async request(message) {
      const command = JSON.parse(JSON.stringify(message))
      calls.push(command)
      const {id, op, window} = command
      // Both native helpers reject extra fields, including local policy data.
      const fields = op === 'list' ? 3 : op === 'read' ? 4 : command.action === 'press' ? 7 : 8
      if (!Number.isSafeInteger(id) || id <= 0 || Object.keys(command).length !== fields) bad.push('schema')
      if (command.pid !== pid || (op !== 'list' && window !== '1')) bad.push('scope')
      if (op === 'list') return {id, ok:true, windows:[
        {window:'1', title:'Private window'}, {window:'2', title:'Private window'},
      ]}
      if (op === 'read') {
        const read = {id, ok:true, revision:++revision, panel:app.panel, controls:structuredClone(app.controls)}
        return app.read ? app.read(read) : read
      }
      const target = app.controls.find(c => c.ref === command.ref)
      if (op !== 'write' || command.revision !== revision || !target || !target.enabled || app.panel) {
        bad.push('binding')
        return {id, ok:false, error:'stale'}
      }
      if (app.refuse) return {id, ok:false, error:'stale'}
      app.effect(target, command)
      return {id:app.wrongReceipt ? id + 1 : id, ok:true, delivered:true}
    },
    close() {},
  }

  const session = await openDesktop({pid, transport})
  const options = {
    session, window:'1', actions:structuredClone(actions), authorize:() => app.permitted,
    async model(view) {
      views.push(view)
      const next = actions[view.history.length]
      if (!next) return 'done'
      const index = view.choices.findIndex(choice => choice.includes(next.label))
      return index < 0 ? 'blocked' : '1:' + (index + 1)
    },
    async approve(q, signal) {
      questions.push(q)
      return app.approve(q, signal)
    },
    audit(event) {
      events.push(event)
      if (app.audit) return app.audit(event)
    },
  }
  const kernel = createDesktopKernel(options)
  t.after(async () => {
    await kernel.close()
    await session.close()
    // A driver exception can be translated into a kernel status. Assert the
    // wire contract here so a rejected test cannot mask malformed requests.
    assert.deepEqual(bad, [])
    assert.equal(new Set(calls.map(c => c.id)).size, calls.length)
    assert.doesNotMatch(JSON.stringify(views), /local-only|Private window|Private control|"ref"|"701"/)
    assert.doesNotMatch(JSON.stringify(events), /local-only|Private window|Private control|Grid|Note|Apply/)
  })
  return {app, state, kernel, calls, views, questions, events, writes:() => calls.filter(c => c.op === 'write')}
}

test('a pinned window survives reordering and independently verifies each of three effects', async t => {
  const {kernel, state, events, questions, views, writes} = await fixture(t, [grid, note, apply])
  const outcome = await kernel.submit('Prepare the document')
  assert.equal(outcome.status, 'done')
  assert.deepEqual([outcome.dispatched, outcome.receipts, outcome.verified], [3, 3, 3])
  assert.deepEqual(writes().map(w => [w.action, w.ref]), [['check','701'], ['fill','702'], ['press','703']])
  assert.equal(writes()[0].checked, true)
  assert.equal(writes()[1].value, secret)
  assert.deepEqual([state.grid.checked, state.note.value, state.indicator.checked], [true, secret, true])
  assert.deepEqual(views.map(v => v.history.length), [0, 1, 2, 3])
  assert.deepEqual(questions.map(q => q.kind), ['action','action','action','done'])
  assert.ok(questions[1].detail.includes(secret))
  for (const question of questions.slice(0, 3)) {
    assert.deepEqual(events.filter(e => e.id === question.id).map(e => e.phase),
      ['asked', 'allowed', 'released', 'dispatch', 'receipt', 'verified'])
  }
})

test('denying the second action preserves the first readback and sends no draft to the driver', async t => {
  const {app, kernel, calls, events, writes} = await fixture(t, [grid, note])
  app.approve = q => q.step === 1 ? allowed(q) : {id:q.id, outcome:'rejected'}
  const outcome = await kernel.submit('Prepare the document')
  assert.equal(outcome.status, 'denied')
  assert.equal(outcome.verified, 1)
  assert.deepEqual(writes().map(w => w.action), ['check'])
  assert.ok(events.some(e => e.phase === 'rejected'))
  assert.doesNotMatch(JSON.stringify(calls), /local-only/)
})

test('a revoked grant or failed audit prevents even an approved write', async t => {
  for (const mode of ['revoked', 'audit']) {
    const {app, kernel, questions, writes} = await fixture(t)
    if (mode === 'revoked') app.approve = q => { app.permitted = false; return allowed(q) }
    else app.audit = event => event.phase !== 'dispatch'
    const outcome = await kernel.submit('Enable the grid')
    assert.equal(questions.length, 1)
    assert.equal(outcome.dispatched, 0)
    assert.equal(writes().length, 0)
  }
})

test('a missing grant prevents native reads and model disclosure', async t => {
  const {app, kernel, calls, views, questions} = await fixture(t)
  app.permitted = false
  await kernel.submit('Enable the grid')
  assert.ok(calls.every(c => c.op === 'list'))
  assert.deepEqual(views, [])
  assert.deepEqual(questions, [])
})

test('replacement withdraws a pending decision even for the same control in the same window', async t => {
  const {app, kernel, questions, writes} = await fixture(t)
  const waiting = Promise.withResolvers(), late = Promise.withResolvers()
  app.approve = (q, signal) => {
    if (q.goal !== 'Original request') return {id:q.id, outcome:'rejected'}
    waiting.resolve(signal)
    return late.promise
  }
  const first = kernel.submit('Original request')
  const signal = await Promise.race([waiting.promise, first.then(() => undefined)])
  assert.ok(signal, 'never asked for approval')
  const second = kernel.replace('Updated request')
  late.resolve(allowed(questions[0]))
  assert.equal((await first).status, 'replaced')
  assert.equal(signal.aborted, true)
  assert.equal((await second).status, 'denied')
  assert.notEqual(questions[0].id, questions[1].id)
  assert.equal(writes().length, 0)
})

test('a pending approval cannot follow a replacement control, ambiguity, disablement or modal panel', async t => {
  for (const change of ['replaced', 'ambiguous', 'disabled', 'panel']) {
    const {app, state, kernel, writes} = await fixture(t)
    let changed = false
    app.approve = q => {
      changed = true
      if (change === 'replaced') state.grid.ref = '706'
      if (change === 'ambiguous') app.controls.push({...state.grid, ref:'706'})
      if (change === 'disabled') state.grid.enabled = false
      if (change === 'panel') app.panel = true
      return allowed(q)
    }
    const result = await kernel.submit('Enable the grid')
    assert.ok(changed, change)
    assert.equal(result.verified, 0, change)
    assert.equal(writes().length, 0, change)
  }
})

test('a field filled by the user during review is never overwritten', async t => {
  const {app, state, kernel, writes} = await fixture(t, [note])
  app.approve = q => { state.note.value = 'user input'; return allowed(q) }
  await kernel.submit('Fill the note')
  assert.equal(state.note.value, 'user input')
  assert.equal(writes().length, 0)
})

test('a stale native rejection or mismatched acknowledgement never triggers a second attempt', async t => {
  for (const mode of ['refuse', 'wrongReceipt']) {
    const {app, kernel, writes, views} = await fixture(t)
    app[mode] = true
    const result = await kernel.submit('Enable the grid')
    assert.equal(result.verified, 0)
    assert.equal(result.receipts, 0)
    assert.equal(writes().length, 1)
    assert.equal(views.length, 1)
  }
})

test('only the expected control value in a fresh read can verify an action', async t => {
  for (const action of [grid, note, apply]) {
    const {app, kernel, state, writes, events} = await fixture(t, [action])
    app.effect = target => {
      state.other.checked = true
      if (target.role === 'text') target.value = 'wrong value'
    }
    const result = await kernel.submit('Prepare the document')
    assert.equal(result.status, 'unverified', action.action)
    assert.equal(result.receipts, 1)
    assert.equal(result.verified, 0)
    assert.equal(writes().length, 1)
    assert.equal(events.some(e => e.phase === 'verified'), false)
  }
})

test('a replayed preflight revision cannot verify a matching postcondition', async t => {
  const {app, kernel, writes} = await fixture(t)
  app.read = snapshot => ({...snapshot, revision:writes().at(-1)?.revision ?? snapshot.revision})
  const outcome = await kernel.submit('Enable the grid')
  assert.equal(writes().length, 1)
  assert.equal(outcome.receipts, 1)
  assert.equal(outcome.verified, 0)
})

test('an already satisfied effect is never offered for a repeat press or toggle', async t => {
  for (const action of [grid, apply]) {
    const {state, kernel, writes, views} = await fixture(t, [action])
    state.grid.checked = state.indicator.checked = true
    await kernel.submit('Prepare the document')
    assert.equal(writes().length, 0)
    assert.ok(views.every(view => view.choices.length === 0))
  }
})
