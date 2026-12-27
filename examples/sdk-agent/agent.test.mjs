import assert from 'node:assert/strict'
import test from 'node:test'
import {editor, runAgent} from './agent.mjs'

test('an external agent selects a public label and confirms the verified result', async () => {
  const {state, events, options} = editor()
  const requests = []
  const model = options.model
  options.model = request => {
    requests.push(request)
    return model(request)
  }
  const outcome = await runAgent(options)
  assert.equal(outcome.status, 'done')
  assert.deepEqual(state, {revision: 2, spacing: 'Double'})
  assert.deepEqual([outcome.dispatched, outcome.receipts, outcome.verified], [1, 1, 1])
  assert.deepEqual(requests[0].choices, ['Single spacing', 'Double spacing'])
  assert.deepEqual(requests[1].history, ['Double spacing'])
  assert.doesNotMatch(JSON.stringify(requests), /document|spacing-Double/)
  assert.deepEqual(events.map(e => e.phase), [
    'started', 'observed', 'asked', 'allowed', 'released', 'dispatch', 'receipt',
    'verified', 'observed', 'asked', 'allowed', 'finished',
  ])
  assert.ok(events.every(e => e.runId === outcome.runId))
  const questions = events.filter(e => e.phase === 'asked')
  assert.notEqual(questions[0].id, questions[1].id)
  assert.ok(events.filter(e => ['dispatch', 'receipt', 'verified'].includes(e.phase))
    .every(e => e.id === questions[0].id))
})

test('a rejected approval never reaches the editor', async () => {
  const {state, events, options} = editor()
  options.approve = async q => ({id: q.id, outcome: 'rejected'})
  const outcome = await runAgent(options)
  assert.equal(outcome.status, 'denied')
  assert.equal(outcome.dispatched, 0)
  assert.equal(state.spacing, 'Normal')
  assert.ok(events.some(e => e.phase === 'rejected'))
})

test('a revision change during review invalidates the approval', async () => {
  const {state, options} = editor()
  options.approve = async q => {
    state.revision++
    return {id: q.id, outcome: 'allowed-once'}
  }
  const outcome = await runAgent(options)
  assert.equal(outcome.status, 'stale')
  assert.equal(outcome.dispatched, 0)
  assert.equal(state.spacing, 'Normal')
})

test('a successful receipt with no actual effect fails independent readback', async () => {
  const {state, options} = editor()
  options.port.dispatch = async op => {
    state.revision++
    return {id: op.id, delivered: true, receipt: {accepted: true}}
  }
  const outcome = await runAgent(options)
  assert.equal(outcome.status, 'unverified')
  assert.deepEqual([outcome.dispatched, outcome.receipts, outcome.verified], [1, 1, 0])
  assert.equal(state.spacing, 'Normal')
})

test('a stale readback cannot certify a delivered operation', async () => {
  const {options} = editor()
  options.port.readback = async op => ({
    id: op.id, scope: op.scope, revision: op.revision, verified: true,
  })
  const outcome = await runAgent(options)
  assert.equal(outcome.status, 'unverified')
  assert.equal(outcome.verified, 0)
})

test('a receipt from another operation never advances history', async () => {
  const {events, options} = editor()
  options.port.dispatch = async () => ({id: 'other', delivered: true, receipt: {accepted: true}})
  const outcome = await runAgent(options)
  assert.equal(outcome.status, 'unverified')
  assert.deepEqual([outcome.receipts, outcome.verified], [0, 0])
  assert.equal(events.some(e => e.phase === 'receipt'), false)
})

test('a failed pre-dispatch audit blocks the write', async () => {
  const {state, options} = editor()
  options.audit = event => event.phase !== 'dispatch'
  const outcome = await runAgent(options)
  assert.equal(outcome.status, 'audit-error')
  assert.equal(outcome.dispatched, 0)
  assert.equal(state.spacing, 'Normal')
})

test('a second provider proposing the other candidate prevents dispatch', async () => {
  const {state, options} = editor()
  options.planner = async () => '1:1'
  const outcome = await runAgent(options)
  assert.equal(outcome.status, 'disagreement')
  assert.equal(outcome.dispatched, 0)
  assert.equal(state.spacing, 'Normal')
})
