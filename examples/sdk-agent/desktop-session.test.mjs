// Public SDK tests. The transport and the review UI are both simulated.
import assert from 'node:assert/strict'
import {createRequire} from 'node:module'
import {test} from 'node:test'
import {createDesktopKernel, DesktopError, openDesktop} from '@freedive/core/desktop'

const grant = ({pid, window, title}) => pid === 18 && window === '1' && title === 'A'
const check = {action:'check', label:'Grid', checked:true}
const box = {ref:'a', role:'check', label:'Grid', enabled:true, checked:false}
const allow = async q => ({id:q.id, outcome:'allowed-once'})
const code = name => error => error instanceof DesktopError && error.code === name

function stub() {
  const calls = []
  const app = {
    controls:[{...box}], calls, closed:0,
    writes() { return calls.filter(c => c.op === 'write') },
    transport:{
      async request(command, signal) {
        calls.push(command)
        const {op,id} = command
        const ok = {id, ok:true}
        if (op === 'list') return {...ok, windows:[{window:'1',title:'A'}, {window:'2',title:'A'}]}
        if (op === 'read') {
          const data = {...ok, revision:id, panel:false, controls:structuredClone(app.controls)}
          return app.onRead ? app.onRead(data, signal) : data
        }
        return app.onWrite ? app.onWrite({...ok, delivered:true}, signal) : {...ok, delivered:true}
      },
      close() { app.closed++ },
    },
  }
  return app
}

async function setup(t, options = {}) {
  const app = stub()
  const session = await openDesktop({pid:18, transport:app.transport, ...options})
  const host = {
    session, window:'1', actions:[{...check}], authorize:grant, approve:allow, audit() {},
    model:async view => view.choices.length ? '1:1' : 'done',
  }
  const kernels = []
  function start(changes) {
    const kernel = createDesktopKernel({...host,...changes})
    kernels.push(kernel)
    return kernel
  }
  t.after(async () => {
    for (const kernel of kernels) await kernel.close()
    await session.close()
    assert.equal(app.closed, 1)
  })
  return {app, session, host, start}
}

test('a pin survives identical titles and host inspection hides private text and action handles', async t => {
  const {app, session, start} = await setup(t)
  app.controls.push({ref:'b',role:'text',label:'Note',enabled:true,value:'user draft'})
  assert.equal(createRequire(import.meta.url)('@freedive/core/desktop').openDesktop, openDesktop)
  assert.throws(() => { session.windows[0].window = '2' }, TypeError)
  await assert.rejects(session.inspect('999', grant), code('stale'))
  await assert.rejects(session.inspect('1', async () => true), code('stale'))
  assert.equal(app.calls.length, 1)
  const view = await session.inspect('1', grant)
  assert.deepEqual(view.controls, [
    {role:'check',label:'Grid',enabled:true,checked:false},
    {role:'text',label:'Note',enabled:true,empty:false},
  ])
  assert.ok(Object.isFrozen(view.controls[0]))
  await assert.rejects(session.inspect('2', () => true), code('stale'))
  const kernel = start()
  assert.throws(() => start(), code('busy'))
  await assert.rejects(session.inspect('1', grant), code('busy'))
  await kernel.close()
  assert.throws(() => start({window:'2'}), code('stale'))
  await assert.rejects(openDesktop({pid:19,transport:app.transport}), code('busy'))
  await session.close()
  await assert.rejects(session.inspect('1', grant), code('closed'))
  assert.deepEqual(app.calls.map(x => x.op), ['list','read'])
})

test('scope, identity, effect and timing errors cannot create writable bindings', async t => {
  const bad = stub()
  for (const args of [{pid:0},{pid:18,requestTimeoutMs:0},{pid:18,executable:'also'}]) {
    await assert.rejects(openDesktop({...args, transport:bad.transport}), code('invalid'))
  }
  assert.deepEqual(bad.calls, [])
  await assert.rejects(openDesktop({pid:18,executable:'relative-path'}), /desktop-executable/)
  const {start} = await setup(t)
  for (const actions of [[], Array(10).fill(check), [{action:'press', label:'Apply'}],
    [{...check, label:'Grid\nOther'}], [{action:'fill',label:'Name',value:'\ud800'}]]) {
    assert.throws(() => start({actions}), code('invalid'))
  }
  assert.throws(() => start({actions:[check, {...check,label:' ＧＲＩＤ '}]}), code('ambiguous'))
  const press = {action:'press',label:'Apply',expect:{label:'Grid',checked:true}}
  assert.throws(() => start({actions:[check,press]}), code('ambiguous'))
  assert.throws(() => start({approve:undefined}), code('invalid'))
  assert.throws(() => start({audit:undefined}), /missing-kernel-port/)
})

test('malformed correlation or duplicate identity retires the connection', async t => {
  for (const kind of ['duplicate','revision','correlation','panel','type']) {
    const {session,app} = await setup(t)
    app.onRead = data => {
      if (kind === 'duplicate') data.controls.push({...box})
      if (kind === 'revision') data.revision = 0
      if (kind === 'correlation') data.id++
      if (kind === 'panel') delete data.panel
      if (kind === 'type') data.controls[0].checked = 'false'
      return data
    }
    await assert.rejects(session.inspect('1', grant), code('protocol'))
    await assert.rejects(session.inspect('1', grant), code('closed'))
    assert.equal(app.calls.length, 2)
  }
})

test('revoking a session interrupts stalled discovery and read, even if a provider ignores abort', {timeout:2000}, async t => {
  const grantLifetime = new AbortController()
  const entered = Promise.withResolvers()
  const listing = openDesktop({pid:18,signal:grantLifetime.signal,transport:{
    request(_command, signal) { entered.resolve(signal); return new Promise(() => {}) }, close() {},
  }})
  const listingSignal = await entered.promise
  grantLifetime.abort()
  await assert.rejects(listing, code('closed'))
  assert.ok(listingSignal.aborted)
  const {app,session} = await setup(t)
  const reading = Promise.withResolvers()
  app.onRead = (_data,signal) => { reading.resolve(signal); return new Promise(() => {}) }
  const inspection = session.inspect('1', grant)
  const signal = await reading.promise
  await Promise.all([session.close(),assert.rejects(inspection, code('closed'))])
  assert.ok(signal.aborted)
})

test('a timed-out read retires a transport that ignores cancellation', async t => {
  const {app,session} = await setup(t,{requestTimeoutMs:25})
  app.onRead = () => new Promise(() => {})
  await assert.rejects(session.inspect('1', grant), code('timeout'))
  await assert.rejects(session.inspect('1', grant), code('closed'))
})

test('a closing session drains an already sent write without authorizing readback', async t => {
  const {app,session,start} = await setup(t)
  const sent = Promise.withResolvers(), release = Promise.withResolvers()
  app.onWrite = async (ack,signal) => { sent.resolve(signal); await release.promise; return ack }
  const task = start().submit('Check the grid')
  const signal = await Promise.race([sent.promise,task.then(() => null)])
  assert.ok(signal)
  const closing = session.close()
  await Promise.resolve()
  assert.equal(app.closed, 0)
  assert.equal(signal.aborted, false)
  release.resolve()
  const result = await task
  await closing
  assert.deepEqual([result.dispatched,result.receipts,result.verified],[1,1,0])
  assert.equal(app.calls.at(-1).op,'write')
})

test('stopping after dispatch does not let any kernel on that session repeat an uncertain write', async t => {
  const {app,start} = await setup(t)
  const kernel = start()
  const sent = Promise.withResolvers(), release = Promise.withResolvers()
  app.onWrite = async ack => { sent.resolve(true); await release.promise; return ack }
  const task = kernel.submit('Check the grid')
  assert.equal(await Promise.race([sent.promise,task]), true)
  const replacement = kernel.replace('Check again')
  release.resolve()
  assert.equal((await task).status, 'replaced')
  assert.equal((await replacement).dispatched, 0)
  await kernel.close()
  assert.equal((await start().submit('Check the grid')).dispatched, 0)
  assert.equal(app.writes().length, 1)
})

test('a replacement waits for the old in-flight read and ignores its late view', async t => {
  const {app,start} = await setup(t)
  const entered = Promise.withResolvers(), release = Promise.withResolvers()
  app.onRead = async data => {
    if (data.id === 2) { entered.resolve(true); await release.promise }
    else data.controls[0].checked = true
    return data
  }
  const seen = []
  const kernel = start({model:async view => { seen.push(view); return 'done' }})
  const old = kernel.submit('Old')
  assert.equal(await Promise.race([entered.promise,old]),true)
  const next = kernel.replace('New')
  assert.equal((await old).status,'replaced')
  assert.equal(app.calls.length,2)
  release.resolve()
  assert.equal((await next).status,'done')
  assert.deepEqual(seen.map(view => [view.goal,view.choices]),[['New',[]]])
  assert.equal(app.writes().length,0)
})

test('a late change may be observed without a second write, while a replaced indicator cannot prove success', async t => {
  const press = {action:'press',label:'Apply',expect:{label:'Grid',checked:true}}
  for (const replaced of [true,false]) {
    const {app,start} = await setup(t)
    app.controls.push({ref:'b',role:'button',label:'Apply',enabled:true})
    let reads = 0
    app.onRead = data => {
      if (app.writes().length && ++reads >= (replaced ? 1 : 2)) {
        data.controls[0].checked = true
        if (replaced) data.controls[0].ref = 'replacement'
      }
      return data
    }
    const outcome = await start({actions:[press]}).submit('Apply')
    assert.equal(outcome.status,replaced ? 'unverified' : 'done')
    assert.equal(outcome.verified,replaced ? 0 : 1)
    assert.equal(app.writes().length,1)
  }
})

test('neither an early done nor a changed postcondition during confirmation can finish the task', async t => {
  for (const ready of [false,true]) {
    const {app,start} = await setup(t)
    app.controls[0].checked = ready
    let asked = 0
    const kernel = start({model:async () => 'done', approve:async q => {
      asked++
      app.controls[0].checked = false
      return allow(q)
    }})
    assert.notEqual((await kernel.submit('Grid')).status,'done')
    assert.equal(asked,Number(ready))
    assert.equal(app.writes().length,0)
  }
})

test('effect values are copied before review and a revoked grant withdraws a pending question', async t => {
  const {app,host,start} = await setup(t)
  const revoke = new AbortController(), waiting = Promise.withResolvers()
  const kernel = start({invalidated:revoke.signal, approve:async (question,signal) => {
    waiting.resolve({question,signal})
    return new Promise(() => {})
  }})
  host.actions[0].checked = false
  const task = kernel.submit('Grid')
  const {question,signal} = await Promise.race([waiting.promise,task])
  assert.equal(question.label,'Check Grid')
  assert.match(question.detail,/PID 18 .*"A" \[1\]/)
  revoke.abort()
  assert.equal((await task).status,'stale')
  assert.equal(signal.aborted,true)
  assert.equal(app.writes().length,0)
})
