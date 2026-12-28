import {test} from 'node:test'
import assert from 'node:assert/strict'
import {setImmediate as checkpoint} from 'node:timers/promises'
import {sourceHooks} from './source-hooks.mjs'
const hooks=sourceHooks()
const {createKernel}=await import('../src/core/index.ts')
hooks.deregister()

const goal='打开行号和自动换行'
const hint='Suggested next choice: '
const allow=q=>({id:q.id,outcome:'allowed-once'})
function choose({choices,goal}){
  const i=choices.findIndex(label=>goal.includes(label))
  return i>=0?'1:'+(i+1):choices.length?'blocked':'done'
}

// The device, transport, independent reader, and three model calls advance
// separately. A model sees descriptions only. The test never passes an action
// sequence to the kernel. setImmediate flushes work up to the closed gates.
function surface(t,{mode='overlap',labels=['行号','自动换行'],checked=[],maxAgeMs}={}){
  const epoch=new AbortController(),gates=[]
  const rows=labels.map((label,i)=>({label,key:'local-key-'+i,detail:'local-edit-'+i,continuity:'local-id-'+i}))
  const s={scope:'local-window',revision:4,checked:new Set(checked),epoch,rows,
    primary:[],reviews:[],plans:[],questions:[],effects:[],events:[],trace:[],views:[],
    gate(){
      const gate=Promise.withResolvers()
      gates.push(gate)
      return gate
    },
    async approve(q){return allow(q)},
    async plan(req){return choose(req)},
    async review(req){return choose(req)},
    async pick(req){return choose(req)},
  }
  const port={
    async observe({step}){
      const invalidated=new AbortController()
      s.trace.push('observe'+step)
      const candidates=s.rows.filter(r=>!s.checked.has(r.key)).map(r=>({...r}))
      const view={scope:s.scope,revision:s.revision,candidates,invalidated:invalidated.signal,
        successors:candidates.map(r=>({...r})),context:'Public view'}
      s.adjust?.(view,step)
      s.views.push({view,invalidated})
      return view
    },
    current:ref=>!epoch.signal.aborted&&ref.revision===s.revision&&ref.scope===s.scope,
    async revalidate(op){
      s.trace.push('preflight'+op.step)
      await s.preflight?.(op)
      return port.current(op)&&s.rows.some(r=>r.key===op.key&&r.detail===op.detail&&!s.checked.has(r.key))
    },
    async dispatch(op){
      s.checked.add(op.key)
      s.effects.push(op)
      s.trace.push('effective'+op.step)
      s.revision++
      s.rows.reverse()
      // The write itself retires the observation, not the task.
      s.views.at(-1).invalidated.abort()
      await s.transport?.(op)
      return {id:op.id,delivered:true,receipt:'local-receipt'}
    },
    async readback(op){
      await s.read?.(op)
      return {id:op.id,scope:s.scope,revision:s.revision,verified:s.checked.has(op.key)}
    },
  }
  s.port=port
  s.kernel=createKernel({port,watchContext:()=>epoch.signal,
    model(req,signal){s.primary.push(req);return s.pick(req,signal)},
    planner(req,signal){s.reviews.push(req);return s.review(req,signal)},
    lookahead:mode==='off'?undefined:{mode,maxAgeMs,model(req,signal){
      s.plans.push({req,signal})
      s.trace.push('planning')
      return s.plan(req,signal)
    }},
    approve(q,signal){s.questions.push(q);return s.approve(q,signal)},
    audit(e){s.events.push(e);s.trace.push(e.phase+e.step)},
  })
  t.after(async()=>{
    const drained=s.kernel.close()
    for(const gate of gates)gate.resolve()
    await drained
  })
  return s
}

for(const labels of [['行号','自动换行'],['自动换行','行号']]){
  test('only overlap changes the application during the same unfinished successor vote: '+labels.join(', '),async t=>{
    const pair=['serial','overlap'].map(mode=>surface(t,{mode,labels}))
    const gate=pair[0].gate()
    const results=pair.map(s=>{
      s.plan=async function*(req){
        yield choose(req)+'\n'
        await gate.promise
        s.trace.push('complete')
      }
      return s.kernel.submit(goal)
    })
    try{
      await checkpoint()
      assert.deepEqual(pair.map(s=>s.plans.length),[1,1])
      assert.deepEqual(pair.map(s=>s.checked.size),[0,1])
      assert.deepEqual(pair.map(s=>s.effects.length),[0,1])
      for(const s of pair){
        assert.equal(s.questions.length,1)
        assert.equal(s.plans[0].signal.aborted,false)
        assert.deepEqual(s.plans[0].req.history,[])
        assert.deepEqual(s.plans[0].req.choices,[labels[1]])
        assert.ok(Object.isFrozen(s.plans[0].req.choices))
        assert.ok(s.trace.indexOf('allowed1')<s.trace.indexOf('planning'))
      }
    }finally{gate.resolve()}
    for(const [i,r] of (await Promise.all(results)).entries()){
      const s=pair[i]
      assert.deepEqual([r.status,r.dispatched,r.receipts,r.verified],['done',2,2,2])
      assert.deepEqual(s.effects.map(op=>op.label),labels)
      assert.deepEqual(s.effects.map(op=>op.revision),[4,5])
      assert.equal(s.trace.indexOf('effective1')<s.trace.indexOf('complete'),i===1)
      assert.ok(s.trace.indexOf('planning')<s.trace.indexOf('effective1'))
      assert.ok(s.trace.indexOf('verified1')<s.trace.indexOf('observe2'))
      assert.ok(s.trace.indexOf('observe2')<s.trace.indexOf('asked2'))
      assert.deepEqual(s.questions.map(q=>q.kind),['action','action','done'])
      assert.equal(new Set(s.questions.map(q=>q.id)).size,3)
      for(const [step,op] of s.effects.entries()){
        assert.equal(op.id,s.questions[step].id)
        assert.equal('continuity' in op,false)
        assert.deepEqual(s.events.filter(e=>e.id===op.id).map(e=>e.phase),
          ['asked','allowed','released','dispatch','receipt','verified'])
      }
      assert.equal(s.plans.length,1)
      assert.ok(s.primary[1].context.includes(hint+'1.'))
      assert.equal(s.reviews[1].context,'Public view')
      assert.deepEqual(s.primary.map(r=>r.history),[[],[labels[0]],labels])
      assert.doesNotMatch(JSON.stringify([s.primary,s.reviews,s.plans[0].req,s.events]),/local-/)
    }
  })
}

test('a complete suggestion waits for receipt, independent evidence and a second approval',async t=>{
  const s=surface(t),receipt=s.gate(),evidence=s.gate(),approval=s.gate()
  s.transport=()=>receipt.promise
  s.read=()=>evidence.promise
  s.approve=async q=>q.step===2?approval.promise:allow(q)
  const result=s.kernel.submit(goal)
  await checkpoint()
  assert.deepEqual([s.plans.length,s.effects.length,s.views.length,s.questions.length],[1,1,1,1])
  receipt.resolve()
  await checkpoint()
  assert.equal(s.events.at(-1).phase,'receipt')
  assert.deepEqual([s.effects.length,s.views.length,s.questions.length],[1,1,1])
  evidence.resolve()
  await checkpoint()
  assert.deepEqual([s.effects.length,s.views.length,s.questions.length],[1,2,2])
  approval.resolve(allow(s.questions[0])) // replay of the first answer
  assert.equal((await result).status,'denied')
  assert.equal(s.effects.length,1)
})

test('a reordered suggestion points to its fresh position and has no vote against the current reviewers',async t=>{
  const s=surface(t,{labels:['行号','自动换行','空白符']})
  const r=await s.kernel.submit(goal+'和空白符')
  assert.equal(r.status,'done')
  assert.deepEqual(s.plans[0].req.choices,['自动换行','空白符'])
  assert.deepEqual(s.primary[1].choices,['空白符','自动换行'])
  assert.ok(s.primary[1].context.includes(hint+'2.'))
  assert.equal(s.reviews[1].context,'Public view')
  assert.deepEqual(s.effects.map(op=>op.label),['行号','空白符','自动换行'])
})

test('no authority comes from forecasting: reviewer veto, partial output or denial at either step',async t=>{
  for(const step of [1,2])for(const mode of ['veto','truncated','denied']){
    const s=surface(t),pause=s.gate()
    s.review=async function*(req){
      if(req.history.length!==step-1){yield choose(req);return}
      yield mode==='truncated'?'1:':mode==='veto'?'blocked':choose(req)
      await pause.promise
    }
    s.approve=async q=>q.step===step&&mode==='denied'?{id:q.id,outcome:'rejected'}:allow(q)
    const result=s.kernel.submit(goal)
    await checkpoint()
    assert.deepEqual([s.effects.length,s.plans.length],[step-1,step-1])
    pause.resolve()
    const r=await result
    assert.equal(r.status,({veto:'blocked',truncated:'model-error',denied:'denied'})[mode])
    assert.deepEqual([r.dispatched,r.verified,s.effects.length],[step-1,step-1,step-1])
  }
})

test('an incomplete or failed forecast cannot supply a fresh vote or mark the task done',async t=>{
  for(const reply of ['1:','done','blocked','error']){
    const s=surface(t)
    s.plan=async function*(){
      if(reply==='error'){yield '1:1\n';throw Error('lost stream')}
      yield reply
    }
    s.pick=async req=>req.history.length?'blocked':choose(req)
    const r=await s.kernel.submit(goal)
    assert.equal(s.plans.length,1)
    assert.equal(s.primary[1].context,'Public view')
    assert.deepEqual([r.status,r.verified,s.effects.length],['blocked',1,1])
  }
})

test('a same-label replacement, changed edit, changed identity or replan retires the hint',async t=>{
  for(const field of ['key','detail','continuity','label','replanned']){
    const s=surface(t)
    s.adjust=(view,step)=>{
      if(step!==2)return
      if(field==='replanned')view.replanned=true
      else view.candidates[0][field]+=' changed'
    }
    s.pick=async req=>req.history.length?'blocked':choose(req)
    const r=await s.kernel.submit(goal)
    assert.equal(s.plans.length,1)
    assert.equal(s.primary[1].context,'Public view',field)
    assert.deepEqual([r.status,s.questions.length,s.effects.length],['blocked',1,1])
  }
})

test('default, no eligible successor, missing identity, satisfied and ambiguous views never speculate',async t=>{
  for(const mode of ['off','ineligible','unbound','satisfied','ambiguous']){
    const s=surface(t,{mode:mode==='off'?'off':'overlap',checked:mode==='satisfied'?['local-key-1']:[]})
    s.adjust=view=>{
      if(mode==='ineligible')delete view.successors
      if(mode==='unbound'&&view.candidates.length)delete view.candidates[0].continuity
      if(mode==='ambiguous')view.candidates.push({...view.candidates[0],key:'other'})
    }
    const r=await s.kernel.submit(goal)
    assert.equal(s.plans.length,0,mode)
    assert.equal(r.status,mode==='ambiguous'?'invalid-view':'done',mode)
    assert.equal(s.effects.length,mode==='satisfied'?1:mode==='ambiguous'?0:2,mode)
  }
})

test('an unresponsive advisor loses only its suggestion, even when the provider ignores abort',async t=>{
  t.mock.timers.enable({apis:['setTimeout']})
  for (const mode of ['serial','overlap']) {
    const s=surface(t,{mode,maxAgeMs:250}), late=s.gate()
    s.plan=()=>late.promise
    const work=s.kernel.submit(goal)
    await checkpoint()
    assert.equal(s.effects.length,Number(mode==='overlap'))
    t.mock.timers.tick(250)
    await checkpoint()
    assert.equal(s.plans[0].signal.aborted,true)
    assert.equal(s.kernel.busy,false)
    late.resolve('1:1')
    const r=await work
    assert.deepEqual([r.status,r.dispatched,r.receipts,r.verified],['done',2,2,2])
    assert.ok(s.primary.every(req=>req.context==='Public view'))
    assert.equal(s.reviews.length,3)
    assert.equal(s.questions.length,3)
  }
})

test('invalid advice settings fail before any provider or device call',async t=>{
  for (const maxAgeMs of [0,1.5,-1,30001,NaN,Infinity]) {
    assert.throws(()=>surface(t,{maxAgeMs}),/invalid-lookahead/)
  }
  assert.throws(()=>surface(t,{mode:'auto'}),/invalid-lookahead/)
})

test('unknown delivery and failed verification retire the forecast without a retry',async t=>{
  for(const mode of ['receipt','verification']){
    const s=surface(t),late=s.gate()
    s.plan=()=>late.promise
    if(mode==='receipt')s.transport=async()=>{throw Error('unknown')}
    else s.read=async()=>{s.checked.clear()}
    const result=s.kernel.submit(goal)
    await checkpoint()
    assert.equal(s.plans[0].signal.aborted,true)
    late.resolve('1:1')
    const r=await result
    assert.deepEqual([r.status,r.dispatched,r.receipts,r.verified],['unverified',1,Number(mode==='verification'),0])
    assert.deepEqual([s.effects.length,s.questions.length,s.views.length],[1,1,1])
  }
})

test('a retired preflight discards approval and forecast before proposing the same step again',async t=>{
  const s=surface(t),late=s.gate()
  const check=s.port.revalidate
  s.port.revalidate=async op=>s.questions.length===1?false:check(op)
  s.port.allowReplan=()=>true
  s.adjust=view=>{
    if(s.views.length===1)view.revision=++s.revision
  }
  // Both attempts point at the same effect. Only the first suggests it.
  s.plan=async()=>s.plans.length===1?late.promise:'blocked'
  const result=s.kernel.submit(goal)
  await checkpoint()
  assert.equal(s.plans.length,2)
  assert.equal(s.plans[0].signal.aborted,true)
  assert.equal(s.kernel.busy,false)
  late.resolve('1:1')
  const r=await result
  assert.deepEqual([r.status,r.dispatched,r.receipts,r.verified],['done',2,2,2])
  assert.deepEqual(s.questions.map(q=>q.revision),[4,5,6,7])
  assert.notEqual(s.questions[0].id,s.questions[1].id)
  assert.equal(s.effects[0].id,s.questions[1].id)
  assert.deepEqual(s.events.filter(e=>e.id===s.questions[0].id).map(e=>e.phase),['asked','allowed','replanned'])
  assert.ok(s.primary.every(req=>req.context==='Public view'))
})

test('grant revocation interrupts either join without waiting for a late provider',async t=>{
  for(const mode of ['serial','overlap']){
    const s=surface(t,{mode}),late=s.gate()
    s.plan=()=>late.promise
    const result=s.kernel.submit(goal)
    await checkpoint()
    assert.equal(s.trace.at(-1),mode==='serial'?'planning':'verified1')
    s.epoch.abort()
    await checkpoint()
    assert.equal(s.plans[0].signal.aborted,true)
    assert.equal(s.kernel.busy,false)
    late.resolve('1:1')
    const r=await result
    const sent=Number(mode==='overlap')
    assert.deepEqual([r.status,r.dispatched,r.receipts,r.verified],['stale',sent,sent,sent])
    assert.deepEqual([s.primary.length,s.views.length,s.questions.length,s.effects.length],[1,1,1,sent])
  }
})

for(const when of ['preflight','transport']){
  test('late forecasts during '+when+' cannot outlive stop, replacement, grant, window or popup',async t=>{
    for(const mode of ['stop','replace','revoke','window','popup']){
      const s=surface(t),io=s.gate(),late=s.gate()
      const sent=Number(when==='transport')
      s[when]=()=>io.promise
      s.plan=()=>late.promise
      const result=s.kernel.submit(goal)
      await checkpoint()
      assert.equal(s.plans.length,1)
      assert.equal(s.effects.length,sent)
      let next
      if(mode==='stop')next=s.kernel.stop()
      if(mode==='replace')next=s.kernel.replace('新的任务')
      if(mode==='revoke')s.epoch.abort()
      if(mode==='window')s.scope='local-new-window'
      if(mode==='popup'){
        s.views.at(-1).invalidated.abort()
        if(sent)s.read=async()=>{throw Error('popup')}
      }
      await checkpoint()
      if(sent)assert.equal(s.views.length,1,'replacement must drain the receipt first')
      io.resolve()
      await checkpoint()
      assert.equal(s.plans[0].signal.aborted,true,mode)
      late.resolve('1:1')
      const r=await result
      if(mode==='replace'){
        assert.equal((await next).status,'blocked')
        assert.equal(s.primary.at(-1).context,'Public view')
        assert.deepEqual(s.primary.at(-1).history,[])
      }else await next
      assert.equal(r.status,mode==='stop'?'cancelled':mode==='replace'?'replaced':sent?'unverified':'stale',mode)
      assert.deepEqual([r.dispatched,r.receipts,r.verified],[sent,sent,0])
      assert.deepEqual([s.questions.length,s.effects.length],[1,sent])
    }
  })
}
