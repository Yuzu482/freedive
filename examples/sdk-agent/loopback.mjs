// Optional end-to-end HTTP fixture. Only ephemeral IPv4 loopback, scripted
// replies and dummy keys. No external model, desktop service or user profile.
import assert from 'node:assert/strict'
import {createServer} from 'node:http'
import {once} from 'node:events'
import {setImmediate as tick} from 'node:timers/promises'
import {createModel} from '@freedive/core/models'
import {editor, runAgent} from './agent.mjs'

const calls = []
const routes = {
  openai:'/v1/chat/completions', deepseek:'/chat/completions',
  compatible:'/v1/chat/completions', anthropic:'/v1/messages', ollama:'/api/chat',
}
function frames(provider, model, answer) {
  if (provider === 'ollama') {
    return [answer.slice(0, 1), answer.slice(1)].map((content, i) =>
      JSON.stringify({model, message:{role:'assistant', content}, done:i === 1,
        ...(i ? {done_reason:'stop'} : {})}) + '\n')
  }
  if (provider === 'anthropic') {
    return [
      {type:'message_start', message:{role:'assistant', content:[], stop_reason:null}},
      {type:'content_block_start', index:0, content_block:{type:'text', text:''}},
      {type:'content_block_delta', index:0, delta:{type:'text_delta', text:answer}},
      {type:'content_block_stop', index:0},
      {type:'message_delta', delta:{stop_reason:'end_turn'}},
      {type:'message_stop'},
    ].map(record => 'event: ' + record.type + '\ndata: ' + JSON.stringify(record) + '\n\n')
  }
  const choice = (content, reason) => 'data: ' +
    JSON.stringify({choices:[{index:0, delta:{content}, finish_reason:reason}]}) + '\n\n'
  return [choice(answer.slice(0, 1), null), choice(answer.slice(1), 'stop'), 'data: [DONE]\n\n']
}

async function respond(request, reply) {
  const path = request.url
  calls.push(path)
  if (path.startsWith('/redirect/')) {
    reply.writeHead(307, {location:'/unexpected'})
    return reply.end()
  }
  const provider = path.split('/')[1]
  assert.equal(path, '/' + provider + routes[provider])
  assert.equal(request.method, 'POST')
  const {authorization, 'x-api-key':key} = request.headers
  assert.equal(authorization, ['openai', 'deepseek'].includes(provider) ? 'Bearer demo-' + provider : undefined)
  assert.equal(key, provider === 'anthropic' ? 'demo-anthropic' : undefined)
  let input = ''
  for await (const chunk of request) input += chunk
  assert.doesNotMatch(input, /demo-|document-42|spacing-Double|document 42|receipt/)
  const {model, messages, stream} = JSON.parse(input)
  assert.equal(stream, true)
  const prompt = messages[0].content
  const {choices, history} = JSON.parse(prompt.slice(prompt.indexOf('\n') + 1))
  const answer = history.length ? 'done' : '1:' + (choices.indexOf('Double spacing') + 1)
  const parts = frames(provider, model, answer)
  reply.writeHead(200, {'content-type':provider === 'ollama' ? 'application/x-ndjson' : 'text/event-stream'})
  if (model === 'truncated') parts.pop()
  for (const part of parts) {
    reply.write(part)
    await tick()
  }
  reply.end()
}

let failure
const server = createServer((request, reply) => {
  respond(request, reply).catch(error => { failure = error; reply.destroy() })
})
server.listen(0, '127.0.0.1')
await once(server, 'listening')
const origin = 'http://127.0.0.1:' + server.address().port
function providerFor(provider, model = 'fixture') {
  const baseURL = origin + '/' + provider + (['openai', 'compatible'].includes(provider) ? '/v1' : '')
  const apiKey = ['openai', 'deepseek', 'anthropic'].includes(provider) ? 'demo-' + provider : undefined
  return createModel({provider, baseURL, model, apiKey, timeoutMs:3000})
}

try {
  for (const provider of [...Object.keys(routes), 'dual']) {
    const {options, events, state} = editor()
    const count = calls.length
    options.model = providerFor(provider === 'dual' ? 'deepseek' : provider)
    if (provider === 'dual') options.planner = providerFor('anthropic')
    const result = await runAgent(options)
    if (failure) throw failure
    assert.equal(result.status, 'done')
    assert.equal(result.verified, 1)
    assert.equal(state.spacing, 'Double')
    assert.equal(events.filter(e => e.phase === 'allowed').length, 2)
    assert.equal(calls.length - count, provider === 'dual' ? 4 : 2)
    console.log(provider, '·', result.verified, 'verified ·', calls.length - count, 'local HTTP requests')
  }
  for (const bad of ['truncated', 'redirect']) {
    const {options, events} = editor()
    const count = calls.length
    options.model = bad === 'truncated' ? providerFor('compatible', bad) :
      createModel({provider:'compatible', baseURL:origin + '/redirect', model:'fixture', timeoutMs:3000})
    const result = await runAgent(options)
    if (failure) throw failure
    assert.equal(result.status, 'model-error')
    assert.equal(result.dispatched, 0)
    assert.equal(events.some(e => e.phase === 'asked'), false)
    assert.equal(calls.length - count, 1)
    console.log(bad, '· stopped before review · 0 writes')
  }
  console.log('Verified', calls.length, 'loopback calls')
} finally {
  server.close()
  server.closeAllConnections()
}
