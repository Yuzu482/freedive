// P9 black-box corpus. No imports from the project tree, device state, files
// or network. The preference oracle is used only after each visit returns.
import assert from 'node:assert/strict'
import {test} from 'node:test'
import {createDesktopExperience,createDesktopHost,openDesktop} from '@freedive/core/desktop'

const A='trusted.app.A',B='trusted.app.B'
const fixture=(options={})=>createDesktopExperience(options)
const reverse=([x,y])=>[y,x]
const sampleSize=16

// Fixed seed so failures reproduce. None of the subjects encode their rank.
function situations() {
  let seed=72109
  const pick=words=>words[(seed=Math.imul(1664525,seed)+1013904223>>>0)%words.length]
  const english=['Polar','Lantern','Harbor','Quartz','Valley','Pebble','Cinder','Lunar','Amber']
  const chinese=['索引','风场','梯度','蓝图','纸张','透视','纹理','水面','星图']
  return Array.from({length:sampleSize},(_,id)=>{
    const names=id%2 ? chinese : english
    const suffix=id%2 ? ['边界','色带','光照'] : [' Edges',' Curves',' Layers']
    const labels=suffix.map(part=>pick(names)+part)
    if (seed%3) labels.reverse()
    return {pair:labels.slice(0,2),other:labels[2],zh:!!(id%2),inverse:!!(id&2)}
  })
}
const cases=situations()

let serial=0
// Each visit is a new process, catalog, session, controller and approval
// namespace, including visits that share a trusted application scope.
async function visit(s,{memory,app=A,order=s.pair,script=false,local=false,initial=[],
                        duplicate=false,fault,answer,atAsk}={}) {
  const pid=500+ ++serial,window=String(pid+300),title='Document '+pid
  const rows=[...s.pair,s.other].map((label,i)=>({
    label,ref:'private-ref-'+pid+'-'+i,role:'check',enabled:true,
    checked:initial.includes(label)?!s.inverse:s.inverse,
  }))
  if (duplicate) rows.push({...rows[0],ref:'private-other-'+pid})
  const events=[],questions=[],hints=[],writes=[],requests=[],faults=[]
  let revision=0,lease=0
  const session=await openDesktop({pid,transport:{
    async request(c) {
      const ack={id:c.id,ok:true}
      if(c.op==='list') return {...ack,windows:[{window,title}]}
      if(c.pid!==pid||c.window!==window||c.observeRegions) faults.push('unexpected scope')
      if(c.op==='read') {
        lease=++revision
        const controls=structuredClone(rows)
        const i=(pid+revision)%controls.length
        controls.push(...controls.splice(0,i))
        if((pid+revision)%2) controls.reverse()
        return {...ack,controls,revision,panel:false}
      }
      const row=rows.find(r=>r.ref===c.ref)
      const q=questions.at(-1)
      if(c.op!=='write'||!row?.enabled||!lease||c.revision!==lease||
         c.action!=='check'||c.checked===s.inverse||!order.includes(row?.label)||
         events.at(-1)?.phase!=='dispatch'||events.at(-1).id!==q?.id||
         q?.kind!=='action'||!q.detail.includes(row.label)) {
        faults.push('unapproved or ineligible write')
        return {...ack,delivered:false}
      }
      lease=0
      writes.push(row.label)
      // A successful receipt without a matching effect on the second edit.
      if(fault!=='no-effect'||writes.length!==2) row.checked=c.checked
      return {...ack,delivered:true}
    },
    close(){},
  }})
  const choose=async request=>{
    requests.push(request)
    return request.choices.length?'1:1':'done'
  }
  const host=createDesktopHost({
    session,window,authorize:t=>t.pid===pid&&t.window===window&&t.title===title,
    ...(memory?{experience:{memory,application:app}}:{}),
    ...(local?{}:{model:choose,planner:choose}),
    onOrderHint:hint=>hints.push(hint),
    async approve(q,signal) {
      questions.push(q)
      atAsk?.(q,signal,rows)
      return answer?.(q)??{id:q.id,outcome:'allowed-once'}
    },
    audit(event) {
      events.push(event)
      if(fault==='audit'&&event.phase==='finished') return false
    },
  })
  const clauses=order.map(label=>(s.inverse?'Uncheck ':'Check ')+label)
  const goal=script ? clauses.join(' then ') : s.zh ?
    '目标：'+order.map(label=>label+(s.inverse?'未勾选':'已勾选')).join('；') :
    'Goals: '+clauses.join('; ')
  try {
    const started=performance.now()
    const r=await host.submit(goal)
    const elapsed=performance.now()-started
    assert.deepEqual(faults,[])
    assert.equal(new Set(questions.map(q=>q.id)).size,questions.length)
    assert.deepEqual([r.dispatched,r.receipts],[writes.length,writes.length])
    assert.equal(r.verified,events.filter(e=>e.phase==='verified').length)
    for (const e of events.filter(e=>e.phase==='dispatch')) {
      assert.deepEqual(events.filter(a=>a.id===e.id).map(a=>a.phase).slice(0,5),
        ['asked','allowed','released','dispatch','receipt'])
    }
    const localOnly=JSON.stringify([events,hints])
    for (const label of [...s.pair,s.other,title,app,'private-ref-']) {
      assert.ok(!localOnly.includes(label),'audit or hint leaked '+label)
    }
    const prompts=JSON.stringify(requests)
    for (const label of [s.other,title,app,'private-ref-']) assert.ok(!prompts.includes(label))
    if(r.status==='done'){
      assert.equal(r.verified,writes.length)
      assert.equal(revision,3*writes.length+2)
      assert.equal(requests.length,local?0:2*(writes.length+1))
      assert.deepEqual(rows.map(r=>r.checked),[!s.inverse,!s.inverse,s.inverse])
    }
    return {status:r.status,writes,hints,elapsed,reads:revision,calls:requests.length,
      questions:questions.length,verified:r.verified}
  } finally {await host.close();await session.close()}
}

function completed(r,expected,hinted=false) {
  assert.equal(r.status,'done')
  assert.deepEqual(r.writes,expected)
  assert.equal(r.hints.length,Number(hinted))
  if (hinted) {
    const [h]=r.hints
    assert.equal(h.index,1)
    assert.ok(h.support>=2&&h.confidence>0&&h.confidence<=1)
  }
}

async function teach(s,memory,order=reverse(s.pair),n=2,app=A) {
  for(let i=0;i<n;i++) completed(await visit(s,{memory,app,script:true,order,local:i%2===0}),order)
}

function summary(rows) {
  const sum=f=>rows.reduce((n,r)=>n+Number(f(r)),0)
  const times=rows.map(r=>r.elapsed).sort((a,b)=>a-b)
  const percentile=p=>+times[Math.ceil(p*times.length)-1].toFixed(3)
  return {visits:rows.length,firstMatches:sum(r=>r.hit),promoted:sum(r=>r.hints.length),
    wrongPromotions:sum(r=>r.hints.length&&!r.hit),reads:sum(r=>r.reads),
    selectorCalls:sum(r=>r.calls),p50Ms:percentile(.5),p95Ms:percentile(.95)}
}

test('P9 paired fresh visits · unchanged preference and reversal after user feedback',async t=>{
  const sets={off:[],on:[],drift:[],corrected:[],foreign:[]}
  // Alternate the baseline and memory arms. Half of the goals already list
  // the preferred action first. A reversal is deliberately out of sample.
  for (const [i,s] of cases.entries()) {
    const memory=fixture(),preferred=reverse(s.pair)
    await teach(s,memory)
    const order=i%4<2?s.pair:preferred
    for (const group of i%2?['off','on']:['on','off']) {
      const on=group==='on'
      const r=await visit(s,{order,memory:on?memory:undefined})
      completed(r,on?preferred:order,on&&order!==preferred)
      sets[group].push({...r,hit:r.writes[0]===preferred[0]})
    }
    const other=await visit(s,{memory,app:B})
    completed(other,s.pair)
    sets.foreign.push({...other,hit:other.writes[0]===s.pair[0]})
    const drift=await visit(s,{memory})
    completed(drift,preferred,true)
    sets.drift.push({...drift,hit:drift.writes[0]===s.pair[0]})
    const rejected=await visit(s,{memory,answer:q=>({id:q.id,outcome:'rejected',correction:'order'})})
    assert.deepEqual([rejected.status,rejected.writes,rejected.hints.length],['denied',[],1])
    const after=await visit(s,{memory})
    completed(after,s.pair)
    sets.corrected.push({...after,hit:after.writes[0]===s.pair[0]})
  }
  t.diagnostic('P9 holdout '+JSON.stringify(Object.fromEntries(
    Object.entries(sets).map(([k,v])=>[k,summary(v)]))))
})

test('P9 one explicit counterexample retires a stale order; two establish the new order',async()=>{
  const s=cases[0],memory=fixture(),old=reverse(s.pair)
  await teach(s,memory,old)
  completed(await visit(s,{memory,local:true}),old,true)
  // A new explicit action sequence overrides prior preference immediately.
  await teach(s,memory,s.pair,1)
  completed(await visit(s,{memory}),s.pair)
  completed(await visit(s,{memory,order:old}),old)
  await teach(s,memory,s.pair,1)
  completed(await visit(s,{memory,order:old}),s.pair,true)
})

test('P9 neither received recommendations nor goal-mode approvals can teach themselves',async()=>{
  const s=cases[1],memory=fixture(),old=reverse(s.pair)
  await teach(s,memory,old,1)
  for(let i=0;i<4;i++) completed(await visit(s,{memory,order:old}),old)
  completed(await visit(s,{memory}),s.pair)
  await teach(s,memory,old,1)
  for(let i=0;i<4;i++) completed(await visit(s,{memory}),old,true)
  await teach(s,memory,s.pair,1)
  completed(await visit(s,{memory}),s.pair)
})

for (const fault of ['denied','denied-last','no-effect','audit']) {
  test('P9 an incomplete second demonstration cannot supply the missing vote · '+fault,async()=>{
    const s=cases[2],memory=fixture(),order=reverse(s.pair)
    await teach(s,memory,order,1)
    const sample=await visit(s,{memory,order,script:true,fault,
      answer:q=>{
        if(fault==='denied'&&q.step===2||fault==='denied-last'&&q.kind==='done')
          return {id:q.id,outcome:'rejected'}
      },
    })
    assert.equal(sample.status,fault==='audit'?'audit-error':fault==='no-effect'?'unverified':'denied')
    assert.equal(sample.writes.length,fault==='denied'?1:2)
    assert.equal(sample.verified,['no-effect','denied'].includes(fault)?1:2)
    completed(await visit(s,{memory}),s.pair)
  })
}

test('P9 fresh ambiguity, removed targets and satisfied states override history',async()=>{
  const s=cases[3],memory=fixture()
  await teach(s,memory)
  const duplicate=await visit(s,{memory,duplicate:true})
  assert.deepEqual([duplicate.status,duplicate.writes,duplicate.hints,duplicate.questions],['blocked',[],[],0])
  completed(await visit(s,{memory,initial:s.pair}),[])
  completed(await visit(s,{memory,initial:[s.pair[1]]}),[s.pair[0]])
  const stale=await visit(s,{memory,atAsk(q,_,rows){
    if(q.kind==='action') rows[1].ref='private-other-object'
  }})
  assert.deepEqual([stale.status,stale.writes],['stale',[]])
})

test('P9 rejecting an edit or returning a different approval id does not express an order correction',async()=>{
  const s=cases[4],memory=fixture(),old=reverse(s.pair)
  await teach(s,memory)
  for(const bad of [false,true]){
    const attempt=await visit(s,{memory,answer:q=>bad
      ?{id:'obsolete',outcome:'rejected',correction:'order'}
      :{id:q.id,outcome:'rejected'}})
    assert.deepEqual([attempt.status,attempt.writes,attempt.hints.length],['denied',[],1])
    completed(await visit(s,{memory}),old,true)
  }
})

test('P9 scoped erase affects only the selected app; global erase affects every app',async()=>{
  const s=cases[5],memory=fixture(),old=reverse(s.pair)
  await teach(s,memory)
  completed(await visit(s,{memory:fixture()}),s.pair)
  completed(await visit(s,{memory,app:B}),s.pair)
  await teach(s,memory,s.pair,2,B)
  completed(await visit(s,{memory}),old,true)
  completed(await visit(s,{memory,app:B,order:old}),s.pair,true)
  memory.clear(A)
  completed(await visit(s,{memory}),s.pair)
  completed(await visit(s,{memory,app:B,order:old}),s.pair,true)
  memory.clear()
  completed(await visit(s,{memory,app:B,order:old}),old)
})

test('P9 clearing evidence while a promotion awaits approval invalidates that action',async()=>{
  const s=cases[6],memory=fixture()
  await teach(s,memory)
  let signal
  const r=await visit(s,{memory,atAsk(q,until){
    if (!signal) {signal=until;memory.clear(A)}
  }})
  assert.equal(signal?.aborted,true)
  assert.deepEqual([r.status,r.writes,r.hints.length],['stale',[],1])
  completed(await visit(s,{memory}),s.pair)
})

for(const clock of ['expired','rolled-back']) {
  test('P9 observations do not renew evidence · '+clock,async()=>{
    let now=2000
    const s=cases[7],memory=fixture({now:()=>now,halfLifeMs:1000,adaptive:false})
    await teach(s,memory)
    now+=50
    completed(await visit(s,{memory}),reverse(s.pair),true)
    now=clock==='expired'?8000:1500
    completed(await visit(s,{memory}),s.pair)
    if(clock==='rolled-back') {
      now=2100
      completed(await visit(s,{memory}),s.pair)
    }
  })
}
