import assert from 'node:assert/strict'
import test from 'node:test'
import {selectCandidate} from '@freedive/core'
import {createModel} from '@freedive/core/models'

const view = {goal:'Choose one', choices:['A', 'B'], history:[]}
const start = {type:'message_start', message:{role:'assistant', content:[], stop_reason:null}}
const open = (index, content_block) => ({type:'content_block_start', index, content_block})
const delta = (index, delta) => ({type:'content_block_delta', index, delta})
const close = index => ({type:'content_block_stop', index})
const end = {type:'message_delta', delta:{stop_reason:'end_turn'}, usage:{output_tokens:4}}
const stop = {type:'message_stop'}
const answer = index => [
  open(index, {type:'text', text:''}),
  delta(index, {type:'text_delta', text:'1:'}),
  delta(index, {type:'text_delta', text:'2'}),
  close(index),
]
const sse = (data, event = data.type) => 'event: ' + event + '\ndata: ' + JSON.stringify(data) + '\n\n'

function select(events, capture = () => {}) {
  const model = createModel({
    provider:'anthropic', model:'test-claude', apiKey:'test-only', maxTokens:64,
    async fetch(url, init) {
      capture(String(url), init)
      const body = events.map(e => typeof e === 'string' ? e : sse(e)).join('')
      return new Response(body, {headers:{'Content-Type':'text/event-stream'}})
    },
  })
  return selectCandidate(model, view, new AbortController().signal)
}

test('Claude sends a single Messages request and exposes only visible text', async () => {
  const requests = []
  const result = await select([
    start, {type:'ping'}, open(0, {type:'thinking', thinking:''}),
    delta(0, {type:'thinking_delta', thinking:'1:1'}),
    delta(0, {type:'signature_delta', signature:'private'}), close(0),
    open(1, {type:'redacted_thinking', data:'blocked'}), close(1), ...answer(2), end, stop,
  ], (url, init) => requests.push({url, init}))
  assert.equal(result, 2)
  assert.equal(requests.length, 1)
  const [{url, init}] = requests
  assert.equal(url, 'https://api.anthropic.com/v1/messages')
  const headers = new Headers(init.headers)
  assert.equal(headers.get('x-api-key'), 'test-only')
  assert.equal(headers.get('anthropic-version'), '2023-06-01')
  assert.equal(headers.has('authorization'), false)
  const body = JSON.parse(init.body)
  assert.equal(body.model, 'test-claude')
  assert.equal(body.max_tokens, 64)
  assert.equal(body.stream, true)
  assert.equal(body.messages[0].role, 'user')
  assert.ok(body.messages[0].content.includes(view.goal))
  assert.equal(body.tools, undefined)
})

test('Claude rejects incomplete, partial and refused endings even after a valid selection', async () => {
  const prefix = [start, ...answer(0)]
  assert.equal(await select([...prefix, end, stop]), 2)
  for (const reason of ['max_tokens', 'pause_turn', 'tool_use', 'refusal', 'stop_sequence', null]) {
    await assert.rejects(select([...prefix, {...end, delta:{stop_reason:reason}}, stop]))
  }
  for (const tail of [[], [end], [stop], [end, stop, stop], [end, stop, {type:'ping'}],
    [end, {type:'error'}], [end, sse(stop, 'message_delta')], [end, 'data: [DONE]\n\n']]) {
    await assert.rejects(select([...prefix, ...tail]))
  }
})

test('Claude rejects tool content, hidden-only output, wrong indexes and invalid block order', async () => {
  const good = answer(0)
  for (const blocks of [
    [open(0, {type:'tool_use', input:{}}), close(0), ...answer(1)],
    [open(0, {type:'thinking', thinking:'1:1'}), close(0)],
    [open(0, {type:'thinking', thinking:''}), ...good.slice(1)],
    [good[0], delta(0, {type:'input_json_delta', partial_json:'{}'}), ...good.slice(1)],
    [start, ...good], answer(1), good.slice(0, -1), [good[0], ...good],
    [good[0], {...good[1], index:1}, ...good.slice(2)],
    [good[0], good[1], close(0), open(1, {type:'text', text:'2'}), close(1)],
  ]) await assert.rejects(select([start, ...blocks, end, stop]))
})
