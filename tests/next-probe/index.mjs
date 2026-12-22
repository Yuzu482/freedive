// Standalone diagnostic bundle. No driver, model, or session history access.
import { appendFile, mkdtemp } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createHmac, randomBytes } from 'node:crypto'

export const name = 'freefall-next-probe'

const errorCodes = new Set([
  'MCP_TOOL_ERROR', 'MCP_INVALID_RESULT', 'CUA_DRIVER_FAILED', 'CUA_DRIVER_INVALID_RESULT',
  'UNKNOWN_TOOL', 'APPROVAL_REJECTED', 'APPROVAL_CANCELLED', 'APPROVAL_UNAVAILABLE',
  'HOST_UNAVAILABLE', 'HOST_UNSUPPORTED', 'TOOL_CONTEXT_UNAVAILABLE',
  'TOOL_TIMEOUT', 'ABORTED', 'ABORTED_BEFORE_DISPATCH',
])

function counters(source, fields) {
  return Object.fromEntries(fields.flatMap(key => {
    const value = source?.[key]
    return Number.isSafeInteger(value) && value >= 0 ? [[key, value]] : []
  }))
}

// Measure the public content projection, not the raw MCP result or wire payload.
function measureResult(call, result) {
  if (result.isError) {
    const code = result.error?.info?.code
    call.errorCode = errorCodes.has(code) ? code : 'OTHER'
    // The MCP adapter may flatten the driver's error into a message. Keep only
    // a known marker, never an arbitrary substring or an inferred root cause.
    if (code === 'MCP_TOOL_ERROR' && typeof result.error.message === 'string') {
      const marker = /\b(session_required|session_ended|facility_unavailable|permission_denied)\b/i
        .exec(result.error.message)?.[1]
      if (marker) call.driverHint = marker.toLowerCase()
    }
  }
  if (!Array.isArray(result.content)) return
  call.textBytes = 0
  call.images = []
  for (const block of result.content) {
    if (block.type === 'text') call.textBytes += Buffer.byteLength(block.text)
    if (block.type === 'image') {
      call.images.push(counters(block.attachment, ['bytes', 'width', 'height']))
    }
  }
}

function route(name) {
  if (name === 'cua' || name === 'cua_run_code') return 'official'
  if (name.startsWith('cua_driver_native__')) return 'next'
}

export function observe(ctx, publish, now = () => performance.now()) {
  const turns = new WeakMap()
  const executions = new WeakMap()
  const seen = new Set()
  // Per-load key: no raw identifiers on disk and no linkage across restarts.
  const keyBytes = randomBytes(32)
  function sessionTag(value) {
    const id = value?._session_id ?? value?.session_id ?? value?.sessionId
    if ((typeof id !== 'string' || !id.length) && !Number.isSafeInteger(id)) return
    return createHmac('sha256', keyBytes).update(String(id)).digest('hex').slice(0, 16)
  }
  let sequence = 0

  ctx.on('session/event', (session, event) => {
    if (event.type === 'turn/start') {
      turns.set(session, { start: now(), attempts: [], calls: [], roots: new Map() })
    } else if (event.type === 'turn/end') {
      const turn = turns.get(session)
      turns.delete(session)
      if (!turn?.calls.length) return
      publish({ schema: 2, id: ++sequence, durationMs: now() - turn.start, attempts: turn.attempts, calls: turn.calls })
    }
  })

  ctx.on('agent/assistant-stream', ({ agent, frame }) => {
    const turn = turns.get(agent.session)
    if (!turn) return
    const at = now() - turn.start
    if (frame.type === 'start') {
      turn.active = frame.attemptId
      turn.roots.clear()
      turn.attempts.push({ step: frame.step, start: at, spans: [] })
      return
    }
    if (turn.active !== frame.attemptId) return
    const attempt = turn.attempts.at(-1)
    if (frame.type === 'end') {
      attempt.end = at
      attempt.outcome = frame.outcome.kind === 'abandoned' ? 'abandoned'
        : frame.outcome.eventType === 'assistant/attempt' ? 'attempt' : 'message'
      turn.active = undefined
      return
    }
    const chunk = frame.chunk
    attempt.firstEvent ??= at
    if (chunk.type === 'usage') {
      // Like Harness BlockAssembler, keep the last snapshot, never sum updates.
      attempt.usage = counters(chunk.usage, [
        'inputTokens', 'cacheReadTokens', 'cacheWriteTokens',
        'outputTokens', 'reasoningTokens', 'totalTokens',
      ])
      return
    }
    const block = chunk.type === 'block-end' ? chunk.block : undefined
    const kind = chunk.type === 'reasoning-delta' ? 'reasoning'
      : chunk.type === 'text-delta' ? 'text'
      : chunk.type === 'tool-call-delta' ? 'tool-call' : block?.type
    if (!['reasoning', 'text', 'tool-call'].includes(kind)) return
    // One span per block, including providers that send only a completed block.
    const key = `${turn.attempts.length}:${chunk.index}`
    let span = attempt.spans.find(s => s.key === key)
    if (!span) {
      span = { key, kind, first: at, chunks: 0 }
      attempt.spans.push(span)
    }
    if (block) span.closed = at
    else {
      span.last = at
      span.chunks++
    }
    if (kind === 'tool-call') turn.roots.set((block ?? chunk).id, key)
  })

  // The same execution object traverses the policy, dispatch and final result
  // events. A denied request can skip dispatch; nested PTC calls share a root.
  function track(exec) {
    const provider = route(exec.name)
    if (!provider || !exec.agent) return
    const turn = turns.get(exec.agent.session)
    if (!turn) return
    const rootId = exec.rootCallId ?? exec.callId
    const call = {
      provider,
      tool: /^[a-z0-9_]{1,64}$/i.test(exec.name) ? exec.name : 'other',
      root: turn.roots.get(rootId) ?? null,
      nested: rootId !== exec.callId,
    }
    if (provider === 'next') call.session = sessionTag(exec.arguments)
    turn.calls.push(call)
    const state = { turn, call }
    executions.set(exec, state)
    return state
  }

  ctx.on('tools/pre-execute', (exec, next) => {
    const state = track(exec)
    if (state) state.call.pre = now() - state.turn.start
    return next()
  })
  ctx.on('tools/execute', async (exec, next) => {
    const state = executions.get(exec) ?? track(exec)
    if (!state) return next()
    state.call.firstObserved = !seen.has(state.call.tool)
    seen.add(state.call.tool)
    state.call.dispatch = now() - state.turn.start
    try {
      return await next()
    } finally {
      state.call.settled = now() - state.turn.start
    }
  })
  ctx.on('tools/result', (exec, result) => {
    const state = executions.get(exec) ?? track(exec)
    if (!state) return
    state.call.result = now() - state.turn.start
    state.call.failed = result.isError
    if (state.call.tool === 'cua_driver_native__start_session' && !result.isError) {
      state.call.startedSession = sessionTag(result.value?.structuredContent)
    }
    measureResult(state.call, result)
    executions.delete(exec)
  })
}

export async function apply(ctx) {
  const dir = await mkdtemp(join(tmpdir(), 'freefall-probe-'))
  const file = join(dir, 'turns.jsonl')
  ctx.logger.info(`Freefall probe: ${file} (v2)`)
  let pending = Promise.resolve()
  observe(ctx, report => {
    const line = JSON.stringify(report) + '\n'
    pending = pending.then(() => appendFile(file, line, { mode: 0o600 }))
      .catch(() => ctx.logger.warn('Freefall probe: could not append measurement'))
  })
  return () => pending
}
