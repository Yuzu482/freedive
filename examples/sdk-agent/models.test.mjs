import assert from 'node:assert/strict'
import {createRequire} from 'node:module'
import test from 'node:test'
import {setImmediate as tick} from 'node:timers/promises'
import {createKernel, selectCandidate} from '@freedive/core'
import {createModel, ModelError} from '@freedive/core/models'
import {editor, runAgent} from './agent.mjs'

const options = {provider:'openai', model:'test', apiKey:'test-key'}
const view = {goal:'Set spacing', choices:['Single', 'Double'], history:[]}
const select = (fetch, extra) => selectCandidate(createModel({...options, ...extra, fetch}), view,
  new AbortController().signal)
const frame = (content, finish_reason = 'stop') =>
  'data: ' + JSON.stringify({choices:[{index:0, delta:{content}, finish_reason}]}) + '\n\n'
const end = 'data: [DONE]\n\n'
const sse = body => new Response(body, {headers:{'content-type':'text/event-stream; charset=utf-8'}})
const bytes = text => new TextEncoder().encode(text)
const reject = code => error => error instanceof ModelError && error.code === code

test('only the explicit models entry loads providers and construction is lazy', async () => {
  const require = createRequire(import.meta.url)
  assert.equal(require('@freedive/core/models').createModel, createModel)
  assert.equal(require('@freedive/core').createModel, undefined)
  assert.throws(() => require('@freedive/core/models/chat.js'), {code:'ERR_PACKAGE_PATH_NOT_EXPORTED'})
  let calls = 0
  const config = {...options, baseURL:'https://example.invalid/v1/', fetch: async (url, init) => {
    calls++
    assert.equal(url, 'https://example.invalid/v1/chat/completions')
    assert.equal(init.redirect, 'error')
    assert.equal(init.credentials, 'omit')
    assert.equal(new Headers(init.headers).get('authorization'), 'Bearer test-key')
    return sse(frame('1:2') + end)
  }}
  const model = createModel(config)
  config.apiKey = 'other'
  config.baseURL = 'http://127.0.0.1'
  assert.equal(calls, 0)
  assert.equal(await selectCandidate(model, view, new AbortController().signal), 2)
  assert.equal(calls, 1)
})

test('misconfigured providers fail before any request', () => {
  for (const item of [
    {provider:'unknown'}, {provider:'compatible'}, {baseURL:'http://example.invalid'},
    {baseURL:'http://127.0.0.1.example.invalid'}, {baseURL:'https://user:key@example.invalid/'},
    {baseURL:'https://example.invalid/?key=private'}, {baseURL:'file:///local'}, {baseURL:'https://example.invalid/#frag'},
    {apiKey:undefined}, {apiKey:'bad\r\nvalue'}, {apiKey:''}, {model:''}, {timeoutMs:0},
    {maxTokens:-1}, {maxTokens:1.5}, {fetch:null},
  ]) assert.throws(() => createModel({...options, ...item}), reject('configuration'))
})

test('the SSE decoder accepts fragmented UTF-8, comments, CRLF, CR and multi-line events', async () => {
  const input = '\uFEFF: 你好\r\nid: 1\r\nevent: message\r\ndata: {"choices":\r\ndata: ' +
    '[{"index":0,"delta":{"content":"1:"}}]}\r\n\r\n' + frame('2').replaceAll('\n','\r') + end
  const reply = new ReadableStream({start(c) {
    for (const byte of bytes(input)) c.enqueue(Uint8Array.of(byte))
    c.close()
  }})
  assert.equal(await select(async () => sse(reply)), 2)
})

test('wrong content type, malformed data, partial terminal events and excess input fail closed', async () => {
  for (const payload of [
    frame('1:2') + 'data: "[DONE]"\n\n', frame('1:2') + end.trimEnd(),
    frame('1:2') + end + 'data: {', 'data: []\n\n', 'event: error\n\n',
    'data: {broken}\n\n', new Uint8Array([0xc3, 0x28]),
  ]) await assert.rejects(select(async () => sse(payload)), reject('invalid-stream'))
  await assert.rejects(select(async () => new Response(frame('1:2') + end)), reject('invalid-stream'))
  await assert.rejects(select(async () => sse('x'.repeat(131073))), reject('limit'))
  await assert.rejects(select(async () => sse(new Uint8Array(2 * 1024 * 1024 + 1))), reject('limit'))
})

test('HTTP and transport failures never retry or include the response, key or URL in errors', async () => {
  for (const status of [401, 429, 503, undefined]) {
    let calls = 0
    await assert.rejects(select(async (url, init) => {
      calls++
      const text = String(url) + JSON.stringify(init.headers) + init.body
      if (!status) throw Error(text)
      return new Response(text, {status})
    }), error => {
      assert.equal(error.code, status ? 'http' : 'transport')
      assert.equal(error.status, status)
      assert.doesNotMatch(error.message + JSON.stringify(error), /test-key|spacing|openai|https:/)
      return true
    })
    assert.equal(calls, 1)
  }
})

test('a per-request timeout interrupts a stalled fetch and a stalled response body', async () => {
  let cancelled = 0
  for (const headers of [false, true]) {
    let signal
    await assert.rejects(select(async (_, init) => {
      signal = init.signal
      if (!headers) return new Promise(() => {})
      return sse(new ReadableStream({cancel() { cancelled++ }}))
    }, {timeoutMs:30}), reject('timeout'))
    assert.equal(signal.aborted, true)
  }
  assert.equal(cancelled, 1)
})

test('an incomplete selection stream cannot reach review or dispatch', async () => {
  const {state, events, options:host} = editor()
  let release
  const ready = Promise.withResolvers()
  let requests = 0
  host.model = createModel({...options, fetch:async () => {
    if (++requests > 1) return sse(frame('done') + end)
    return sse(new ReadableStream({
      start(controller) {
        controller.enqueue(bytes(frame('1:2')))
        release = () => { controller.enqueue(bytes(end)); controller.close() }
      },
      pull() { ready.resolve() },
    }))
  }})
  const task = runAgent(host)
  await ready.promise
  await tick()
  assert.equal(state.spacing, 'Normal')
  assert.deepEqual(events.map(e => e.phase), ['started', 'observed'])
  release()
  assert.equal((await task).verified, 1)
  assert.equal(requests, 2)
})

test('stop and replacement cancel an old response without carrying approval or history forward', async () => {
  for (const replace of [false, true]) {
    const {events, state, options:host} = editor()
    let cancelled = false, firstSignal
    const ready = Promise.withResolvers()
    host.model = createModel({...options, fetch: async (_, init) => {
      if (firstSignal) return sse(frame('blocked') + end)
      firstSignal = init.signal
      return sse(new ReadableStream({
        start(c) { c.enqueue(bytes(frame('1:2'))) },
        pull() { ready.resolve() },
        cancel() { cancelled = true },
      }))
    }})
    const kernel = createKernel(host)
    try {
      const first = kernel.submit('Double the line spacing')
      await ready.promise
      if (replace) assert.equal((await kernel.replace('Leave it unchanged')).status, 'blocked')
      else await kernel.stop()
      const outcome = await first
      await tick()
      assert.equal(outcome.status, replace ? 'replaced' : 'cancelled')
      assert.equal(firstSignal.aborted && cancelled, true)
      assert.equal(state.spacing, 'Normal')
      assert.equal(events.some(event => ['asked', 'dispatch'].includes(event.phase)), false)
    } finally {
      await kernel.close()
    }
  }
})

test('a truncated reviewer vetoes an already approved plan without a write', async () => {
  const {options:host, state, events} = editor()
  const allowed = Promise.withResolvers()
  const approve = host.approve
  host.approve = async q => { const answer = await approve(q); allowed.resolve(); return answer }
  host.planner = createModel({...options, fetch: async () => {
    await allowed.promise
    await tick()
    return sse(frame('1:2'))
  }})
  const result = await runAgent(host)
  assert.equal(result.status, 'model-error')
  assert.equal(events.some(e => e.phase === 'allowed'), true)
  assert.equal(result.dispatched, 0)
  assert.equal(state.spacing, 'Normal')
})

test('a late response from a transport ignoring timeout is discarded and cancelled', async () => {
  const late = Promise.withResolvers()
  let cancelled = false
  await assert.rejects(select(() => late.promise, {timeoutMs:20}), reject('timeout'))
  late.resolve(sse(new ReadableStream({cancel() { cancelled = true }})))
  await tick()
  assert.equal(cancelled, true)
})

test('per-slot thinking options and received reasoning never supply a choice or leak between agents', async () => {
  const {options:host, events} = editor()
  const seen = []
  host.model = createModel({provider:'deepseek', apiKey:'local-fixture', model:'executor',
    thinking:false, maxTokens:48, fetch:async (_, init) => {
      const body = JSON.parse(init.body)
      seen.push([body.thinking.type, body.max_tokens])
      const done = body.messages[0].content.includes('"context":"Double"')
      return sse(frame(done ? 'done' : '1:2') + end)
    }})
  host.planner = createModel({provider:'ollama', model:'planner', thinking:true, maxTokens:256,
    fetch:async (_, init) => {
      const body = JSON.parse(init.body)
      seen.push([body.think, body.options.num_predict])
      const done = body.messages[0].content.includes('"context":"Double"')
      const message = {role:'assistant', content:done ? 'done' : '1:2', thinking:'1:1'}
      return new Response(JSON.stringify({model:'planner', message, done:true, done_reason:'stop'}),
        {headers:{'content-type':'application/x-ndjson'}})
    }})
  const result = await runAgent(host)
  assert.equal(result.verified, 1)
  assert.equal(result.status, 'done')
  assert.deepEqual(seen, [['disabled', 48], [true, 256], ['disabled', 48], [true, 256]])
  assert.doesNotMatch(JSON.stringify(events), /local-fixture|thinking|1:1/)
  assert.throws(() => createModel({...options, thinking:true}), reject('configuration'))
})
