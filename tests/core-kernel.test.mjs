import {test} from 'node:test'
import assert from 'node:assert/strict'
import {setImmediate as tick} from 'node:timers/promises'
import {sourceHooks} from './source-hooks.mjs'
const hooks=sourceHooks()
const {createKernel,textModel}=await import('../src/core/index.ts')
hooks.deregister()

const permit=q=>({id:q.id,outcome:'allowed-once'})
const forever=()=>new Promise(()=>{})
const pick=async req=>req.choices.length?'1:1':'done'
const item=(key,label)=>({key,label,detail:'local-only '+key})
function fixture(options={},edits={}){
  const state={revision:0,scope:'private-scope',items:[item('hidden-key','Open')]}
  const events=[],questions=[],writes=[],views=[]
  const port={
    async observe(){
      const controller=new AbortController()
      views.push(controller)
      return {scope:state.scope,revision:state.revision,candidates:state.items,context:'Public summary',
        invalidated:controller.signal,token:'private-token'}
    },
    current:ref=>ref.scope===state.scope && ref.revision===state.revision,
    revalidate:async op=>port.current(op) && state.items.some(i=>i.key===op.key&&i.detail===op.detail),
    async dispatch(op,signal){
      assert.ok(Object.isFrozen(op))
      assert.ok(!signal.aborted && port.current(op))
      writes.push(op)
      state.revision++
      state.items=state.items.filter(i=>i.key!==op.key)
      views.at(-1).abort()
      return {id:op.id,delivered:true,receipt:'private-receipt'}
    },
    async readback(op,receipt){
      assert.equal(receipt,'private-receipt')
      return {id:op.id,scope:state.scope,revision:state.revision,verified:!state.items.some(i=>i.key===op.key)}
    },
    ...edits,
  }
  const kernel=createKernel({port,model:pick,approve:async q=>{questions.push(q);return permit(q)},
    audit:event=>{events.push(event)},...options})
  return {kernel,state,port,events,questions,writes,views}
}

test('a queue can withdraw only its own unsent attempt, never an ambiguous driver error',async()=>{
  let previous
  const f=fixture({},{
    async dispatch(op,signal,withdraw){
      await Promise.resolve()
      if(previous)previous()
      previous=withdraw
      withdraw()
    },
    allowReplan(){assert.fail('there is no retry after release')},
  })
  const first=await f.kernel.submit('expires before the send')
  assert.deepEqual([first.status,first.dispatched,first.receipts,first.verified],['stale',0,0,0])
  assert.equal(f.events.at(-1).dispatched,0)
  const second=await f.kernel.submit('stale callback from another attempt')
  assert.deepEqual([second.status,second.dispatched,second.receipts,second.verified],['unverified',1,0,0])
  assert.equal(f.events.at(-1).dispatched,1)
  assert.equal(f.questions.length,2)
  assert.notEqual(f.questions[0].id,f.questions[1].id)
  await f.kernel.close()
})

test('a retired preflight needs a newer view and cannot spend another replan',async()=>{
  for (const mode of ['same','changed','again','exception']) {
    const f=fixture()
    const observe=f.port.observe
    let checks=0,asked=0
    f.port.observe=async()=>{
      if (checks && mode!=='same') f.state.revision++
      return observe()
    }
    f.port.revalidate=async()=>{
      checks++
      if (mode==='exception') throw Error('offline')
      return checks===2 && mode==='changed'
    }
    f.port.allowReplan=()=>{asked++;return true}
    const result=await f.kernel.submit('one operation')
    assert.equal(result.status,mode==='changed'?'done':'stale',mode)
    assert.equal(asked,mode==='exception'?0:1)
    assert.equal(f.events.filter(e=>e.phase==='replanned').length,asked)
    assert.equal(checks,mode==='same'||mode==='exception'?1:2)
    assert.equal(result.dispatched,mode==='changed'?1:0)
    assert.equal(new Set(f.questions.map(q=>q.id)).size,f.questions.length)
    assert.ok(!f.events.some(e=>e.id===f.questions[0].id&&e.phase==='released'))
    if(mode==='changed') {
      assert.equal(f.writes[0].id,f.questions[1].id)
      assert.deepEqual(f.questions.at(-1).history,['Open'])
    }
    await f.kernel.close()
  }
})

test('a replan hook is not a recovery for denial, disagreement, uncertain delivery or failed readback',async()=>{
  for(const mode of ['denied','disagreement','delivery','readback']){
    let called=false
    const f=fixture(mode==='denied'?{approve:async q=>({id:q.id,outcome:'rejected'})}:
      mode==='disagreement'?{planner:async()=>'done'}:{})
    f.port.allowReplan=()=>{called=true;return true}
    if(mode==='delivery') f.port.dispatch=async()=>{throw Error('lost')}
    if(mode==='readback') f.port.readback=async()=>{throw Error('lost')}
    const result=await f.kernel.submit('one operation')
    assert.notEqual(result.status,'done')
    assert.equal(called,false)
    assert.equal(f.events.filter(e=>e.phase==='replanned').length,0)
    assert.equal(result.dispatched,mode==='delivery'||mode==='readback'?1:0)
    await f.kernel.close()
  }
})

test('the public core runs a changing surface with a streaming model and no DSH',async()=>{
  const requests=[]
  const model=textModel(async function*(prompt){
    const req=JSON.parse(prompt.slice(prompt.indexOf('\n')+1))
    requests.push(req)
    assert.doesNotMatch(prompt,/private-|local-only|hidden-/)
    if(req.choices.length){yield '1:';yield String(req.choices.length)}
    else yield 'done'
  })
  const {kernel,state,events,questions,writes}=fixture({model})
  state.items.push(item('hidden-other','Prepare'))
  const result=await kernel.submit('demo')
  assert.deepEqual(result,{runId:result.runId,status:'done',dispatched:2,receipts:2,verified:2})
  assert.deepEqual(requests.map(r=>r.history),[[],['Prepare'],['Prepare','Open']])
  assert.deepEqual(requests.map(r=>r.choices),[['Open','Prepare'],['Open'],[]])
  assert.deepEqual(writes.map(w=>w.key),['hidden-other','hidden-key'])
  assert.deepEqual(questions.map(q=>q.kind),['action','action','done'])
  assert.equal(questions[0].detail,'local-only hidden-other')
  assert.equal(new Set(questions.map(q=>q.id)).size,3)
  assert.doesNotMatch(JSON.stringify(events),/demo|hidden-|private-|local-only|Public|Prepare|Open/)
  assert.ok(events.every(e=>Object.isFrozen(e)&&e.runId===result.runId))
  for(const op of writes)assert.deepEqual(events.filter(e=>e.id===op.id).map(e=>e.phase),
    ['asked','allowed','released','dispatch','receipt','verified'])
  assert.equal(events.at(-1).status,'done')
})

test('two models share the same view and can overlap review, never dispatch on a partial plan',async()=>{
  const barrier=Promise.withResolvers(),seen=[]
  const {kernel,writes,questions}=fixture({
    model:async req=>{seen.push(req);return pick(req)},
    planner:async function*(req){
      seen.push(req)
      if(req.history.length){yield 'done';return}
      yield '1:1\n'
      await barrier.promise
    },
  })
  const result=kernel.submit('test')
  await tick()
  assert.equal(questions.length,1)
  assert.equal(writes.length,0)
  assert.deepEqual(seen[0],seen[1])
  assert.ok(Object.isFrozen(seen[0].choices))
  barrier.resolve()
  assert.equal((await result).status,'done')
  assert.equal(writes.length,1)
})

test('disagreement or a late planner failure withdraws the question without waiting for an answer',async()=>{
  for(const vote of ['1:2','blocked','1:']){
    const plan=Promise.withResolvers()
    let pending
    const {kernel,state,writes,events}=fixture({planner:()=>plan.promise,approve:(_q,s)=>{pending=s;return forever()}})
    state.items.push(item('second','Close'))
    const result=kernel.submit('demo')
    await tick()
    assert.equal(pending.aborted,false)
    plan.resolve(vote)
    await tick()
    if(!pending.aborted)await kernel.stop()
    assert.equal((await result).status,({'1:2':'disagreement',blocked:'blocked','1:':'model-error'})[vote])
    assert.equal(pending.aborted,true)
    assert.deepEqual(events.filter(e=>e.id).map(e=>e.phase),['asked','cancelled'])
    assert.equal(writes.length,0)
  }
})

test('changed scope, duplicate presentation, edited local value or mismatched consent blocks a write',async()=>{
  for(const reason of ['scope','ambiguous','value','prior','refused','revoked']){
    const {kernel,state,views,writes}=fixture({approve:async q=>{
      if(reason==='scope')state.scope='another'
      if(reason==='value')state.items[0].detail='edited'
      if(reason==='revoked')views.at(-1).abort()
      if(reason==='prior')return {...permit(q),id:'earlier'}
      if(reason==='refused')return {id:q.id,outcome:'rejected'}
      return permit(q)
    }})
    if(reason==='ambiguous')state.items.push(item('other','Ｏpen '))
    const r=await kernel.submit('test')
    assert.equal(r.status,reason==='ambiguous'?'invalid-view':['prior','refused'].includes(reason)?'denied':'stale')
    assert.equal(writes.length,0)
  }
})

test('view invalidation closes both action and completion questions',async()=>{
  for(const done of [true,false]){
    let pending
    const {kernel,state,views,writes,events}=fixture({approve:(_q,s)=>{pending=s;return forever()}})
    if(done)state.items=[]
    const result=kernel.submit('demo')
    await tick()
    views.at(-1).abort()
    await tick()
    const revoked=pending.aborted
    await kernel.stop()
    assert.equal(revoked,true)
    assert.equal((await result).status,'stale')
    assert.deepEqual(events.filter(e=>e.id).map(e=>e.phase),['asked','cancelled'])
    assert.equal(writes.length,0)
  }
})

test('an old or foreign observation cannot certify a receipt and the kernel never retries',async()=>{
  for(const scenario of ['id','scope','revision','negative','receipt','failure']){
    const {kernel,port,writes,events}=fixture()
    const read=port.readback
    if(scenario==='receipt')port.dispatch=async op=>({id:'previous-id',delivered:true})
    else port.readback=async(op,r)=>{
      if(scenario==='failure')throw Error('private-port-error')
      const proof=await read(op,r)
      if(scenario==='negative')proof.verified=false
      if(scenario==='revision')proof.revision=op.revision
      if(scenario==='id')proof.id='other'
      if(scenario==='scope')proof.scope='elsewhere'
      return proof
    }
    const r=await kernel.submit('test')
    assert.equal(r.status,'unverified')
    assert.equal(r.dispatched,1)
    assert.equal(r.verified,0)
    assert.equal(r.receipts,scenario==='receipt'?0:1)
    assert.ok(writes.length<=1)
    assert.doesNotMatch(JSON.stringify([events,r]),/private-/)
  }
})

test('audit failure closes the writer, including an asynchronous audit callback',async()=>{
  for(const phase of ['asked','released','dispatch','receipt','finished']){
    const {kernel,writes}=fixture({audit:e=>{
      if(e.phase!==phase)return
      if(phase==='released')return Promise.reject(Error('offline'))
      throw Error('offline')
    }})
    const result=await kernel.submit('test')
    assert.equal(result.status,'audit-error')
    assert.equal(writes.length,Number(['receipt','finished'].includes(phase)))
    assert.throws(()=>kernel.submit('next'),/closed-kernel/)
  }
})

test('a replacement revokes pending consent and does not inherit the first answer',async()=>{
  const first=Promise.withResolvers()
  let old
  const {kernel,writes}=fixture({approve:async q=>{
    if(!old){old=q;return first.promise}
    return permit(old)
  }})
  const a=kernel.submit('one')
  await tick()
  assert.throws(()=>kernel.submit('busy'),/busy-kernel/)
  const b=kernel.replace('two')
  first.resolve(permit(old))
  assert.equal((await a).status,'replaced')
  assert.equal((await b).status,'denied')
  assert.notEqual((await a).runId,(await b).runId)
  assert.equal(writes.length,0)
})

test('synchronous close during replacement cannot start an orphaned run',async()=>{
  const {kernel,writes,views}=fixture({approve:async(q,s)=>{
    if(q.goal!=='old')return permit(q)
    s.addEventListener('abort',()=>{void kernel.close()},{once:true})
    return forever()
  }})
  const first=kernel.submit('old')
  await tick()
  const second=kernel.replace('new')
  assert.equal((await first).status,'replaced')
  assert.equal((await second).status,'cancelled')
  assert.equal(views.length,1)
  assert.equal(writes.length,0)
})

test('a replacement drains an in-flight write, then starts with a new observation',async()=>{
  const pending=Promise.withResolvers()
  const {kernel,port,writes,views}=fixture()
  const send=port.dispatch
  port.dispatch=async(...args)=>{const value=await send(...args);await pending.promise;return value}
  const a=kernel.submit('one')
  await tick()
  const b=kernel.replace('two')
  await tick()
  assert.equal(views.length,1)
  pending.resolve()
  assert.equal((await a).status,'replaced')
  assert.equal((await a).verified,0)
  assert.equal((await b).status,'done')
  assert.equal(views.length,2)
  assert.equal(writes.length,1)
})

test('stop can abandon a stalled readback without certifying a late reply',async()=>{
  const pending=Promise.withResolvers()
  const {kernel,port,events}=fixture()
  const read=port.readback
  port.readback=async(...args)=>{const proof=await read(...args);await pending.promise;return proof}
  const result=kernel.submit('one')
  await tick()
  const stopped=kernel.stop()
  await tick()
  const busy=kernel.busy
  pending.resolve()
  await stopped
  assert.equal(busy,false)
  const r=await result
  assert.deepEqual([r.status,r.dispatched,r.receipts,r.verified],['cancelled',1,1,0])
  assert.equal(events.some(e=>e.phase==='verified'),false)
})

test('observation disclosure checks authority before each model call, including after audit',async()=>{
  for(const when of ['observed','primary']){
    const calls=[]
    const {kernel,state,writes}=fixture({
      audit(e){if(when==='observed'&&e.phase==='observed')state.revision++},
      async model(){calls.push('primary');state.revision++;return '1:1'},
      async planner(){calls.push('secondary');return '1:1'},
    })
    const result=await kernel.submit('one')
    assert.deepEqual(calls,when==='observed'?[]:['primary'])
    assert.equal(result.status,'stale')
    assert.equal(writes.length,0)
  }
})

test('synchronous revocation within the last port check cannot cross dispatch',async()=>{
  let last=false
  const {kernel,views,writes}=fixture({audit:e=>{if(e.phase==='dispatch')last=true}},{
    current(){if(last)views.at(-1).abort();return true},
  })
  const result=await kernel.submit('test')
  assert.equal(writes.length,0)
  assert.equal(result.status,'stale')
})

test('a disconnect while answering still pairs the question with a cancellation',async()=>{
  const {kernel,port,events}=fixture({
    approve:async q=>{port.current=()=>{throw Error('private-disconnect')};return permit(q)},
  })
  assert.notEqual((await kernel.submit('test')).status,'done')
  assert.deepEqual(events.filter(e=>e.id).map(e=>e.phase),['asked','cancelled'])
})

test('nested replacement during abort cannot orphan a queued action',async()=>{
  let nested
  const {kernel,views,writes}=fixture({approve:async(q,s)=>{
    if(q.goal!=='old')return permit(q)
    s.addEventListener('abort',()=>{nested=kernel.replace('inner')},{once:true})
    return forever()
  }})
  const first=kernel.submit('old')
  await tick()
  const next=kernel.replace('outer')
  await kernel.stop()
  assert.deepEqual((await Promise.all([first,next,nested])).map(r=>r.status),['replaced','replaced','cancelled'])
  assert.equal(views.length,1)
  assert.equal(writes.length,0)
})

test('the next observation must respect the readback revision and original scope',async()=>{
  for(const reason of ['older','scope','repeat','budget']){
    const {kernel,port,state,writes,questions}=fixture({limit:1})
    const observe=port.observe
    port.observe=async(...args)=>{
      const view=await observe(...args)
      if(args[0].step===1)return view
      state.items.push(item(reason==='repeat'?'hidden-key':'another','Continue'))
      if(reason==='older')view.revision=--state.revision
      if(reason==='scope')view.scope=state.scope='new-scope'
      return view
    }
    const r=await kernel.submit('test')
    assert.equal(r.status,({older:'stale',scope:'stale',repeat:'duplicate',budget:'limit'})[reason])
    assert.equal(r.verified,1)
    assert.equal(writes.length,1)
    assert.equal(questions.length,1)
  }
})

test('a deadline closes a stalled model and a fresh run has an empty history',async t=>{
  t.mock.timers.enable({apis:['setTimeout']})
  const {kernel,writes}=fixture({timeoutMs:3000,model:async req=>{
    if(req.goal==='first')return forever()
    if(req.choices.length)assert.deepEqual(req.history,[])
    return pick(req)
  }})
  const a=kernel.submit('first')
  await tick()
  t.mock.timers.tick(3001)
  assert.equal((await a).status,'timeout')
  assert.equal(writes.length,0)
  assert.equal((await kernel.submit('second')).status,'done')
  assert.equal(writes.length,1)
})

test('a dispatch audit is only intent if synchronous cancellation prevents the call',async()=>{
  const log=[]
  const {kernel,writes}=fixture({audit(e){
    log.push(e)
    if(e.phase==='dispatch')void kernel.stop()
  }})
  assert.equal((await kernel.submit('one')).status,'cancelled')
  assert.equal(writes.length,0)
  assert.equal(log.at(-1).phase,'finished')
  assert.equal(log.at(-1).dispatched,0)
})
