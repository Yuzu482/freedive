import assert from 'node:assert/strict'
import test from 'node:test'
import {selectCandidate} from '@freedive/core'
import {createModel} from '@freedive/core/models'

const model = 'editor:local'
const request = {goal: 'Double spacing', choices: ['Single', 'Double'], history: []}
const part = (content, done = false) => ({
  model, message: {role: 'assistant', content}, done, ...(done ? {done_reason: 'stop'} : {}),
})
const select = fetch => selectCandidate(
  createModel({provider: 'ollama', model, maxTokens: 64, fetch}), request, new AbortController().signal,
)
const headers = {'content-type': 'application/x-ndjson; charset=utf-8'}
const encode = rows => rows.map(row => JSON.stringify(row) + '\n').join('')

test('Ollama sends a bounded chat request and selects only visible, completed text', async () => {
  const hidden = part('')
  hidden.message.thinking = '候选 1:1'
  const data = new TextEncoder().encode(encode([hidden, part('1:'), part('2', true)]))
  const cut = data.findIndex(byte => byte > 127) + 1
  let calls = 0
  const choice = await select(async (url, init) => {
    calls++
    const sent = new Request(url, init)
    assert.equal(sent.url, 'http://127.0.0.1:11434/api/chat')
    assert.equal(sent.method, 'POST')
    assert.equal(sent.headers.has('authorization'), false)
    const body = await sent.json()
    assert.equal(body.model, model)
    assert.equal(body.stream, true)
    assert.equal(body.think, false)
    assert.equal(body.options.num_predict, 64)
    assert.equal(body.tools, undefined)
    assert.equal(body.messages.length, 1)
    assert.equal(body.messages[0].role, 'user')
    assert.match(body.messages[0].content, /Double spacing/)
    return new Response(new ReadableStream({start(controller) {
      // Break a UTF-8 character and coalesce the two remaining records.
      controller.enqueue(data.slice(0, cut))
      controller.enqueue(data.slice(cut))
      controller.close()
    }}), {headers})
  })
  assert.equal(choice, 2)
  assert.equal(calls, 1)
})

test('Ollama rejects partial, mixed or failed streams even after a complete selection', async () => {
  const answer = part('1:2')
  const end = part('', true)
  const cases = {
    truncated: [answer],
    length: [answer, {...end, done_reason: 'length'}],
    missingReason: [answer, {...end, done_reason: undefined}],
    premature: [{...answer, done_reason: 'stop'}, end],
    failed: [answer, {error: 'generation interrupted'}, end],
    switched: [answer, {...end, model: 'unrelated'}],
    duplicate: [answer, end, end],
    role: [answer, {...end, message: {role: 'user', content: ''}}],
    tools: [answer, {...end, message: {...end.message, tool_calls: [{function: {name: 'write'}}]}}],
    toolResult: [answer, {...end, message: {...end.message, tool_call_id: 'unrelated'}}],
    thinking: [{...end, message: {...end.message, thinking: '1:2'}}],
  }
  for (const [label, rows] of Object.entries(cases)) {
    await assert.rejects(select(async () => new Response(encode(rows), {headers})), label)
  }
})
