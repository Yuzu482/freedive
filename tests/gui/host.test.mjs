import assert from 'node:assert/strict'
import {spawn, spawnSync} from 'node:child_process'
import {once} from 'node:events'
import {join} from 'node:path'
import {createInterface} from 'node:readline'
import {test} from 'node:test'
import {createCoordinator} from '../../packages/core/gui/coordinator.mjs'
import {openDesktop} from '../../packages/core/dist/desktop/index.js'
import {createModel} from '../../packages/core/dist/models/index.js'
import {practiceGoal} from '../../packages/core/bin/practice.mjs'

const host = join(import.meta.dirname,'../../packages/core/gui/host.mjs')
const args = ['--permission','--allow-fs-read='+join(import.meta.dirname,'../../packages/core'),
  host,'--driver',join(import.meta.dirname,'never-run')]
const submit = {type:'submit',goal:'Check Grid'}
const reply = (q,allow = true) => ({type:'decision',id:q.id,allow})
const count = e => [e.status,e.dispatched,e.receipts,e.verified]

// Exercise the public pipe as a native UI would. Node's permission model
// denies spawning a driver or accessing the home directory in this test.
test('practice works through a fragmented UTF-8 pipe with no NEXT, helper, key or network', async t => {
  const child = spawn(process.execPath,args,{timeout:6000,windowsHide:true})
  const closed = once(child,'close')
  t.after(() => { if (child.exitCode === null && !child.signalCode) child.kill() })
  const input = createInterface({input:child.stdout})[Symbol.asyncIterator]()
  const send = message => {
    const line = Buffer.from(JSON.stringify(message)+'\n')
    for (let i = 0; i < line.length; i += 5) child.stdin.write(line.subarray(i,i+5))
  }
  const next = async type => {
    const {value} = await input.next()
    const e = JSON.parse(value)
    assert.equal(e.type,type)
    return e
  }
  await next('ready')
  send({type:'practice'})
  await next('state')
  await next('state')
  const g = await next('bound')
  assert.equal(g.goal,practiceGoal)
  send({type:'submit',goal:g.goal,model:{provider:'openai',model:'ignored'},reviewer:{invalid:true}})
  await next('state')
  let prev
  for (const [index,detail] of [/勾选「网格」/,/勾选「标尺」/,/在「标题」中输入 "海风"/,/点击「预览」，核验「预览 已启用」已勾选/,/确认结束/].entries()) {
    const question = await next('approval')
    assert.equal(question.step,index+1)
    assert.equal(question.kind,index === 4 ? 'done' : 'action')
    assert.match(question.detail,detail)
    if (prev) send(reply(prev,false))
    send(reply(question))
    assert.equal((await next('withdraw')).id,question.id)
    if (question.kind === 'action') assert.match((await next('state')).message,/已回读核验/)
    prev = question
  }
  assert.deepEqual(count(await next('result')),['done',4,4,4])
  send({type:'quit'})
  assert.deepEqual(await closed,[0,null])
})

test('malformed or oversized IPC closes the stream without leaking source data', () => {
  for (const input of ['bad-key\n',Buffer.from([0xff,0x0a]),'a'.repeat(65537)]) {
    const result = spawnSync(process.execPath,args,{timeout:4000,windowsHide:true,input,encoding:'utf8'})
    assert.equal(result.status,1)
    assert.equal(result.stdout.trim(),'{"type":"ready"}')
    assert.equal(result.stderr,'')
  }
  const end = spawnSync(process.execPath,args,{input:'{"type":"practice"}\n{"type":"decision","allow":true',
    timeout:4000,encoding:'utf8',windowsHide:true})
  assert.equal(end.status,0)
  assert.doesNotMatch(end.stdout,/allowed|dispatch/)
})

function harness(t, extras = {}) {
  const events = [], audit = [], ops = []
  const controls = [
    {role:'check',label:'Grid',ref:'private-ref',enabled:true,checked:false},
    {role:'text',label:'Title',ref:'other-ref',enabled:true,value:''},
  ]
  const fixture = {
    controls,events,audit,ops,
    windows:[{window:'1',title:'Private window'}],closed:0,
    last:type => events.findLast(e => e.type === type),
    writes:() => ops.filter(c => c.op === 'write'),
  }
  const app = createCoordinator({
    send(e) { events.push(e); fixture.onEvent?.(e) },
    driver:'fixed-by-host',
    makeJournal:() => ({
      append(e) { audit.push(e); if (e.phase === fixture.fail) throw Error('private-error') },
      close() { fixture.closed++ },
    }),
    open({pid,signal,executable}) {
      assert.equal(executable,'fixed-by-host')
      let revision = 0
      return openDesktop({pid,signal,transport:{
        async request(c) {
          ops.push(c)
          const ack = {id:c.id,ok:true}
          if (c.op === 'list') return {...ack,windows:fixture.windows}
          if (c.op === 'read') return {...ack,revision:++revision,controls:structuredClone(controls),panel:!!fixture.panel}
          if (c.op === 'write') {
            if (fixture.delay) await fixture.delay
            if (!fixture.ignored) {
              if (c.action === 'fill') controls[1].value = c.value
              else controls[0].checked = c.checked
            }
            return {...ack,delivered:true}
          }
          throw Error('unexpected-command')
        },
        close() {},
      }})
    },...extras,
  })
  fixture.send = app.receive
  fixture.list = async (pid = 77) => {
    await app.receive({type:'list',pid})
    const [entry] = fixture.last('windows').windows
    return {type:'bind',pid,window:entry.window}
  }
  fixture.bind = async () => { await app.receive(await fixture.list()); assert.equal(events.at(-1).type,'bound') }
  fixture.answer = (callback = () => true) => {
    fixture.onEvent = e => {
      if (e.type === 'approval') {
        const answer = callback(e)
        if (answer !== undefined) app.receive(reply(e,answer))
      }
    }
  }
  t.after(async () => {
    await app.close()
    assert.doesNotMatch(JSON.stringify(audit),/Private window|private-ref|Grid|Title|private-draft|private-key/)
    assert.doesNotMatch(JSON.stringify(events),/private-error|private-key|private-ref/)
  })
  return fixture
}

test('separate grants for titles and controls reject old catalog, wrong PID and duplicate titles',async t => {
  const h = harness(t)
  await h.send(submit)
  assert.equal(h.ops.length,0)
  const old = await h.list()
  assert.deepEqual(h.ops.map(c=>c.op),['list'])
  const fresh = await h.list()
  assert.notEqual(fresh.window,old.window)
  await h.send(old)
  assert.equal(h.last('state').status,'error')
  await h.send({...await h.list(),pid:78})
  h.windows.push({window:'2',title:'ＰＲＩＶＡＴＥ  WINDOW '})
  await h.send(await h.list())
  assert.match(h.last('state').message,/同名/)
  assert.ok(h.ops.every(c=>c.op === 'list'))
  assert.equal(h.closed,4)
})

test('stop withdraws approval immediately and replay cannot grant another step',async t => {
  const h = harness(t)
  await h.bind()
  const ask = Promise.withResolvers()
  h.answer(q => { ask.resolve(q) })
  const first = h.send(submit)
  const old = await ask.promise
  h.send({type:'stop'})
  assert.equal(h.last('withdraw').id,old.id)
  await first
  assert.deepEqual(count(h.last('result')),['cancelled',0,0,0])
  h.answer(q => {
    h.send(reply(old)); h.send(reply(q,'true')); h.send({...reply(q),extra:true})
    return false
  })
  await h.send(submit)
  assert.deepEqual(count(h.last('result')),['denied',0,0,0])
  assert.equal(h.writes().length,0)
  assert.equal(h.audit.filter(e=>e.phase === 'cancelled').length,1)
  assert.equal(h.audit.filter(e=>e.phase === 'rejected').length,1)
})

test('application change aborts the old prompt and drains the prior session first', async t => {
  const h = harness(t)
  await h.bind()
  const ask = Promise.withResolvers()
  h.answer(q => { ask.resolve(q) })
  const first = h.send(submit)
  const old = await ask.promise
  await h.list(78)
  await first
  h.send(reply(old))
  assert.equal(h.last('withdraw').id,old.id)
  assert.equal(h.last('windows').pid,78)
  assert.equal(h.writes().length,0)
  assert.equal(h.closed,1)
  assert.ok(!h.last('result'))
})

test('a changed control or a panel during a live question prevents dispatch',async t => {
  for (const change of [h => { h.controls[0].ref = 'new-ref' }, h => { h.panel = true }]) {
    const h = harness(t)
    await h.bind()
    h.answer(() => { change(h); return true })
    await h.send(submit)
    assert.equal(h.last('result').status,'stale')
    assert.equal(h.writes().length,0)
  }
})

test('a missing audit write or unverified effect releases the grant and never retries',async t => {
  for (const mode of ['audit','ignored']) {
    const h = harness(t)
    await h.bind()
    h.answer()
    if (mode === 'audit') h.fail = 'dispatch'
    else h.ignored = true
    await h.send(submit)
    assert.deepEqual(count(h.last('result')),mode === 'audit' ? ['audit-error',0,0,0] : ['unverified',1,1,0])
    assert.equal(h.closed,1)
    await h.send(submit)
    assert.equal(h.last('state').status,'blocked')
    assert.equal(h.writes().length,mode === 'audit' ? 0 : 1)
  }
})

test('release during a delivered write waits for receipt, flags uncertainty and prevents repetition',async t => {
  const h = harness(t)
  await h.bind()
  const delay = Promise.withResolvers()
  h.delay = delay.promise
  h.answer()
  const task = h.send(submit)
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(h.writes().length,1)
  const releasing = h.send({type:'release'})
  assert.equal(h.closed,0)
  delay.resolve()
  await Promise.all([task,releasing])
  assert.equal(h.closed,1)
  assert.match(h.last('released').message,/未核验/)
  assert.equal(h.audit.find(e=>e.phase === 'finished').receipts,1)
  assert.equal(h.writes().length,1)
})

test('invalid configuration stays local and never silently falls back to the default executor',async t => {
  const h = harness(t)
  await h.bind()
  for (const model of [
    {provider:'deepseek',model:'sample'},
    {provider:'openai',model:'sample',apiKey:'private-key',baseURL:'https://invalid.test'},
    {provider:'compatible',model:'sample',baseURL:'http://example.invalid',apiKey:'private-key'},
    {provider:'ollama',model:'sample',fetch:'override'},
  ]) {
    await h.send({...submit,model})
    assert.equal(h.last('state').status,'error')
  }
  assert.equal(h.ops.length,2)
  assert.equal(h.writes().length,0)
})

test('both configured slots use the SDK stream parser, with public labels only and a real approval trail',async t => {
  const payloads = []
  const h = harness(t,{makeModel:config => createModel({...config,fetch:async (url,request) => {
    const {model} = JSON.parse(request.body)
    payloads.push({url,model,body:request.body})
    const content = payloads.length <= 2 ? '1:1' : 'done'
    if (model === 'local') return new Response(JSON.stringify({model,done:true,done_reason:'stop',
      message:{role:'assistant',content}})+'\n',{headers:{'content-type':'application/x-ndjson'}})
    const data = {choices:[{index:0,finish_reason:'stop',delta:{content}}]}
    return new Response('data: '+JSON.stringify(data)+'\n\ndata: [DONE]\n\n',{headers:{'content-type':'text/event-stream'}})
  }})})
  await h.bind()
  h.answer()
  await h.send({type:'submit',goal:'Type "private-draft" into Title',
    model:{provider:'ollama',model:'local'},reviewer:{provider:'deepseek',model:'review',apiKey:'private-key'}})
  assert.deepEqual(count(h.last('result')),['done',1,1,1])
  assert.equal(h.controls[1].value,'private-draft')
  assert.deepEqual(payloads.map(p=>p.model).sort(),['local','local','review','review'])
  assert.doesNotMatch(JSON.stringify(payloads),/Private window|private-draft|private-key|Grid|private-ref/)
  assert.equal(h.events.find(e=>e.kind === 'action').detail,'在「Title」中输入 "private-draft"\nPID 77 · "Private window" [1]')
  const id = h.events.find(e=>e.kind === 'action').id
  assert.deepEqual(h.audit.filter(e=>e.id === id).map(e=>e.phase),
    ['asked','allowed','released','dispatch','receipt','verified'])
})

test('a delayed reviewer veto withdraws the question and cannot be overruled by the UI',async t => {
  const review = Promise.withResolvers()
  const h = harness(t,{makeModel:() => () => review.promise})
  await h.bind()
  const ask = Promise.withResolvers()
  h.answer(q => { ask.resolve(q) })
  const task = h.send({...submit,reviewer:{provider:'ollama',model:'local'}})
  const q = await ask.promise
  review.resolve('blocked')
  await task
  h.send(reply(q))
  assert.equal(h.last('withdraw').id,q.id)
  assert.equal(h.writes().length,0)
  assert.equal(h.last('result').status,'blocked')
})

test('quitting at the first question revokes the grant and drains its audit before the pipe closes',async t => {
  const h = harness(t)
  await h.bind()
  const ask = Promise.withResolvers()
  h.answer(q => { ask.resolve(q) })
  const pending = h.send(submit)
  const q = await ask.promise
  const end = h.send({type:'quit'})
  h.send(reply(q))
  await Promise.all([pending,end])
  assert.deepEqual(h.audit.slice(-3).map(e=>e.phase),['cancelled','finished','closed'])
  assert.equal(h.writes().length,0)
  assert.equal(h.closed,1)
  await h.send({type:'list',pid:98})
  assert.equal(h.ops.filter(c=>c.op === 'list').length,1)
})

test('grants fail closed on a modal or missing catalog audit and never expose field values',async t => {
  const h = harness(t)
  h.fail = 'catalog-allowed'
  await h.send({type:'list',pid:77})
  assert.equal(h.ops.length,0)
  assert.equal(h.last('state').status,'error')
  h.fail = null
  h.panel = true
  h.controls[1].value = 'private contents'
  await h.send(await h.list())
  assert.match(h.last('state').message,/弹层/)
  assert.equal(h.closed,2)
  assert.equal(h.last('bound'),undefined)
  assert.doesNotMatch(JSON.stringify(h.events),/private contents/)
})

test('completion needs a fresh decision and a final independent observation even when initially satisfied',async t => {
  const h = harness(t)
  h.controls[0].checked = true
  await h.bind()
  h.answer(() => { h.controls[0].checked = false; return true })
  await h.send(submit)
  assert.equal(h.last('approval').kind,'done')
  assert.notEqual(h.last('result').status,'done')
  assert.equal(h.writes().length,0)
  h.answer()
  await h.send(submit)
  assert.deepEqual(count(h.last('result')),['done',1,1,1])
  assert.equal(h.writes().length,1)
})

test('stop arriving in the same input burst as submit prevents any new observation', async t => {
  const h = harness(t)
  await h.bind()
  const pending = h.send(submit)
  h.send({type:'stop'})
  await pending
  assert.deepEqual(count(h.last('result')),['cancelled',0,0,0])
  assert.deepEqual(h.ops.map(c=>c.op),['list','read'])
  assert.equal(h.last('approval'),undefined)
})
