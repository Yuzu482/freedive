import { createReadStream } from 'node:fs'
import { createInterface } from 'node:readline'
import { pathToFileURL } from 'node:url'

function stats(samples) {
  if (!samples.length) return null
  samples.sort((a, b) => a - b)
  const percentile = p => Number(samples[Math.ceil(samples.length * p) - 1].toFixed(2))
  return { n: samples.length, p50: percentile(.5), p95: percentile(.95) }
}

// Union of dispatch intervals. Nested scopes count towards overlap but their
// shared elapsed time must not be charged twice to the turn.
function dispatchTimeline(calls) {
  const edges = []
  for (const call of calls) {
    if (call.dispatch == null || call.settled == null) continue
    edges.push([call.dispatch, 1], [call.settled, -1])
  }
  let last = 0, running = 0, busy = 0, overlap = 0, peak = 0
  for (const [time, delta] of edges.sort(([a], [b]) => a - b)) {
    if (running && time > last) {
      busy += time - last
      if (running > 1) overlap += time - last
      peak = Math.max(peak, running)
    }
    running += delta
    last = time
  }
  return { busy, overlap, peak }
}

function usageSummary(attempts) {
  const snapshots = attempts.map(a => a.usage).filter(Boolean)
  const totals = {}
  for (const key of ['inputTokens', 'cacheReadTokens', 'cacheWriteTokens',
    'outputTokens', 'reasoningTokens', 'totalTokens']) {
    const values = snapshots.map(s => s[key]).filter(Number.isFinite)
    if (values.length) totals[key] = { n: values.length, sum: values.reduce((a, b) => a + b, 0) }
  }
  return totals
}

export function baseline(turns) {
  const groups = new Map()
  for (const turn of turns) {
    const blocks = new Map(turn.attempts.flatMap(a => a.spans.map(s => [s.key, s])))
    for (const call of turn.calls) {
      const key = `${call.provider}/${call.tool}`
      if (!groups.has(key)) groups.set(key, {
        total: 0, failed: 0, incomplete: 0, noDispatch: 0,
        errors: new Map(), driverHints: new Map(), textBytes: [], imageBytes: [], imageCount: 0,
        firstObservedMs: [], repeatMs: [], failedDispatchMs: [],
        requestToDispatchMs: [], preMs: [], dispatchMs: [], postMs: [],
      })
      const group = groups.get(key)
      group.total++
      if (call.failed) {
        group.failed++
        const code = call.errorCode ?? 'UNRECORDED'
        group.errors.set(code, (group.errors.get(code) ?? 0) + 1)
        const hint = call.driverHint
        if (hint) group.driverHints.set(hint, (group.driverHints.get(hint) ?? 0) + 1)
        if (call.settled != null) group.failedDispatchMs.push(call.settled - call.dispatch)
      }
      if (call.result == null) group.incomplete++
      if (call.dispatch == null) group.noDispatch++
      if (call.failed !== false || call.settled == null || call.result == null) continue
      if (call.textBytes != null) group.textBytes.push(call.textBytes)
      for (const image of call.images ?? []) {
        group.imageCount++
        if (image.bytes != null) group.imageBytes.push(image.bytes)
      }
      const request = blocks.get(call.root)
      if (request) group.requestToDispatchMs.push(call.dispatch - request.first)
      if (call.pre != null) group.preMs.push(call.dispatch - call.pre)
      const elapsed = call.settled - call.dispatch
      group.dispatchMs.push(elapsed)
      if (call.firstObserved === true) group.firstObservedMs.push(elapsed)
      if (call.firstObserved === false) group.repeatMs.push(elapsed)
      group.postMs.push(call.result - call.settled)
    }
  }
  const attempts = turns.flatMap(turn => turn.attempts)
  const timelines = turns.map(turn => dispatchTimeline(turn.calls))
  const reasoning = attempts.flatMap(a => {
    const spans = a.spans.filter(s => s.kind === 'reasoning' && s.chunks)
    return spans.length ? [{ first: spans[0].first - a.start,
      window: Math.max(...spans.map(s => s.last)) - spans[0].first }] : []
  })
  return {
    turns: turns.length, attempts: attempts.length, reasoningObserved: reasoning.length,
    turnMs: stats(turns.map(t => t.durationMs)),
    firstEventMs: stats(attempts.filter(a => a.firstEvent != null).map(a => a.firstEvent - a.start)),
    usage: usageSummary(attempts),
    busyMs: stats(timelines.map(t => t.busy)),
    overlapMs: stats(timelines.map(t => t.overlap)),
    peakInFlight: timelines.reduce((peak, t) => Math.max(peak, t.peak), 0),
    firstReasoningMs: stats(reasoning.map(r => r.first)),
    reasoningWindowMs: stats(reasoning.map(r => r.window)),
    tools: Object.fromEntries([...groups].map(([key, group]) => [key,
      Object.fromEntries(Object.entries(group).map(([field, value]) => [
        field, value instanceof Map ? Object.fromEntries(value) : Array.isArray(value) ? stats(value) : value,
      ])),
    ])),
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  if (!process.argv[2]) throw new Error('Usage: node report.mjs <turns.jsonl> [--trace]')
  const turns = []
  for await (const line of createInterface({ input: createReadStream(process.argv[2]) })) {
    if (!line.trim()) continue
    const turn = JSON.parse(line)
    turns.push(turn)
    if (process.argv.includes('--trace')) console.log(JSON.stringify(turn, null, 2))
  }
  console.log(JSON.stringify(baseline(turns), null, 2))
}
