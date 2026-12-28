// Public SDK only. All windows, requests and post-action changes are synthetic.
import assert from 'node:assert/strict'
import {test} from 'node:test'
import {createDesktopHost,createEffectLearning,DesktopError,openDesktop} from '@freedive/core/desktop'

const allow = q => ({id:q.id,outcome:'allowed-once'})
const grant = t => t.pid===99 && t.window==='7' && t.title==='private-window'
const error = code => e => e instanceof DesktopError && e.code===code
const list = (fields={}) => ({ref:'private-list',role:'list',label:'Results',complete:true,
  items:['private-row','needle'],selectionKnown:true,selected:[],...fields})
const filter = 'Filter Results by "needle" in Find'
const select = 'Click Inspect and verify Results selected "needle"'

async function fixture(t,regions=[list()]) {
  const controls=[
    {ref:'private-field',role:'text',label:'Find',enabled:true,value:''},
    {ref:'private-button',role:'button',label:'Inspect',enabled:true},
    {ref:'private-check',role:'check',label:'Grid',enabled:true,checked:false},
  ]
  const reads=[],writes=[],asks=[],prompts=[],effects=[],audit=[],issues=[]
  const learning=createEffectLearning()
  const app={regions,controls,reads,writes,asks,prompts,effects,audit,issues,learning}
  const session=await openDesktop({pid:99,transport:{
    async request(c) {
      const ack={id:c.id,ok:true}
      if (c.op==='list') return {...ack,windows:[{window:'7',title:'private-window'}]}
      if (c.op==='read') {
        reads.push(c)
        await app.onRead?.(c)
        return {...ack,revision:reads.length,panel:app.panel??false,controls:structuredClone(controls),
          ...(c.observeRegions&&!app.legacy?{regions:structuredClone(regions)}:{})}
      }
      writes.push(c)
      if (c.action==='fill') controls[0].value=c.value
      if (c.action==='check') controls[2].checked=c.checked
      app.onWrite?.(c)
      return {...ack,delivered:true}
    },
    close(){},
  }})
  let host
  app.session=session
  app.start=()=>host=createDesktopHost({
    session,window:'7',authorize:grant,learning,
    model:async view=>{prompts.push(view);return view.choices.length?'1:1':'done'},
    async approve(q,signal){asks.push(q);return app.onAsk?.(q,signal)??allow(q)},
    audit(event){audit.push(event)},
    onEffect(report){effects.push(report)},
    onIssue(issue){issues.push(issue)},
  })
  t.after(async()=>{
    await host?.close()
    await session.close()
    assert.doesNotMatch(JSON.stringify({prompts,effects,audit,issues}),/private-|needle/)
    assert.doesNotMatch(JSON.stringify(asks),/private-row|private-field|private-list|private-button|private-check/)
  })
  return app
}

test('region discovery requires a grant and returns immutable counts without rows, values or refs', async t=>{
  const app=await fixture(t,[
    list({selected:[1]}),
    list({ref:'other',role:'table',label:'',complete:false,selectionKnown:false}),
    list({ref:'empty',label:'Empty',items:[]}),
    list({ref:'caption',role:'text',label:'Status',items:['private-row'],selectionKnown:undefined}),
  ])
  app.controls[0].value='private-field-value'
  const {session}=app
  await assert.rejects(session.inspectRegions('7',()=>false),error('stale'))
  assert.equal(app.reads.length,0)
  const ordinary=await session.inspect('7',grant)
  assert.equal(ordinary.controls[0].empty,false)
  assert.doesNotMatch(JSON.stringify(ordinary),/regions|private-/)
  const result=await session.inspectRegions('7',grant)
  assert.deepEqual(app.reads.map(c=>c.observeRegions),[undefined,true])
  assert.deepEqual(result,{revision:2,panel:false,regions:[
    {role:'list',label:'Results',count:2,complete:true,selectedCount:1},
    {role:'table',label:'',count:2,complete:false},
    {role:'list',label:'Empty',count:0,complete:true,selectedCount:0},
    {role:'text',label:'Status',count:1,complete:true},
  ]})
  assert.ok([result,result.regions,...result.regions].every(Object.isFrozen))
})

test('regional limits include labels, duplicate refs, invalid selections and text shape', async t=>{
  const full=Array(128).fill('x'.repeat(512))
  const exact=await fixture(t,[list({label:'',items:full})])
  assert.equal((await exact.session.inspectRegions('7',grant)).regions[0].count,128)
  const invalid={
    regions:Array.from({length:65},(_,i)=>list({ref:'region'+i})),
    rows:[list({items:Array(129).fill('x')})],
    units:[list({label:'x',items:full})],
    row:[list({items:['x'.repeat(513)]})],
    label:[list({label:'x'.repeat(257)})],
    collision:[list({ref:'private-field'})],
    duplicate:[list(),list()],
    invalidText:[list({items:['private-row\ninjected']})],
    multiText:[list({role:'text'})],
    absentText:[list({role:'text',items:[]})],
    missingComplete:[list({complete:undefined})],
    index:[list({selected:[2]})],
    repeated:[list({selected:[1,1]})],
    fraction:[list({selected:[0.5]})],
    unknown:[list({selectionKnown:false,selected:[0]})],
    panel:[list()],
  }
  for (const [kind,regions] of Object.entries(invalid)) {
    const app=await fixture(t,regions)
    app.panel=kind==='panel'
    await assert.rejects(app.session.inspectRegions('7',grant),error('protocol'),kind)
    await assert.rejects(app.session.inspect('7',grant),error('closed'),kind)
    assert.equal(app.reads.length,1)
    assert.equal(app.writes.length,0)
  }
})

test('a legacy response blocks explicit outcomes and keeps unqualified commands control-only', async t=>{
  const app=await fixture(t)
  app.legacy=true
  assert.deepEqual((await app.session.inspectRegions('7',grant)).regions,[])
  const host=app.start()
  assert.equal((await host.submit(filter)).status,'blocked')
  assert.equal(app.writes.length,0)
  assert.ok(app.reads.every(c=>c.observeRegions))
  const start=app.reads.length
  assert.equal((await host.submit('Type "filter then verify" into Find')).verified,1)
  assert.equal((await host.submit('Check Grid')).verified,1)
  assert.ok(app.reads.slice(start).every(c=>!('observeRegions' in c)))
  assert.ok(app.writes.every(c=>!('regionRefs' in c)))
})

test('filtering must retain the full multiset of original matches, including duplicates', async t=>{
  const matches=['needle A','Needle B','needle A']
  for (const [kind,items] of [
    ['permuted',['Needle B','needle A','needle A']],
    ['dropped',['Needle B','needle A']],
    ['substituted',['Needle B','needle A','needle C']],
  ]) {
    const source=list({items:[...matches,'private-row']})
    const app=await fixture(t,[source])
    app.onWrite=()=>{source.items=items}
    const r=await app.start().submit('在“Find”中输入“needle”并筛选“Results”')
    const ok=kind==='permuted'
    assert.equal(r.status,ok?'done':'unverified',kind)
    assert.equal(r.verified,Number(ok))
    assert.equal(app.writes.length,1)
    assert.equal(app.effects[0].verdict,ok?'success':'partial')
    assert.equal(app.effects[0].change.added,Number(kind==='substituted'))
    assert.equal(app.effects[0].change.removed,ok?1:2)
    assert.ok(Object.isFrozen(app.effects[0]) && Object.isFrozen(app.effects[0].change))
    assert.match(app.asks[0].detail,/needle/)
    assert.doesNotMatch(JSON.stringify(app.prompts),/Results/)
  }
})

test('selection requires complete evidence both before and after the action', async t=>{
  for (const mode of ['selected','no-baseline','truncated','lost-selection','recreated']) {
    const row=list()
    if (mode==='no-baseline') row.selectionKnown=false
    const app=await fixture(t,[row])
    app.onWrite=()=>{
      if (mode==='lost-selection') row.selectionKnown=false
      else row.selected=[1]
      if (mode==='truncated') row.complete=false
      if (mode==='recreated') row.ref='other'
    }
    const r=await app.start().submit(select)
    const known=mode==='selected'
    assert.equal(r.verified,Number(known),mode)
    if (mode==='no-baseline') {
      assert.equal(r.status,'blocked')
      assert.deepEqual([app.writes.length,app.asks.length,app.effects.length],[0,0,0])
    } else {
      assert.equal(r.status,known?'done':'unverified')
      assert.equal(app.effects[0].verdict,known?'success':'unknown')
      if (known) assert.equal(app.effects[0].change.selectionChanged,true)
    }
    assert.equal(app.learning.count(),Number(known))
  }
})

test('a replacement withdraws pending regional approval and clears regional reads and bindings', async t=>{
  const app=await fixture(t)
  const entered=Promise.withResolvers(),answer=Promise.withResolvers()
  app.onAsk=(q,signal)=>{
    if (q.goal===filter) {entered.resolve(signal);return answer.promise}
  }
  const host=app.start()
  const old=host.submit(filter)
  const signal=await Promise.race([entered.promise,old.then(()=>null)])
  assert.ok(signal)
  const at=app.reads.length
  const next=host.replace('Check Grid')
  answer.resolve(allow(app.asks[0]))
  assert.equal((await old).status,'replaced')
  assert.equal(signal.aborted,true)
  assert.equal((await next).status,'done')
  assert.equal(app.writes.length,1)
  assert.equal(app.writes[0].action,'check')
  assert.ok(!('regionRefs' in app.writes[0]))
  assert.ok(app.reads.slice(at).every(c=>!('observeRegions' in c)))
  assert.doesNotMatch(JSON.stringify(app.asks.slice(1)),/needle|Results/)
})

test('a late second sample cannot verify or teach an interrupted filter, or license a retry', async t=>{
  for (const mode of ['stop','replace']) {
    const app=await fixture(t)
    const entered=Promise.withResolvers(),release=Promise.withResolvers()
    let samples=0
    app.onWrite=()=>{app.regions[0].items=['needle']}
    app.onRead=async()=>{
      if (app.writes.length===1 && ++samples===2) {
        entered.resolve(true)
        await release.promise
      }
    }
    const host=app.start()
    const old=host.submit(filter+', then check Grid')
    assert.equal(await Promise.race([entered.promise,old]),true)
    const interrupt=mode==='stop'?host.stop():host.replace('Check Grid')
    release.resolve()
    const r=await old
    await interrupt
    assert.equal(r.status,mode==='stop'?'cancelled':'replaced')
    assert.deepEqual([r.dispatched,r.receipts,r.verified],[1,1,0])
    assert.equal((await host.submit('Check Grid')).dispatched,0)
    assert.deepEqual(app.writes.map(c=>c.action),['fill'])
    assert.deepEqual(app.effects.map(e=>e.verdict),['unknown'])
    assert.equal(app.learning.count(),0)
  }
})

test('named collections may be tables but a list and table with the same label block both interpretations',async t=>{
  for (const duplicate of [true,false]) {
    const table=list({role:'table',ref:'table'})
    const app=await fixture(t,duplicate ? [list(),table] : [table])
    app.onWrite=()=>{table.selected=[1]}
    const result=await app.start().submit('点击「Inspect」并核验「Results」已选中“needle”')
    assert.equal(result.status,duplicate?'blocked':'done')
    assert.equal(app.writes.length,duplicate?0:1)
    if (duplicate) assert.deepEqual(app.issues,['ambiguous'])
    else {
      assert.match(app.asks[0].detail,/table "Results" selected "needle"/)
      assert.deepEqual(app.writes[0].regionRefs,['table'])
    }
  }
})

test('filtering cannot establish a new result if the baseline has no match or consists entirely of hits', async t=>{
  for (const items of [[],['private-row'],['needle'],['needle','needle A']]) {
    const app=await fixture(t,[list({items})])
    assert.equal((await app.start().submit(filter)).status,'blocked')
    assert.deepEqual([app.asks.length,app.writes.length,app.learning.count()],[0,0,0])
  }
})
