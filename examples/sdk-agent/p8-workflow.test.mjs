// External agent contract. Each process has its own state, even when
// every device starts its window, control and revision counters at one.
import assert from 'node:assert/strict'
import {test} from 'node:test'
import {createDesktopExperience,createDesktopWorkflow,openDesktop} from '@freedive/core/desktop'

const A=71, B=72
const step=(pid,goal='Check Compass')=>({pid,goal})
const allow=q=>({id:q.id,outcome:'allowed-once'})
const counts=r=>[r.completed,r.dispatched,r.receipts,r.verified]
const off=()=>({role:'check',ref:'1',label:'Compass',enabled:true,checked:false})
const rows=()=>[off(),{...off(),ref:'2',label:'Layers'},
  {role:'text',ref:'3',label:'Caption',enabled:true,value:''}]
const nextTurn=()=>new Promise(resolve=>setImmediate(resolve))

// Fail promptly if the run finishes without reaching the requested barrier.
function waitFor(job,gate){
  return Promise.race([gate.promise,job.then(()=>{throw Error('checkpoint not reached')})])
}

function fixture(t,options={}) {
  const books=new Map([A,B].map(pid=>[pid,{'1':rows(),'2':rows()}]))
  const app={books,opens:[],closed:[],selections:[],questions:[],events:[],progress:[],
    contexts:[],reads:[],writes:[],failures:[],watches:[]}
  let current
  app.workflow=createDesktopWorkflow({
    ...options,
    async open(pid,signal) {
      if(app.delayedOpen && pid===A)return app.delayedOpen(signal)
      const n=app.opens.push(pid)
      if(current)app.failures.push('prior session still open')
      current=n
      let revision=0,lease,approved
      const book=books.get(pid)
      const windows=Object.keys(book).map(window=>({window,title:'Private page '+window}))
      if(app.duplicate)windows[1].title='Ｐrivate page 1'
      app.select=(window)=>{approved=window}
      return openDesktop({pid:app.wrongPid ? B : pid,signal,transport:{
        async request(c) {
          const ack={id:c.id,ok:true}
          if(current!==n || (c.pid!==pid && !(app.wrongPid && c.op==='list')))app.failures.push('retired session')
          if(c.op==='list')return {...ack,windows}
          if(!approved || c.window!==approved)app.failures.push('outside grant')
          const controls=book[c.window]
          if(c.op==='read') {
            app.reads.push([pid,c.window])
            lease=++revision
            const reply={...ack,revision,panel:false,controls:structuredClone(controls)}
            await app.onRead?.(reply,n)
            return reply
          }
          const control=controls.find(r=>r.ref===c.ref)
          if(c.op!=='write' || !control?.enabled || c.revision!==lease || !lease)
            app.failures.push('stale write')
          lease=undefined
          app.writes.push([pid,c.window,control?.label])
          if(c.action==='check')control.checked=c.checked
          else if(c.action==='fill' && control.value==='')control.value=c.value
          else app.failures.push('invalid action')
          controls.reverse()
          await app.onWrite?.(control,n)
          return {...ack,delivered:true}
        },
        close() {
          if(current!==n)app.failures.push('double close')
          current=undefined
          app.closed.push(pid)
        },
      }})
    },
    async selectWindow(q,signal) {
      app.selections.push(q)
      const select=app.select
      const answer=app.onSelect ? await app.onSelect(q,signal) : {id:q.id,window:'1'}
      if(answer?.id===q.id && !signal.aborted)select(answer.window)
      return answer
    },
    async approve(q,signal) {
      app.questions.push(q)
      return app.onAsk ? app.onAsk(q,signal) : allow(q)
    },
    audit(event) {
      app.events.push(event)
      return app.onAudit?.(event)
    },
    live:{intervalMs:80,onContext:e=>app.contexts.push(e)},
    watchWindow(target,retire) {
      const visit={target,retire,closed:0}
      app.watches.push(visit)
      return ()=>{visit.closed++}
    },
    onProgress:p=>app.progress.push(p),
  })
  t.after(async()=>{
    await app.workflow.close()
    assert.deepEqual(app.failures,[])
    assert.deepEqual(app.closed,app.opens)
    assert.ok(app.watches.every(v=>v.closed===1))
    assert.doesNotMatch(JSON.stringify(app.events),/Private page|Compass|Layers|Caption|local-draft|"pid"|"window"|"ref"/u)
    assert.doesNotMatch(JSON.stringify(app.contexts),/Private page|local-draft|"ref"|"value"/u)
  })
  return app
}

for(const [name,second,window] of [['different apps',B,'1'],['same app',A,'2']])
  test('workflow reauthorizes on every visit · '+name,async t=>{
    const app=fixture(t)
    app.onSelect=q=>{
      if(q.stage===3) {
        // The device assigned a different token to the same presentation.
        // The application still retains the results of earlier writes.
        for(const r of app.books.get(A)['1'])r.ref='new-'+r.ref
      }
      return {id:q.id,window:q.stage===2?window:'1'}
    }
    const result=await app.workflow.submit([step(A),step(second),step(A,'Check Compass and Layers')])
    assert.equal(result.status,'done')
    assert.deepEqual(counts(result),[3,3,3,3])
    assert.deepEqual(app.opens,[A,second,A])
    assert.deepEqual(app.closed,app.opens)
    assert.deepEqual(app.selections.map(q=>[q.stage,...counts(q.progress)]),
      [[1,0,0,0,0],[2,1,1,1,1],[3,2,2,2,2]])
    assert.deepEqual(app.questions.map(q=>[q.stage,q.kind]),
      [[1,'action'],[1,'done'],[2,'action'],[2,'done'],[3,'action'],[3,'done']])
    assert.deepEqual(app.writes,[[A,'1','Compass'],[second,window,'Compass'],[A,'1','Layers']])
    assert.deepEqual(result.stages.map(s=>[s.stage,s.status,s.verified]),[[1,'done',1],[2,'done',1],[3,'done',1]])
    assert.equal(new Set(app.questions.map(q=>q.scope)).size,3)
    assert.equal(new Set([...app.questions,...app.selections].map(q=>q.id)).size,9)
    for(const events of [app.events,app.questions,app.selections,app.contexts,app.progress]){
      assert.ok(events.length>0)
      assert.ok(events.every(e=>e.taskId===result.taskId))
    }
    for(const n of [1,2,3]) {
      const events=app.events.filter(e=>e.stage===n)
      assert.deepEqual(events.filter(e=>e.phase.startsWith('window-')).map(e=>e.phase),
        ['window-asked','window-allowed','window-ended'])
      const action=app.questions.find(q=>q.stage===n && q.kind==='action')
      assert.deepEqual(events.filter(e=>e.id===action.id).map(e=>e.phase),
        ['asked','allowed','released','dispatch','receipt','verified'])
      assert.ok(app.contexts.some(e=>e.stage===n && e.controls.some(c=>c.label==='Compass' && c.checked)))
    }
  })

test('an initially satisfied stage advances without a synthetic write or verified count',async t=>{
  const app=fixture(t)
  app.books.get(A)['1'][0].checked=true
  const result=await app.workflow.submit([step(A),step(B,'Set Caption to "local-draft"')])
  assert.equal(result.status,'done')
  assert.deepEqual(counts(app.selections[1].progress),[1,0,0,0])
  assert.deepEqual(counts(result),[2,1,1,1])
  assert.deepEqual(app.questions.map(q=>q.kind),['done','action','done'])
  assert.deepEqual(app.writes,[[B,'1','Caption']])
  assert.equal(app.books.get(B)['1'].find(row=>row.role==='text').value,'local-draft')
})

for(const kind of ['window rejection','old window approval','old action approval','old completion approval'])
  test('a grant is valid once in one stage · '+kind,async t=>{
    const app=fixture(t)
    app.onSelect=q=>{
      if(q.stage===2 && kind==='window rejection')return {id:q.id}
      if(q.stage===2 && kind==='old window approval')return {id:app.selections[0].id,window:'1'}
      return {id:q.id,window:'1'}
    }
    app.onAsk=q=>q.stage===2 && q.kind==='action' && !kind.includes('window')
      ? allow(app.questions[kind==='old action approval'?0:1]) : allow(q)
    const result=await app.workflow.submit([step(A),step(B),step(A,'Check Layers')])
    assert.notEqual(result.status,'done')
    if(kind==='window rejection')assert.equal(result.status,'denied')
    assert.deepEqual(app.opens,[A,B])
    assert.deepEqual(counts(result),[1,1,1,1])
    assert.deepEqual(app.writes,[[A,'1','Compass']])
    if(kind.includes('window'))assert.ok(!app.reads.some(([pid])=>pid===B))
  })

for(const [command,status] of [['invalidate','stale'],['stop','cancelled'],['replace','replaced']])
  for(const phase of ['select','action','done'])
    test('revoke pending '+phase+' synchronously · '+command,{timeout:3000},async t=>{
      const app=fixture(t)
      const gate=Promise.withResolvers(),late=Promise.withResolvers()
      const hold=(q,signal)=>{
        if(q.stage!==2 || (q.kind??'select')!==phase)
          return q.kind ? allow(q) : {id:q.id,window:'1'}
        gate.resolve({q,signal})
        return late.promise // A prompt that ignores abort, even beyond replacement.
      }
      app.onSelect=hold
      app.onAsk=hold
      const run=app.workflow.submit([step(A),step(B),step(A,'Check Layers')])
      const {q,signal}=await waitFor(run,gate)
      const next=command==='replace' ? app.workflow.replace([step(A,'Check Layers')]) :
        app.workflow[command]()
      const wasRevoked=signal.aborted
      const [result,replacement]=await Promise.all([run,next])
      const n=phase==='done'?2:1
      const expected=[[A,'1','Compass']]
      if(n===2)expected.push([B,'1','Compass'])
      if(command==='replace') {
        assert.equal(replacement.status,'done')
        assert.notEqual(replacement.taskId,result.taskId)
        assert.deepEqual(counts(replacement),[1,1,1,1])
        expected.push([A,'1','Layers'])
      }
      assert.ok(wasRevoked)
      assert.equal(result.status,status)
      assert.deepEqual(counts(result),[1,n,n,n])
      const trace=app.events.length
      late.resolve(q.kind?allow(q):{id:q.id,window:'1'})
      await nextTurn()
      assert.equal(app.events.length,trace)
      assert.deepEqual(app.writes,expected)
      assert.deepEqual(app.opens,command==='replace'?[A,B,A]:[A,B])
      if(phase==='select')assert.ok(!app.reads.some(([pid])=>pid===B))
    })

test('replacement discards a late observation even with identical refs and revision numbers',
  {timeout:3000},async t=>{
    const app=fixture(t)
    const reading=Promise.withResolvers(),late=Promise.withResolvers()
    app.onRead=(_,n)=>{
      if(n===1){reading.resolve();return late.promise}
    }
    const job=app.workflow.submit([step(A)])
    await waitFor(job,reading)
    const fresh=app.workflow.replace([step(B)])
    late.resolve()
    const [old,result]=await Promise.all([job,fresh])
    assert.equal(old.status,'replaced')
    assert.deepEqual(counts(old),[0,0,0,0])
    assert.equal(result.status,'done')
    assert.deepEqual(app.writes,[[B,'1','Compass']])
    assert.ok(app.contexts.every(e=>e.taskId===result.taskId))
    assert.ok(app.questions.every(q=>q.taskId===result.taskId))
  })

test('stop drains the original receipt and never borrows proof from another window',
  {timeout:3000},async t=>{
    const app=fixture(t)
    const sent=Promise.withResolvers(),late=Promise.withResolvers()
    app.books.get(B)['1'][0].checked=true
    app.onWrite=()=>{sent.resolve();return late.promise}
    const job=app.workflow.submit([step(A),step(B)])
    await waitFor(job,sent)
    let settled=false
    const stopped=app.workflow.stop().then(()=>{settled=true})
    try{
      await nextTurn()
      assert.equal(settled,false)
      assert.deepEqual(app.closed,[])
      assert.deepEqual(app.opens,[A])
    }finally{late.resolve()}
    const result=await job
    await stopped
    assert.notEqual(result.status,'done')
    assert.deepEqual(counts(result),[0,1,1,0])
    assert.deepEqual(app.writes,[[A,'1','Compass']])
    assert.deepEqual(app.opens,[A])
  })

test('a wrong readback preserves the verified prefix and prevents the next grant',async t=>{
  const app=fixture(t)
  app.onWrite=control=>{if(control.label==='Layers')control.checked=false}
  const result=await app.workflow.submit([step(A,'Check Compass then check Layers'),step(B)])
  assert.equal(result.status,'unverified')
  assert.deepEqual(counts(result),[0,2,2,1])
  assert.equal(app.events.filter(e=>e.phase==='verified').length,1)
  assert.deepEqual(app.opens,[A])
  assert.deepEqual(app.writes,[[A,'1','Compass'],[A,'1','Layers']])
})

for(const at of ['window-allowed','released','finished','window-ended'])
  test('failed synchronous audit halts the sequence · '+at,async t=>{
    const app=fixture(t)
    app.onAudit=e=>{if(e.phase===at)return false}
    const result=await app.workflow.submit([step(A),step(B)])
    assert.equal(result.status,'audit-error')
    assert.deepEqual(app.opens,[A])
    if(at==='window-allowed')assert.deepEqual(app.reads,[])
    assert.equal(app.writes.length,at==='window-allowed'||at==='released'?0:1)
  })

test('a different PID with identical window titles cannot inherit a stage',async t=>{
  const app=fixture(t)
  app.wrongPid=true
  const result=await app.workflow.submit([step(A),step(B)])
  assert.notEqual(result.status,'done')
  assert.deepEqual(counts(result),[0,0,0,0])
  assert.deepEqual(app.opens,[A])
  assert.deepEqual(app.selections,[])
  assert.deepEqual(app.reads,[])
  assert.deepEqual(app.writes,[])
})

test('a duplicate normalized title cannot be resolved just by window order',async t=>{
  const app=fixture(t)
  app.duplicate=true
  const result=await app.workflow.submit([step(A),step(B)])
  assert.equal(result.status,'stale')
  assert.deepEqual(app.reads,[])
  assert.deepEqual(app.writes,[])
  assert.deepEqual(app.opens,[A])
})

test('a window notification can retire only the visit that registered it',{timeout:3000},async t=>{
  const app=fixture(t)
  const gate=Promise.withResolvers(),late=Promise.withResolvers()
  app.onAsk=(q,signal)=>{
    if(q.stage!==2)return allow(q)
    gate.resolve({signal,q})
    return late.promise
  }
  const run=app.workflow.submit([step(A),step(B),step(A,'Check Layers')])
  const {q,signal}=await waitFor(run,gate)
  const [first,second]=app.watches
  assert.deepEqual([first.target.pid,second.target.pid],[A,B])
  assert.deepEqual([first.closed,second.closed],[1,0])
  first.retire()
  assert.equal(signal.aborted,false)
  second.retire()
  assert.equal(signal.aborted,true)
  const result=await run
  late.resolve(allow(q))
  await nextTurn()
  assert.equal(result.status,'stale')
  assert.deepEqual(counts(result),[1,1,1,1])
  assert.deepEqual(app.writes,[[A,'1','Compass']])
})

test('a modal during the second app approval keeps the prior progress and retires the question',
  {timeout:3000},async t=>{
    const app=fixture(t)
    const late=Promise.withResolvers()
    let pending
    app.onAsk=(q,signal)=>{
      if(q.stage===1)return allow(q)
      pending={q,signal}
      return late.promise
    }
    app.onRead=(view,n)=>{if(n===2 && pending)view.panel=true}
    const result=await app.workflow.submit([step(A),step(B),step(A,'Check Layers')])
    assert.equal(pending.signal.aborted,true)
    late.resolve(allow(pending.q))
    await nextTurn()
    assert.equal(result.status,'stale')
    assert.deepEqual(counts(result),[1,1,1,1])
    assert.deepEqual(app.opens,[A,B])
    assert.deepEqual(app.writes,[[A,'1','Compass']])
    const last=app.contexts.at(-1)
    assert.deepEqual([last.stage,last.panel,last.changed,last.controls],[2,true,true,[]])
  })

test('an abandoned catalog request cannot stall replacement or adopt the new grant',
  {timeout:3000},async t=>{
    const app=fixture(t)
    const opening=Promise.withResolvers(),late=Promise.withResolvers()
    const second=Promise.withResolvers(),answer=Promise.withResolvers()
    const oldOps=[]
    // Reproduce an uncooperative adapter. It ignores the original signal
    // and returns a valid, still-open session after the user has moved on.
    const orphan=await openDesktop({pid:A,transport:{
      async request(c){
        oldOps.push(c.op)
        return {id:c.id,ok:true,windows:[{window:'1',title:'Private page 1'}]}
      },
      close(){oldOps.push('closed')},
    }})
    app.delayedOpen=signal=>{opening.resolve(signal);return late.promise}
    app.onAsk=(q,signal)=>{
      if(q.kind==='done')return allow(q)
      second.resolve(signal)
      return answer.promise.then(()=>allow(q))
    }
    const obsolete=app.workflow.submit([step(A)])
    const signal=await waitFor(obsolete,opening)
    const fresh=app.workflow.replace([step(B)])
    let timeout
    try {
      assert.equal(signal.aborted,true)
      const next=await Promise.race([second.promise,
        new Promise(resolve=>{timeout=setTimeout(resolve,600)})])
      assert.ok(next,'old catalog blocked the next approval')
      assert.equal((await obsolete).status,'replaced')
      late.resolve(orphan)
      await nextTurn()
      assert.deepEqual(oldOps,['list','closed'])
      assert.equal(next.aborted,false)
      assert.deepEqual(app.closed,[])
      answer.resolve()
      assert.equal((await fresh).status,'done')
      assert.deepEqual(app.selections.map(q=>q.pid),[B])
      assert.deepEqual(app.writes,[[B,'1','Compass']])
    } finally {
      clearTimeout(timeout)
      late.resolve(orphan)
      answer.resolve()
      await Promise.allSettled([obsolete,fresh])
      await orphan.close()
    }
  })

test('later caller mutations do not rewrite an admitted task',async t=>{
  const app=fixture(t)
  const stages=[step(A),step(B)]
  const run=app.workflow.submit(stages)
  stages[1].pid=A
  stages[1].goal='Check Layers'
  stages.push(step(B,'Check Layers'))
  const result=await run
  assert.equal(result.status,'done')
  assert.deepEqual(app.opens,[A,B])
  assert.deepEqual(app.writes,[[A,'1','Compass'],[B,'1','Compass']])
})

test('a promise cannot acknowledge the durable window approval',async t=>{
  const app=fixture(t)
  app.onAudit=e=>e.phase==='window-allowed' ? Promise.resolve(true) : true
  const result=await app.workflow.submit([step(A),step(B)])
  assert.equal(result.status,'audit-error')
  assert.deepEqual(app.reads,[])
  assert.deepEqual(app.writes,[])
  assert.deepEqual(app.opens,[A])
})

// P9. Grant A has two documents. B has the very same window numbers,
// titles, labels and device references. Only the trusted caller can map
// a newly authorized target to its own application and version partition.
const partition=new Map([[A,'trusted.editor.v1'],[B,'trusted.reader.v1']])
const script='Check Layers then check Compass'
const unordered='Goals: Check Compass; Check Layers'
const original=['Compass','Layers'],learned=['Layers','Compass']

async function history(t) {
  const memory=createDesktopExperience(),resolutions=[],hints=[]
  const app=fixture(t,{
    experienceFor(target) {
      resolutions.push([target.pid,target.window,app.events.at(-1)?.phase])
      const key=app.key(target)
      if (key) return {memory,application:key}
    },
    onOrderHint:h=>hints.push(h),
  })
  app.key=t=>partition.get(t.pid)
  function reset() {
    // Start new documents between workflows. Never reset a live session.
    for (const book of app.books.values()) for (const id of ['1','2'])
      book[id]=rows().filter(r=>r.role==='check')
    for (const list of [hints,resolutions,app.questions,app.writes,app.selections,app.contexts,app.reads]) list.length=0
    app.onSelect=q=>({id:q.id,window:q.stage===3?'2':'1'})
    app.onAsk=undefined
  }
  reset()
  app.onSelect=q=>({id:q.id,window:String(q.stage)})
  const result=await app.workflow.submit([step(A,script),step(A,script)])
  assert.deepEqual([result.status,...counts(result)],['done',2,4,4,4])
  assert.deepEqual(resolutions,[[A,'1','window-allowed'],[A,'2','window-allowed']])
  assert.deepEqual(hints,[])
  reset()
  return Object.assign(app,{memory,resolutions,hints,reset})
}

test('P9 revisit A after B keeps progress and recomputes priority under the fresh grant',async t=>{
  const app=await history(t)
  const r=await app.workflow.submit([A,B,A].map(pid=>step(pid,unordered)))
  assert.deepEqual([r.status,...counts(r)],['done',3,6,6,6])
  assert.deepEqual(app.resolutions,[[A,'1','window-allowed'],[B,'1','window-allowed'],[A,'2','window-allowed']])
  assert.deepEqual(app.writes.map(w=>w[2]),[...learned,...original,...learned])
  assert.deepEqual(app.selections.map(q=>counts(q.progress)),[[0,0,0,0],[1,2,2,2],[2,4,4,4]])
  assert.deepEqual(app.hints.map(h=>[h.taskId,h.stage,h.index]),[[r.taskId,1,1],[r.taskId,3,1]])
  assert.deepEqual(app.questions.filter(q=>q.orderHint).map(q=>[q.stage,q.step]),[[1,1],[3,1]])
  assert.equal(new Set(app.questions.map(q=>q.scope)).size,3)
  assert.equal(new Set(app.questions.map(q=>q.id)).size,9)
  assert.doesNotMatch(JSON.stringify([app.events,app.hints,app.contexts]),/trusted\.|"application"|"memory"/)
  assert.ok(app.contexts.every(e=>e.taskId===r.taskId))
})

test('P9 declining experience and changing the app version both restore request order',async t=>{
  const app=await history(t)
  const keys=[undefined,'trusted.editor.v2',partition.get(A)]
  for(const key of keys){
    app.reset()
    app.key=()=>key
    const r=await app.workflow.submit([step(A,unordered)])
    assert.equal(r.status,'done')
    assert.deepEqual(app.writes.map(w=>w[2]),key===partition.get(A)?learned:original)
    assert.equal(app.hints.length,Number(key===partition.get(A)))
  }
})

for(const refusal of ['selection','audit']){
  test('P9 never resolves an experience scope after failed window '+refusal,async t=>{
    const app=await history(t)
    if(refusal==='selection') app.onSelect=q=>({id:q.id})
    else app.onAudit=e=>e.phase!=='window-allowed'
    const r=await app.workflow.submit([step(A,unordered)])
    assert.equal(r.status,refusal==='selection'?'denied':'audit-error')
    assert.deepEqual([app.resolutions,app.reads,app.hints,app.writes],[[],[],[],[]])
  })
}

test('P9 scoped clear retires the current suggestion and preserves the completed stage',{timeout:3000},async t=>{
  const app=await history(t),paused=Promise.withResolvers(),late=Promise.withResolvers()
  app.onAsk=(q,signal)=>{
    if(!q.orderHint)return allow(q)
    paused.resolve({q,signal})
    return late.promise
  }
  const job=app.workflow.submit([step(B),step(A,unordered),step(B,'Check Layers')])
  const {q,signal}=await waitFor(job,paused)
  app.memory.clear(partition.get(A))
  late.resolve(allow(q))
  const r=await job
  assert.equal(signal.aborted,true)
  assert.deepEqual([r.status,...counts(r)],['stale',1,1,1,1])
  assert.deepEqual(app.writes,[[B,'1','Compass']])
  assert.equal(app.resolutions.length,2)
  app.reset()
  assert.equal((await app.workflow.submit([step(A,unordered)])).status,'done')
  assert.deepEqual(app.writes.map(w=>w[2]),original)
})

for(const answer of ['old-allow','old-correction','current-correction']){
  test('P9 a different stage cannot approve or correct the current priority · '+answer,async t=>{
    const app=await history(t)
    app.onAsk=q=>{
      if(!q.orderHint) return allow(q)
      const previous=app.questions[0]
      if(answer==='old-allow') return allow(previous)
      return {id:answer==='old-correction'?previous.id:q.id,outcome:'rejected',correction:'order'}
    }
    const r=await app.workflow.submit([step(B),step(A,unordered)])
    assert.deepEqual([r.status,...counts(r)],['denied',1,1,1,1])
    assert.deepEqual(app.writes,[[B,'1','Compass']])
    const corrected=answer==='current-correction'
    const events=app.events.filter(e=>e.taskId===r.taskId&&e.order==='correction')
    assert.deepEqual(events.map(e=>e.stage),corrected?[2]:[])
    app.reset()
    assert.equal((await app.workflow.submit([step(A,unordered)])).status,'done')
    assert.deepEqual(app.writes.map(w=>w[2]),corrected?original:learned)
  })
}
