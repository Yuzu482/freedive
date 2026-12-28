// Public desktop host only. All input comes from this disposable transport.
import assert from 'node:assert/strict'
import {test} from 'node:test'
import {createDesktopHost,openDesktop} from '@freedive/core/desktop'

const allow=q=>({id:q.id,outcome:'allowed-once'})
const never=()=>new Promise(()=>{})
const tick=()=>new Promise(resolve=>setImmediate(resolve))

async function fixture(t,overrides={},providers={}) {
  const box={ref:'private-grid',label:'Grid',role:'check',enabled:true,checked:false}
  const text={ref:'private-text',label:'Caption',role:'text',enabled:true,value:'private-body'}
  const popup={ref:'private-popup',label:'Mode',role:'popup',enabled:true,
    value:'private-a',options:['private-a','private-b']}
  const device={box,text,popup,panel:false,permitted:true,perform:allow,
    controls:[box,text,popup,{ref:'private-more',role:'button',label:'Inspector',enabled:true},
      {ref:'private-flag',role:'check',label:'Grid active',enabled:false,checked:false}],
    region:{ref:'private-region',role:'text',label:'Sidebar',complete:true,items:['private-initial'],selected:[]},
    menu:{ref:'private-menu',scope:'window',path:['View','Grid'],label:'Grid',enabled:true},
    reads:[],writes:[],questions:[],events:[],frames:[],subscriptions:[],detached:0}
  const session=await openDesktop({pid:93,transport:{
    async request(c) {
      const ack={id:c.id,ok:true}
      if (c.op==='list') return {...ack,windows:[{window:'4',title:'private-title'}]}
      assert.equal(c.pid,93)
      assert.equal(c.window,'4')
      if (c.op==='read') {
        const revision=device.reads.push(c)
        const snapshot=structuredClone({...ack,revision,panel:device.panel,controls:device.controls,
          ...(c.observeRegions?{regions:[device.region]}:{}),...(c.menuPath?{menu:device.menu}:{})})
        await device.pause?.(revision)
        return snapshot
      }
      device.writes.push(c)
      assert.equal(c.ref,box.ref)
      assert.equal(c.revision,device.reads.length)
      assert.equal(c.action,'check')
      box.checked=c.checked
      return {...ack,delivered:true}
    },close(){},
  }})
  const options={session,window:'4',timeoutMs:2000,authorize:()=>device.permitted,
    approve:async(q,s)=>{device.questions.push({q,s});return device.perform(q,s)},
    audit:e=>{device.events.push(e)},
    live:{intervalMs:5000,subscribe(notify){
      device.subscriptions.push(notify)
      return ()=>{device.detached++}
    },onContext(frame){device.frames.push(frame)},...overrides}}
  const host=createDesktopHost({...options,...providers})
  t.after(async()=>{
    await host.close()
    await session.close()
    assert.equal(device.detached,device.subscriptions.length)
    assert.doesNotMatch(JSON.stringify([device.frames,device.events]),/private-|"ref"|"items"|"value"|"options"/)
  })
  return Object.assign(device,{host,options,notify:()=>device.subscriptions.at(-1)()})
}

test('a read burst is coalesced, reordering preserves approval and the final check still renews the lease',async t=>{
  const app=await fixture(t)
  app.perform=q=>{
    if (q.kind==='action') {
      app.controls.reverse()
      for (let i=0;i<100;i++) app.notify()
    }
    return allow(q)
  }
  const r=await app.host.submit('Turn on the grid')
  assert.deepEqual([r.status,r.dispatched,r.verified],['done',1,1])
  assert.equal(app.writes[0].revision,3) // initial, event, independent preflight
  assert.equal(app.frames[0].changed,true)
  assert.equal(app.frames.find(f=>f.revision===2).changed,false)
  assert.ok(app.frames.some(f=>f.changed && f.controls.some(c=>c.role==='check' && c.checked)))
  assert.ok(app.frames.every(f=>Object.isFrozen(f) && Object.isFrozen(f.controls) && f.controls.every(Object.isFrozen)))
  assert.equal(app.frames[0].controls.find(c=>c.role==='popup').optionCount,2)
  const old=app.reads.length
  for (const notify of app.subscriptions) notify()
  await tick()
  assert.equal(app.reads.length,old)
})

test('a wakeup during an in-flight read must win over a simultaneous approval',async t=>{
  const app=await fixture(t)
  const started=Promise.withResolvers(),release=Promise.withResolvers(),answer=Promise.withResolvers()
  app.pause=revision=>{
    if (revision===2) { started.resolve();return release.promise }
  }
  app.perform=()=>{app.notify();return answer.promise}
  const task=app.host.submit('Check Grid')
  await started.promise
  app.box.ref='private-replacement'
  for (let i=0;i<20;i++) app.notify()
  answer.resolve(allow(app.questions[0].q))
  release.resolve()
  const r=await task
  assert.deepEqual([r.status,r.dispatched,app.reads.length,app.questions[0].s.aborted],['stale',0,3,true])
  assert.equal(app.writes.length,0)
  assert.ok(app.events.some(e=>e.phase==='cancelled'))
  assert.ok(!app.events.some(e=>e.phase==='allowed'))
})

test('every approved projection is checked even when an idle reviewer never answers',async t=>{
  for (const [goal,update] of [
    ['Check Grid',a=>{a.panel=true}],
    ['Check Grid',a=>{a.box.enabled=false}],
    ['Check Grid',a=>{a.text.value='private-later'}],
    ['Check Grid',a=>{a.popup.value='private-b'}],
    ['Window menu View > Grid and verify Grid active is checked',a=>{a.menu.ref='private-new-menu'}],
    ['Click Inspector and verify Sidebar equals "Open"',a=>{a.region.items[0]='private-changed'}],
  ]) {
    const a=await fixture(t)
    a.perform=()=>{update(a);a.notify();return never()}
    const r=await a.host.submit(goal)
    assert.deepEqual([r.status,a.writes.length,a.questions.length,a.detached],['stale',0,1,1],goal)
    assert.equal(a.questions[0].s.aborted,true)
    assert.ok(a.frames.some(f=>f.revision===2 && f.changed))
    if (a.panel) assert.deepEqual(a.frames.at(-1).controls,[])
    assert.deepEqual(a.reads.map(c=>[c.menuPath,c.observeRegions]),Array(2).fill([
      goal.startsWith('Window menu')?['View','Grid']:undefined,goal.startsWith('Click')?true:undefined]))
  }
})

test('timer-only fallback invalidates a stale completion without replaying a verified edit',async t=>{
  const a=await fixture(t,{intervalMs:25,subscribe:undefined})
  a.perform=q=>{
    if (q.kind==='action') return allow(q)
    a.box.checked=false
    return never()
  }
  const r=await a.host.submit('Check Grid')
  assert.deepEqual([r.status,r.dispatched,r.receipts,r.verified],['stale',1,1,1])
  assert.deepEqual(a.questions.map(item=>item.q.kind),['action','done'])
  assert.equal(a.questions.at(-1).s.aborted,true)
  assert.equal(a.writes.length,1)
})

test('revocation prevents a queued read and cancels the outstanding question',async t=>{
  const a=await fixture(t)
  a.perform=()=>{a.permitted=false;a.notify();return never()}
  const r=await a.host.submit('Check Grid')
  assert.deepEqual([r.status,a.reads.length,a.writes.length,a.detached],['stale',1,0,1])
  assert.equal(a.questions[0].s.aborted,true)
})

test('stop detaches listeners and suppresses an abandoned observation and answer',async t=>{
  const app=await fixture(t)
  const started=Promise.withResolvers(),release=Promise.withResolvers(),answer=Promise.withResolvers()
  app.pause=rev=>{if(rev===2){started.resolve();return release.promise}}
  app.perform=()=>{app.box.ref='private-other';app.notify();return answer.promise}
  const task=app.host.submit('Check Grid')
  await started.promise
  const stopped=app.host.stop()
  release.resolve()
  answer.resolve(allow(app.questions[0].q))
  await stopped
  assert.equal((await task).status,'cancelled')
  assert.equal(app.detached,1)
  app.notify()
  await tick()
  assert.equal(app.reads.length,2)
  assert.equal(app.frames.length,1)
  assert.equal(app.writes.length,0)
})

test('a broken subscription cannot authorize and a display exception cannot block a valid operation',async t=>{
  const failed=await fixture(t,{subscribe(){throw Error('listener unavailable')}})
  assert.equal((await failed.host.submit('Check Grid')).status,'stale')
  assert.deepEqual([failed.questions.length,failed.writes.length],[0,0])
  const display=await fixture(t,{onContext(){throw Error('display closed')}})
  assert.equal((await display.host.submit('Check Grid')).status,'done')
  assert.equal(display.writes.length,1)
})

test('a replacement cannot inherit an old listener, approval or frame',async t=>{
  const app=await fixture(t)
  const asked=Promise.withResolvers(),answer=Promise.withResolvers()
  app.perform=()=>{asked.resolve();return answer.promise}
  const previous=app.host.submit('Check Grid')
  await asked.promise
  const oldNotify=app.subscriptions[0],prior=app.questions[0]
  app.perform=q=>{
    oldNotify()
    answer.resolve(allow(prior.q))
    return allow(q)
  }
  app.box.ref='private-next'
  const next=app.host.replace('Check Grid')
  assert.equal(prior.s.aborted,true)
  assert.equal((await previous).status,'replaced')
  assert.equal((await next).status,'done')
  assert.deepEqual(app.writes.map(w=>[w.ref,w.revision]),[['private-next',3]])
  assert.deepEqual(app.events.filter(e=>e.id===prior.q.id).map(e=>e.phase),['asked','cancelled'])
  assert.notEqual(prior.q.runId,app.questions[1].q.runId)
  assert.notEqual(prior.q.id,app.questions[1].q.id)
})

for (const pending of ['executor','reviewer','stream']) {
  test('one observer cancels a stale '+pending+' without an extra provider call',async t=>{
    const waiting=Promise.withResolvers()
    let primary=0,secondary=0,execution,review
    const app=await fixture(t,{},{
      async model(input,signal) {
        primary++
        execution=signal
        if (pending==='stream') return (async function*(){
          yield '1:'
          waiting.resolve()
          await never()
        })()
        if (pending==='executor') { waiting.resolve();return never() }
        return '1:1'
      },
      async planner(input,signal) {
        secondary++
        review=signal
        return pending==='reviewer'?never():'1:1'
      },
    })
    app.perform=q=>{waiting.resolve();return allow(q)}
    const task=app.host.submit('Check Grid')
    await waiting.promise
    await tick()
    assert.equal(app.subscriptions.length,1)
    app.box.ref='private-replaced'
    app.notify()
    const result=await task
    assert.equal(result.status,'stale')
    assert.deepEqual([app.questions.length,app.writes.length,app.detached],[pending==='reviewer'?1:0,0,1])
    assert.deepEqual([primary,secondary,execution.aborted,review.aborted],[1,1,true,true])
    assert.equal(app.frames.at(-1).changed,true)
  })
}

test('a provider result cannot open a question before a queued observation settles',async t=>{
  const provider=Promise.withResolvers(),started=Promise.withResolvers(),release=Promise.withResolvers()
  const app=await fixture(t,{},{
    model(){app.panel=true;app.notify();return provider.promise},
  })
  app.pause=rev=>{if(rev===2){started.resolve();return release.promise}}
  const task=app.host.submit('Check Grid')
  await started.promise
  provider.resolve('1:1')
  await tick()
  assert.equal(app.questions.length,0)
  release.resolve()
  assert.equal((await task).status,'stale')
  assert.equal(app.questions.length,0)
  assert.equal(app.writes.length,0)
})

test('malformed live options fail before inspection or approval',async t=>{
  const a=await fixture(t)
  await a.host.close()
  for (const live of [null,false,[],{intervalMs:24},{intervalMs:5001},{intervalMs:51.2},
    {subscribe:42},{onContext:'display'}])
    assert.throws(()=>createDesktopHost({...a.options,live}),{code:'invalid'})
  assert.deepEqual([a.reads.length,a.questions.length],[0,0])
})
