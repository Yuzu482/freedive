// A second host uses CommonJS and an asynchronous text provider. Every change
// is confined to an in-memory board. The reviewer is scripted for this test.
const assert = require('node:assert/strict')
const test = require('node:test')
const sdk = require('@freedive/core')

test('CommonJS and ESM share one public SDK entry', async () => {
  assert.equal(sdk.createKernel, (await import('@freedive/core')).createKernel)
  assert.throws(() => require('@freedive/core/dist/kernel.js'), {code: 'ERR_PACKAGE_PATH_NOT_EXPORTED'})
})

test('a streaming agent and independent planner advance a board one verified step at a time', async () => {
  const names = ['Draft', 'Review', 'Ready']
  let stage = 0
  const scope = 'board'
  const events = []
  let owner
  const current = v => v.runId === owner && v.scope === scope && v.revision === stage
  const action = () => ({key: 'move-' + stage, label: 'Move to ' + names[stage + 1],
    detail: 'Move card 7 from ' + names[stage] + ' to ' + names[stage + 1]})
  const bound = op => current(op) && stage < 2 && op.key === action().key && op.detail === action().detail
  const kernel = sdk.createKernel({
    port: {
      async observe({runId}) {
        owner = runId
        return {scope, revision: stage, context: names[stage], candidates: stage < 2 ? [action()] : []}
      },
      current,
      async revalidate(op) { return bound(op) },
      async dispatch(op, signal) {
        signal.throwIfAborted()
        assert.ok(bound(op))
        stage++
        return {id: op.id, delivered: true, receipt: {card: 7}}
      },
      async readback(op, receipt) {
        return {id: op.id, scope, revision: stage,
          verified: receipt.card === 7 && op.runId === owner && op.label === 'Move to ' + names[stage]}
      },
    },
    model: sdk.textModel(async function* (prompt) {
      assert.doesNotMatch(prompt, /card 7|move-\d/)
      const view = JSON.parse(prompt.slice(prompt.indexOf('\n') + 1))
      assert.equal(view.history.length, stage)
      if (view.context === 'Ready') {
        yield 'done'
        return
      }
      yield '1:'
      await Promise.resolve()
      assert.equal(stage, view.history.length)
      yield '1'
    }),
    planner: async request => request.context === 'Ready' ? 'done' : '1:1',
    async approve(q) {
      const valid = q.kind === 'done' ? stage === 2 : q.detail === action().detail
      return {id: q.id, outcome: valid ? 'allowed-once' : 'rejected'}
    },
    audit(event) { events.push(event) },
  })
  try {
    const result = await kernel.submit('Move the draft through review to Ready')
    assert.equal(result.status, 'done')
    assert.deepEqual([stage, result.dispatched, result.receipts, result.verified], [2, 2, 2, 2])
    assert.equal(events.filter(event => event.phase === 'allowed').length, 3)
  } finally {
    await kernel.close()
  }
})
