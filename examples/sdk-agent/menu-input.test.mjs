// Simulate both sides of the SDK protocol. This file never starts a native process.
import assert from 'node:assert/strict'
import {test} from 'node:test'
import {createDesktopHost,createDesktopKernel,createEffectLearning,openDesktop} from '@freedive/core/desktop'

const choose='Window menu View > Guides > Grid and verify Grid active is checked'
const insert='Insert "FD-QA-27" into Filter Projects and filter Projects'
const path=['View','Guides','Grid']
const query='FD-QA-27'
const items=[query,query,'Other']
const menuAction=()=>({action:'press',label:'Grid',menu:{scope:'window',path:[...path]},
  expect:{label:'Grid active',checked:true}})
const insertAction=()=>({action:'fill',mode:'insert',label:'Filter Projects',value:query,
  result:{test:'filter',label:'Projects',role:'list',value:query}})

async function fixture(t) {
  const marker={role:'check',label:'Grid active',checked:false,enabled:false,ref:'private-flag'}
  const field={role:'text',label:'Filter Projects',enabled:true,value:'',canInsert:true,ref:'private-field'}
  const sibling={role:'button',label:'Grid',enabled:true,ref:'private-button'}
  const toggle={role:'check',label:'Next',enabled:true,checked:false,ref:'private-next'}
  const menu={ref:'private-menu',label:'Grid',enabled:true,path:[...path],scope:'window'}
  const list={ref:'private-region',label:'Projects',role:'list',complete:true,items:[...items],selected:[]}
  const reads=[],writes=[],reports=[],issues=[],asks=[],models=[],audit=[]
  const a={marker,field,menu,list,reads,writes,reports,issues,asks,models,audit,controls:[field,sibling,marker,toggle]}
  const session=await openDesktop({pid:42,transport:{
    async request(c) {
      const ack={id:c.id,ok:true}
      if (c.op==='list') return {...ack,windows:[{title:'Garden',window:'8'}]}
      if (c.op==='read') {
        reads.push(c)
        a.onRead?.(c)
        return structuredClone({...ack,revision:reads.length,panel:!!a.panel,controls:a.controls,
          ...(c.observeRegions?{regions:[list]}:{}),...(c.menuPath?{menu:a.menu}:{})})
      }
      writes.push(c)
      if (a.write) a.write(c)
      else if (c.action==='menu' || c.action==='press') marker.checked=true
      else if (c.action==='check') toggle.checked=c.checked
      else { field.value=c.value; delete field.canInsert; list.items=[query,query] }
      return {...ack,delivered:true}
    },close(){},
  }})
  let host
  const opts={session,window:'8',authorize:w=>w.pid===42&&w.title==='Garden'&&w.window==='8',
    model:async v=>{models.push(v); return v.choices.length?'1:1':'done'},
    approve:async q=>{asks.push(q); a.onAsk?.(q); return {id:q.id,outcome:a.deny?'rejected':'allowed-once'}},
    onIssue:x=>issues.push(x),onEffect:x=>reports.push(x),audit:e=>{audit.push(e)}}
  a.host=options=>host=createDesktopHost({...opts,...options})
  a.fixed=actions=>host=createDesktopKernel({...opts,actions})
  t.after(async()=>{
    await host?.close()
    await session.close()
    assert.doesNotMatch(JSON.stringify({models,audit,reports,issues}),/private-|FD-QA-27|Garden|Guides|Other/)
  })
  return a
}

test('the entire menu path is local and cannot select the ordinary namesake button', async t=>{
  const a=await fixture(t)
  const r=await a.host().submit(choose+', then Check Next')
  assert.deepEqual([r.status,r.dispatched,r.verified],['done',2,2])
  assert.deepEqual(a.writes.map(c=>[c.action,c.ref]),[['menu','private-menu'],['check','private-next']])
  assert.ok(a.reads.every(c=>c.menuScope==='window' && !c.observeRegions && !c.observeGeometry))
  for (const r of a.reads) assert.deepEqual(r.menuPath,path)
  assert.equal(a.asks[0].detail,'PID 42 · "Garden" [8] · Window menu View > Guides > Grid → Grid active = true')
  assert.equal(a.reports[0].reads,2)
  assert.equal(a.audit.filter(e=>e.phase==='verified'&&e.verdict==='success').length,2)
})

test('the Chinese menu command keeps bar and window scopes distinct', async t=>{
  const a=await fixture(t)
  a.menu.scope='bar'
  const r=await a.host({approvalLanguage:'zh'}).submit('选择菜单栏「View」>「Guides」>「Grid」并核验「Grid active」已勾选')
  assert.equal(r.status,'done')
  assert.ok(a.reads.every(c=>c.menuScope==='bar'))
  assert.match(a.asks[0].detail,/选择菜单栏「View」 > 「Guides」 > 「Grid」，核验「Grid active」已勾选/)
})

test('no menu enumeration or escalation for an ordinary button', async t=>{
  const a=await fixture(t)
  assert.equal((await a.host().submit('Click Grid and verify Grid active is checked')).status,'done')
  assert.ok(a.reads.every(c=>!('menuPath' in c || 'menuScope' in c)))
  assert.deepEqual(a.writes.map(c=>c.ref),['private-button'])
})

test('explicit declarations copy the original path before any async work',async t=>{
  const a=await fixture(t), e=menuAction()
  const h=a.fixed([e])
  e.menu.path[0]='Wrong'
  assert.equal((await h.submit('Select the item')).status,'done')
  assert.ok(a.reads.every(c=>c.menuPath[0]==='View'))
})

test('invalid, unverified, or incompatible modes never reach a device', async t=>{
  const a=await fixture(t), e=menuAction()
  for (const bad of [
    {...e,label:'Other'}, {...e,menu:{scope:'window',path:['Grid']}},
    {...e,menu:{scope:'bar',path:['View','A > B','Grid']}},
    {...e,menu:{scope:'other',path}}, {...e,menu:{scope:'window',path:['View','Delete','Grid']}},
    {...e,mode:'insert'}, {...insertAction(),result:undefined}, {...insertAction(),mode:'fill'},
    {...insertAction(),menu:e.menu}, {...insertAction(),result:{role:'text',label:'Status',test:'equals',value:'OK'}},
  ]) assert.throws(()=>a.fixed([bad]),{code:'invalid'})
  const h=a.host()
  for (const bad of ['Window menu View > Grid','Window menu Grid and verify Grid active is checked',
    'Insert "FD-QA-27" into Filter Projects']) assert.equal((await h.submit(bad)).status,'blocked')
  assert.ok(a.reads.every(c=>!c.menuPath))
  assert.equal(a.asks.length+a.writes.length,0)
})

for (const [name,change] of Object.entries({
  ref:a=>a.menu.ref+='2',loss:a=>a.menu=null,disabled:a=>a.menu.enabled=false,
  indicator:a=>a.marker.ref+='2',panel:a=>a.panel=true,
})) test('approval cannot survive a menu change to '+name,async t=>{
  const a=await fixture(t)
  a.onAsk=()=>change(a)
  const r=await a.host().submit(choose)
  assert.equal(r.status,'stale')
  assert.equal(a.asks.length,1)
  assert.equal(a.writes.length,0)
})

test('menu projections reject duplicate native references and wrong paths',async t=>{
  for (const row of [{ref:'private-button'},{scope:'bar'},{path:['View','Wrong','Grid']}]) {
    const a=await fixture(t)
    Object.assign(a.menu,row)
    assert.notEqual((await a.host().submit(choose)).status,'done')
    assert.equal(a.asks.length+a.writes.length,0)
  }
})

test('a menu success that rolls back on the second read cannot start step two',async t=>{
  const a=await fixture(t)
  let n=0
  a.onRead=()=>{if (a.writes.length && ++n===2) a.marker.checked=false}
  const r=await a.host().submit(choose+', then Check Next')
  assert.deepEqual([r.status,r.dispatched,r.verified],['unverified',1,0])
  assert.equal(a.writes[0].action,'menu')
  assert.equal(a.reports[0].verdict,'unknown')
})

test('Chinese insert is distinct from assignment and pins exact filter multiplicity',async t=>{
  const a=await fixture(t)
  const r=await a.host({approvalLanguage:'zh'}).submit('在「Filter Projects」中插入“FD-QA-27”并筛选「Projects」')
  assert.deepEqual([r.status,r.dispatched,r.verified],['done',1,1])
  assert.equal(a.writes[0].action,'insert')
  assert.deepEqual(a.writes[0].regionRefs,['private-region'])
  assert.ok(a.reads.every(c=>c.observeRegions && !c.menuPath))
  assert.match(a.asks[0].detail,/中插入 "FD-QA-27"，核验列表「Projects」已按输入值筛选/)
  assert.equal(a.reports[0].reads,2)
})

test('a normal filter never acquires insert semantics from the app',async t=>{
  const a=await fixture(t)
  assert.equal((await a.host().submit('Filter Projects by "FD-QA-27" in Filter Projects')).status,'done')
  assert.deepEqual(a.writes.map(c=>c.action),['fill'])
})

test('insert requires evidence and a fresh empty selection before and after approval',async t=>{
  for (const mode of ['unavailable','occupied','incomplete','lost','denied']) {
    const a=await fixture(t)
    if (mode==='unavailable' || mode==='occupied') delete a.field.canInsert
    if (mode==='occupied') a.field.value='prior'
    if (mode==='incomplete') a.list.complete=false
    if (mode==='lost') a.onAsk=()=>delete a.field.canInsert
    if (mode==='denied') a.deny=true
    const r=await a.host().submit(insert)
    assert.equal(r.status,mode==='lost'?'stale':mode==='denied'?'denied':'blocked',mode)
    assert.equal(a.writes.length,0)
    if (mode==='unavailable') assert.deepEqual(a.issues,['unavailable'])
  }
})

test('an edited field and an incomplete matching subset do not prove a filter',async t=>{
  const a=await fixture(t)
  a.write=c=>{a.field.value=c.value; delete a.field.canInsert; a.list.items=[query]}
  const r=await a.host().submit(insert+', then Check Next')
  assert.deepEqual([r.status,r.dispatched,r.receipts,r.verified],['unverified',1,1,0])
  assert.deepEqual(a.writes.map(c=>c.action),['insert'])
  assert.equal(a.reports[0].verdict,'partial')
})

test('neither new dispatch mode borrows advisory votes from a different device action',async t=>{
  const learning=createEffectLearning()
  for (const [goal,e] of [['Click Grid and verify Grid active is checked',menuAction()],
    ['Filter Projects by "FD-QA-27" in Filter Projects',insertAction()]]) {
    const a=await fixture(t)
    assert.equal((await a.host({learning}).submit(goal)).status,'done')
    const {menu,mode,...ordinary}=e
    assert.equal(learning.predict(ordinary).support,1)
    assert.equal(learning.predict(e).support,0)
    assert.equal(learning.confidence(e),0)
  }
})
