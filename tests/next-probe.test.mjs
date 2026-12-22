import assert from 'node:assert/strict'
import { test } from 'node:test'
import { Context } from '@deepseek-ai/cordis'
import { observe } from './next-probe/index.mjs'
import { baseline } from './next-probe/report.mjs'

test('correlate public stream frames and nested NEXT calls without recording contents', async () => {
  const ctx = new Context()
  const agent = { session: {} }
  const reports = []
  let clock = 0
  observe(ctx, r => reports.push(r), () => clock)
  const frame = data => ctx.emit('agent/assistant-stream', {
    agent, frame: { attemptId: 'private-attempt', ...data },
  })
  ctx.emit('session/event', agent.session, { type: 'turn/start' })
  frame({ type: 'start', step: 1 })
  for (clock of [10, 25]) {
    frame({ type: 'chunk', chunk: { type: 'reasoning-delta', index: 0, text: 'private' } })
  }
  clock = 30
  frame({ type: 'chunk', chunk: {
    type: 'tool-call-delta', index: 1, id: 'private-root', argumentsDelta: 'private',
  } })
  frame({ type: 'end', outcome: { kind: 'committed', eventType: 'assistant/message' } })
  const exec = { agent, callId: 'private-id', rootCallId: 'private-root',
    name: 'cua_driver_native__list_apps', arguments: { secret: 'private' } }
  const result = { isError: false, content: 'private' }
  await ctx.waterfall('tools/pre-execute', exec, async () => 'allow')
  clock = 34
  assert.equal(await ctx.waterfall('tools/execute', exec, async () => {
    clock = 51
    return result
  }), result)
  clock = 53
  ctx.emit('tools/result', exec, result)
  ctx.emit('session/event', agent.session, { type: 'turn/end' })
  assert.doesNotMatch(JSON.stringify(reports), /private/)
  assert.equal(reports[0].calls[0].root, '1:1')
  assert.equal(reports[0].calls[0].nested, true)
  const summary = baseline(reports)
  assert.equal(summary.firstReasoningMs.p50, 10)
  assert.equal(summary.reasoningWindowMs.p50, 15)
  const tool = summary.tools['next/cua_driver_native__list_apps']
  assert.equal(tool.requestToDispatchMs.p50, 4)
  assert.deepEqual([tool.preMs.p50, tool.dispatchMs.p50, tool.postMs.p50], [4, 17, 2])
})

test('separate sessions; do not treat a rejected call or absent reasoning as zero latency', async () => {
  const ctx = new Context()
  const reports = []
  observe(ctx, r => reports.push(r))
  const agent = { session: {} }
  const other = { session: {} }
  for (const a of [agent, other]) ctx.emit('session/event', a.session, { type: 'turn/start' })
  const exec = { agent, callId: 'x', name: 'cua_run_code' }
  assert.equal(await ctx.waterfall('tools/pre-execute', exec, async () => 'deny'), 'deny')
  ctx.emit('tools/result', exec, { isError: true })
  ctx.emit('tools/result', { agent: other, name: 'bash' }, { isError: false })
  for (const a of [other, agent]) ctx.emit('session/event', a.session, { type: 'turn/end' })
  assert.equal(reports.length, 1)
  const summary = baseline(reports)
  assert.equal(summary.firstReasoningMs, null)
  const tool = summary.tools['official/cua_run_code']
  assert.equal(tool.noDispatch, 1)
  assert.equal(tool.failed, 1)
  assert.equal(tool.dispatchMs, null)
})

test('v2: latest usage, anonymous session reuse, error markers and attachment sizes', async () => {
  const ctx = new Context()
  const reports = []
  const agent = { session: {} }
  let clock = 0
  observe(ctx, row => reports.push(row), () => clock)
  ctx.emit('session/event', agent.session, { type: 'turn/start' })
  const frame = data => ctx.emit('agent/assistant-stream', {
    agent, frame: { attemptId: 'secret', ...data },
  })
  frame({ type: 'start', step: 1 })
  clock = 3
  frame({ type: 'chunk', chunk: { type: 'block-start', index: 0, blockType: 'text' } })
  clock = 7
  for (const outputTokens of [6, 10]) {
    frame({ type: 'chunk', chunk: { type: 'usage', usage: {
      inputTokens: 20, cacheReadTokens: 15, outputTokens, reasoningTokens: 0, vendor: 'secret',
    } } })
  }
  frame({ type: 'end', outcome: { kind: 'committed', eventType: 'assistant/message' } })
  async function run(tool, args, outcome) {
    const exec = { agent, name: `cua_driver_native__${tool}`, arguments: args, callId: 'secret' }
    await ctx.waterfall('tools/execute', exec, async () => {
      clock += 8
      return outcome
    })
    ctx.emit('tools/result', exec, outcome)
  }
  await run('start_session', {}, {
    isError: false, value: { structuredContent: { session_id: 'secret' } },
  })
  await run('list_apps', { _session_id: 'secret' }, {
    isError: true, error: { info: { code: 'MCP_TOOL_ERROR' }, message: 'secret session_required' },
  })
  await run('list_apps', { sessionId: 'secret2' }, {
    isError: false, content: [
      { type: 'text', text: '中文' },
      { type: 'image', attachment: { bytes: 1024, width: 32, height: 48, attachmentId: 'secret' } },
    ],
  })
  ctx.emit('session/event', agent.session, { type: 'turn/end' })
  const [start, failure, success] = reports[0].calls
  assert.match(start.startedSession, /^[0-9a-f]{16}$/)
  assert.equal(start.startedSession, failure.session)
  assert.notEqual(success.session, failure.session)
  assert.deepEqual(success.images, [{ bytes: 1024, width: 32, height: 48 }])
  assert.doesNotMatch(JSON.stringify(reports), /secret|中文/)
  const summary = baseline(reports)
  assert.equal(summary.firstEventMs.p50, 3)
  assert.deepEqual(summary.usage.outputTokens, { n: 1, sum: 10 })
  assert.equal(summary.usage.reasoningTokens.sum, 0)
  assert.equal(summary.usage.cacheReadTokens.sum, 15)
  assert.equal(summary.usage.cacheWriteTokens, undefined)
  const tool = summary.tools['next/cua_driver_native__list_apps']
  assert.equal(tool.firstObservedMs, null)
  assert.equal(tool.repeatMs.n, 1)
  assert.equal(tool.failedDispatchMs.p50, 8)
  assert.equal(tool.errors.MCP_TOOL_ERROR, 1)
  assert.equal(tool.driverHints.session_required, 1)
  assert.equal(tool.textBytes.p50, 6)
  assert.equal(tool.imageBytes.p50, 1024)
})

test('v1 overlapping scopes count wall time once and do not invent v2 samples', () => {
  const call = { provider: 'official', tool: 'cua', failed: false, result: 22 }
  const summary = baseline([{ durationMs: 30, attempts: [], calls: [
    { ...call, dispatch: 1, settled: 16 },
    { ...call, dispatch: 8, settled: 12 },
    { ...call, dispatch: 12, settled: 21 },
  ] }])
  assert.equal(summary.busyMs.p50, 20)
  assert.equal(summary.overlapMs.p50, 8)
  assert.equal(summary.peakInFlight, 2)
  assert.equal(summary.tools['official/cua'].repeatMs, null)
  assert.equal(summary.firstEventMs, null)
})
