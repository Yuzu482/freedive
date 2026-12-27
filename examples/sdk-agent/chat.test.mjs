import assert from 'node:assert/strict'
import test from 'node:test'
import {selectCandidate} from '@freedive/core'
import {createModel} from '@freedive/core/models'

const view = {goal: 'Show the grid', choices: ['Undo', 'Show grid'], history: []}
const select = model => selectCandidate(model, view, new AbortController().signal)
const frame = (delta, finish_reason = null) => ({
  id: 'stream-a', model: 'model-revision', object: 'chat.completion.chunk',
  choices: [{index: 0, delta, finish_reason}],
})
const text = frame({content: '1:2'})
const stop = frame({}, 'stop')
const done = '[DONE]'
const usage = {choices: [], usage: {prompt_tokens: 17, completion_tokens: 3, total_tokens: 20}}
function stream(frames) {
  const sse = frames.map(f => 'data: ' + (f === done ? done : JSON.stringify(f)) + '\n\n')
  return new Response(': keep-alive\n\n' + sse.join(''), {headers: {'content-type': 'text/event-stream'}})
}

for (const [provider, url] of [
  ['openai', 'https://api.openai.com/v1/chat/completions'],
  ['deepseek', 'https://api.deepseek.com/chat/completions'],
  ['compatible', 'http://127.0.0.1:8080/v1/chat/completions'],
]) {
  test(provider + ' streams only visible text and applies its own request options', async () => {
    let sent
    const model = createModel({
      provider, model: 'test-alias', maxTokens: 128,
      ...(provider === 'compatible' ? {baseURL: 'http://127.0.0.1:8080/v1'} : {apiKey: 'fixture-key'}),
      async fetch(input, init) {
        sent = new Request(input, init)
        return stream([
          frame({role: 'assistant', content: null, refusal: null}),
          frame({reasoning_content: 'blocked', content: ''}),
          frame({content: '1:'}),
          frame({content: '2'}, 'stop'), usage, done,
        ])
      },
    })
    assert.equal(await select(model), 2)
    assert.equal(sent.url, url)
    assert.equal(sent.method, 'POST')
    assert.equal(sent.headers.get('authorization'), provider === 'compatible' ? null : 'Bearer fixture-key')
    const body = await sent.json()
    assert.equal(body.model, 'test-alias')
    assert.equal(body.stream, true)
    assert.equal(body.max_completion_tokens, provider === 'openai' ? 128 : undefined)
    assert.equal(body.max_tokens, provider === 'openai' ? undefined : 128)
    assert.deepEqual(body.thinking, provider === 'deepseek' ? {type: 'disabled'} : undefined)
    assert.equal(body.tools, undefined)
    assert.equal(body.messages.length, 1)
    assert.equal(body.messages[0].role, 'user')
    assert.match(body.messages[0].content, /Show the grid/)
    assert.doesNotMatch(JSON.stringify(body), /fixture-key/)
  })
}

function client(...frames) {
  return createModel({provider: 'openai', model: 'test-model', apiKey: 'fixture-key',
    fetch: async () => stream(frames)})
}

test('a visible choice needs both a normal stop and a final SSE marker', async () => {
  for (const frames of [
    [text], [text, stop], [text, done], [stop, done], [text, usage, stop, done],
    [text, stop, stop, done], [text, stop, usage, usage, done], [text, stop, text, done],
    [text, stop, done, text], [text, stop, done, done],
    [frame({reasoning_content: '1:2'}), stop, done],
  ]) await assert.rejects(select(client(...frames)))
  for (const reason of ['length', 'content_filter', 'tool_calls', 'function_call', 'insufficient_system_resource']) {
    await assert.rejects(select(client(text, frame({}, reason), done)))
  }
})

test('a valid choice cannot conceal a tool call, refusal, invalid role or stream error', async () => {
  for (const delta of [
    {tool_calls: [{index: 0}]}, {function_call: {name: 'private'}}, {refusal: 'No'},
    {audio: {}}, {content: ['1:2']}, {role: 'tool'}, {role: 'user'},
  ]) await assert.rejects(select(client(text, frame(delta), stop, done)))
  await assert.rejects(select(client(text, {...stop, error: {message: 'private'}}, done)))
})

test('choice indexes and stream identity cannot be mixed across a reply', async () => {
  const choice = text.choices[0]
  for (const change of [
    {id: 'stream-b'}, {id: undefined}, {model: 'different-revision'}, {object: 'chat.completion'},
    {choices: [choice, choice]}, {choices: [{...choice, index: 1}]},
    {choices: [{...choice, message: {role: 'assistant', content: '1:1'}}]},
  ]) await assert.rejects(select(client(frame({role: 'assistant'}), {...text, ...change}, stop, done)))
})

test('simultaneous requests isolate parser state and accept usage on the final DeepSeek chunk', async () => {
  let seq = 0
  const model = createModel({provider: 'deepseek', model: 'test-model', apiKey: 'fixture-key',
    async fetch() {
      const id = String(++seq)
      return stream([{...frame({content: '1:' + id}), id}, {...stop, id, usage: usage.usage}, done])
    }})
  assert.deepEqual(await Promise.all([select(model), select(model)]), [1, 2])
})
