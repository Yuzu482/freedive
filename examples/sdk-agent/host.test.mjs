// These tests use the public SDK and a disposable transport. No user desktop,
// approval credentials, network, provider configuration or plugin is required.
import assert from 'node:assert/strict'
import {test} from 'node:test'
import {createDesktopHost,openDesktop} from '@freedive/core/desktop'
import {createModel} from '@freedive/core/models'

const ok = q => ({id:q.id,outcome:'allowed-once'})
const box = (label,ref,checked=false) => ({role:'check',label,ref,enabled:true,checked})
const goal = '先点击 Outline，再勾选 Reviewed，然后在 Caption 里输入“private-note”'

async function fixture(t) {
  const rows = {
    other:box('Grid lines','privateRef'),
    grid:box('Grid','a'),
    rulers:box('Rulers','b'),
    outline:{role:'button',ref:'c',label:'Outline',enabled:true},
    proof:{...box('Outline active','d'),enabled:false},
    reviewed:box('Reviewed','e'),
    caption:{role:'text',ref:'f',label:'Caption',value:'',enabled:true},
    title:{role:'text',ref:'g',label:'Other field',value:'existing secret',enabled:true},
  }
  let revision = 0, writable = 0
  const events=[], writes=[], asks=[], views=[], issues=[], invalid=[]
  const app = {approve:ok,permit:true,rows:Object.values(rows),panel:false}
  const session = await openDesktop({pid:68,transport:{
    async request(command) {
      const {id,op,window,ref} = command
      const ack = {id,ok:true}
      if (op === 'list') return {...ack,windows:[{window:'2',title:'Private document'}]}
      if (window !== '2' || command.pid !== 68) invalid.push('scope')
      if (op === 'read') {
        revision++
        app.beforeRead?.(revision)
        writable = revision
        return {...ack,revision,controls:structuredClone(app.rows),panel:app.panel}
      }
      const target = app.rows.find(row => row.ref === ref)
      if (command.revision !== writable || !target?.enabled) invalid.push('stale')
      writable = 0
      writes.push(command)
      if (command.action === 'check') target.checked = command.checked
      if (command.action === 'press') rows.proof.checked = true
      if (command.action === 'fill') target.value = command.value
      app.rows.reverse()
      app.afterWrite?.(command)
      return {...ack,delivered:true}
    },
    close() {},
  }})
  const options = {
    session,window:'2',authorize:() => app.permit,
    async approve(q,signal) { asks.push(q); return app.approve(q,signal) },
    onIssue:issue => issues.push(issue),
    audit(event) { events.push(event); return app.audit?.(event) },
  }
  const kernels=[]
  const start = extra => {
    const host = createDesktopHost({...options,...extra})
    kernels.push(host)
    return host
  }
  const pick = async view => {
    views.push(view)
    return view.choices.length ? '1:1' : 'done'
  }
  t.after(async () => {
    for (const host of kernels) await host.close()
    await session.close()
    assert.deepEqual(invalid,[])
    assert.doesNotMatch(JSON.stringify(views),/private-note|privateRef|Private document|Other field|existing secret/)
    assert.doesNotMatch(JSON.stringify(events),/private-note|Grid|Caption|Outline|Reviewed|Private document/)
  })
  return {app,session,start,rows,options,writes,events,asks,issues,views,pick}
}

test('local goal progress follows fresh observations, including no-op and reordered targets',async t=>{
  const {start,rows,writes,asks,events,pick}=await fixture(t)
  rows.rulers.checked=true
  const snapshots=[]
  const host=start({model:pick,onTaskState:s=>{snapshots.push(s);throw Error('display disconnected')}})
  const text='请显示标尺和网格，再把图注设为“private-note”'
  const first=await host.submit(text)
  assert.deepEqual([first.status,first.dispatched,first.verified],['done',2,2])
  assert.deepEqual(snapshots.map(s=>s.goals.map(g=>g.state)),[
    ['satisfied','ready','waiting'],['satisfied','verified','ready'],['satisfied','verified','verified']])
  assert.deepEqual(snapshots[0].goals.map(g=>[g.group,g.label,g.condition]),
    [[1,'Rulers','checked'],[1,'Grid','checked'],[2,'Caption','draft-equals']])
  assert.ok(snapshots.every((s,i)=>Object.isFrozen(s) && Object.isFrozen(s.goals) &&
    s.goals.every(g=>Object.isFrozen(g)) && (!i || s.revision>snapshots[i-1].revision)))
  assert.deepEqual(writes.map(w=>w.ref),['a','f'])
  assert.deepEqual(asks.map(q=>q.kind),['action','action','done'])
  assert.equal(events.filter(e=>e.phase==='verified').length,2)
  const again=await host.submit(text)
  assert.deepEqual([again.status,again.dispatched,again.verified],['done',0,0])
  assert.notEqual(snapshots[0].runId,snapshots.at(-1).runId)
  assert.ok(snapshots.at(-1).goals.every(g=>g.state==='satisfied'))
  assert.doesNotMatch(JSON.stringify(snapshots),/private-note|privateRef|Private document|existing secret|"ref"|scope/)
})

test('a task observer cannot override a revoked grant',async t=>{
  const {start,app,writes,asks}=await fixture(t)
  let count=0
  const host=start({onTaskState(){count++;app.permit=false}})
  const result=await host.submit('Turn the grid on')
  assert.equal(count,1)
  assert.notEqual(result.status,'done')
  assert.deepEqual(writes,[])
  assert.deepEqual(asks,[])
})

test('a name collision seen only in readback invalidates the remaining inferred requests',async t=>{
  const {start,app,writes,asks,issues}=await fixture(t)
  const alias=box('显示标尺','temporary')
  let reads=0
  app.beforeRead=()=>{
    if (writes.length!==1) return
    if (++reads===1) app.rows.push(alias)
    else app.rows=app.rows.filter(row=>row!==alias)
  }
  const r=await start().submit('打开网格，再显示标尺')
  assert.deepEqual([r.status,r.dispatched,r.receipts,r.verified],['blocked',1,1,1])
  assert.deepEqual(issues,['ambiguous'])
  assert.equal(asks.length,1)
  assert.deepEqual(writes.map(w=>w.ref),['a'])
})

test('a single character inside a Chinese noun is not a display alias',async t=>{
  const {start,rows,asks,writes}=await fixture(t)
  rows.grid.label='显示器'
  const host=start()
  assert.equal((await host.submit('打开器')).status,'blocked')
  assert.deepEqual(asks,[])
  assert.deepEqual(writes,[])
  assert.equal((await host.submit('打开「显示器」')).verified,1)
})

for (const mode of ['serial','overlap']) test('one approved action while planning the next · '+mode, async t => {
  for (const reverse of [false,true]) {
    const {app,start,rows,writes,asks,events,views,pick} = await fixture(t)
    rows.grid.label='行号'
    rows.rulers.label='自动换行'
    if (reverse) app.rows.reverse()
    const pending=Promise.withResolvers()
    const plans=[], reviews=[]
    const host=start({model:pick,planner:async r=>{reviews.push(r);return pick(r)},
      lookahead:{mode,model:async function* (r) {
        plans.push(r)
        yield '1:1\n'
        await pending.promise
      }}})
    const work=host.submit('打开行号和自动换行')
    try {
      await new Promise(resolve=>setImmediate(resolve))
      assert.deepEqual(plans.map(p=>[p.choices,p.history]),[[['Check 自动换行'],[]]])
      assert.deepEqual([rows.grid.checked,rows.rulers.checked],[mode==='overlap',false])
      assert.equal(events.filter(e=>e.phase==='verified').length,mode==='overlap'?1:0)
      assert.equal(asks.length,1)
    } finally { pending.resolve() }
    const r=await work
    assert.deepEqual([r.status,r.dispatched,r.receipts,r.verified],['done',2,2,2])
    assert.deepEqual(writes.map(w=>w.ref),['a','b'])
    assert.ok(writes[1].revision>writes[0].revision)
    assert.deepEqual(asks.map(q=>q.kind),['action','action','done'])
    assert.equal(new Set(asks.map(q=>q.id)).size,3)
    assert.equal(views.filter(v=>v.context?.startsWith('Suggested next choice: ')).length,1)
    assert.equal(reviews.length,3)
    assert.ok(reviews.every(v=>!v.context))
  }
})

test('only visible unambiguous checks qualify, no hidden, conditional or satisfied operations', async t => {
  for (const variant of ['ambiguous','other-role','compound','conditional','satisfied','missing','disabled']) {
    const {app,start,rows,writes,issues,pick}=await fixture(t)
    rows.grid.label='行号'
    rows.rulers.label='自动换行'
    if (variant==='ambiguous') app.rows.push(box('行号','second'))
    if (variant==='other-role') app.rows.push({role:'button',ref:'second',label:'行号',enabled:true})
    if (variant==='compound') app.rows.push(box('行号和自动换行','second'))
    if (variant==='satisfied') rows.grid.checked=true
    if (variant==='missing') rows.grid.label='Other'
    if (variant==='disabled') rows.rulers.enabled=false
    let forecasts=0
    const host=start({model:pick,lookahead:{mode:'overlap',model:async r=>{forecasts++;return pick(r)}}})
    const result=await host.submit(variant==='conditional'?'如果没有错误就打开行号和自动换行':'打开行号和自动换行')
    assert.equal(forecasts,0,variant)
    assert.equal(result.status,variant==='satisfied'?'done':'blocked',variant)
    assert.deepEqual(writes.map(w=>w.ref),variant==='satisfied'?['b']:[],variant)
    if (['ambiguous','other-role','compound'].includes(variant)) assert.deepEqual(issues,['ambiguous'])
  }
})

test('future labels stay separate from approvals, actual candidates and private drafts', async t => {
  const {start,writes,views,pick,asks,events}=await fixture(t)
  const plans=[]
  const host=start({model:pick,lookahead:{mode:'overlap',model:async r=>{plans.push(r);return '1:1'}}})
  assert.equal((await host.submit(goal)).status,'done')
  assert.deepEqual(plans.map(r=>r.choices),[['Check Reviewed'],['Fill Caption']])
  assert.deepEqual(plans.map(r=>r.history),[[],['Press Outline']])
  assert.deepEqual(views.map(r=>r.choices),[['Press Outline'],['Check Reviewed'],['Fill Caption'],[]])
  assert.equal(views.filter(r=>r.context?.startsWith('Suggested next choice: ')).length,2)
  assert.doesNotMatch(JSON.stringify(plans),/private-note|Private document|effect-|PID |privateRef|existing secret/)
  assert.ok(asks[2].detail.includes('private-note'))
  assert.deepEqual(writes.map(w=>w.ref),['c','e','f'])
  for (const q of asks.slice(0,3)) assert.deepEqual(events.filter(e=>e.id===q.id).map(e=>e.phase),
    ['asked','allowed','released','dispatch','receipt','verified'])
})

test('a future target disabled just for the preflight cannot retain a speculative hint', async t => {
  const {start,app,rows,writes,views,pick}=await fixture(t)
  app.beforeRead=revision=>{rows.rulers.enabled=revision!==2}
  let forecasts=0
  const host=start({model:pick,lookahead:{mode:'overlap',model:async ()=>{forecasts++;return '1:1'}}})
  const result=await host.submit('Check Grid then check Rulers')
  assert.equal(result.status,'done')
  assert.equal(forecasts,1)
  assert.deepEqual(writes.map(w=>w.ref),['a','b'])
  assert.ok(views.every(v=>!v.context))
})

test('local bilingual host binds three types in order and skips every already satisfied effect', async t => {
  const {start,writes,asks,rows,events} = await fixture(t)
  const host = start()
  const first = await host.submit(goal)
  assert.deepEqual([first.status,first.dispatched,first.receipts,first.verified],['done',3,3,3])
  assert.deepEqual(writes.map(c=>c.ref),['c','e','f'])
  assert.equal(rows.caption.value,'private-note')
  assert.deepEqual(asks.map(q=>q.kind),['action','action','action','done'])
  assert.ok(asks[0].detail.includes('Outline active = true'))
  assert.ok(asks[2].detail.includes('private-note'))
  const next = await host.submit('Click Outline, then check Reviewed, then type "private-note" into Caption')
  assert.equal(next.status,'done')
  assert.equal(next.dispatched,0)
  assert.notEqual(first.runId,next.runId)
  assert.equal(events.filter(e=>e.phase==='verified').length,3)
})

test('comma-separated actions, repeated sequencing words and handwritten quotes keep the intended order', async t => {
  for (const instruction of [
    '请先点击 Outline，然后再勾选 Reviewed，最后在 Caption 中输入“private-note”',
    '先点击 Outline，勾选 Reviewed，在 Caption 中输入“private-note”',
    'Please press Outline, check Reviewed, type "private-note" into Caption',
    'Click Outline; then enable Reviewed; type "private-note" into Caption',
  ]) {
    const {start,writes} = await fixture(t)
    const result = await start().submit(instruction)
    assert.equal(result.status,'done',instruction)
    assert.deepEqual(writes.map(c=>c.ref),['c','e','f'])
  }
})

test('a full instruction is bounded to nine effects, and a disabled next stage must become available', async t => {
  const {start,rows,writes,issues,pick,views,app} = await fixture(t)
  const host = start({model:pick})
  const many = Array.from({length:10},(_,i)=>box('Item'+i,'item'+i))
  app.rows.push(...many)
  assert.equal((await host.submit(many.map(c=>'Check '+c.label).join('; '))).status,'blocked')
  assert.equal(issues.at(-1),'limit')
  assert.equal(views.length,0)
  rows.reviewed.enabled=false
  const partial = await host.submit('Check Grid then check Reviewed')
  assert.equal(partial.status,'blocked')
  assert.equal(partial.verified,1)
  assert.equal(issues.at(-1),'unavailable')
  assert.equal(writes.length,1)
})

test('task interpretation uses the entire live tree, including disabled names hidden at the tail', async t => {
  const {app,start,writes,issues,rows,pick,views} = await fixture(t)
  const host = start({model:pick})
  rows.grid.label = '网格'
  rows.rulers.label = '标尺'
  app.rows.push(...Array.from({length:92},(_,i)=>box('Other'+i,'z'+i)))
  app.rows.push({...box('网格和标尺','joint'),enabled:false})
  assert.equal((await host.submit('请帮我把网格和标尺勾上')).status,'blocked')
  assert.deepEqual(issues,['ambiguous'])
  assert.equal(views.length,0)
  assert.equal((await host.submit('请将“网格”和“标尺”都勾上')).verified,2)
  assert.deepEqual(writes.map(c=>c.ref),['a','b'])
  app.rows.push({...box('网格','duplicate'),enabled:false})
  assert.equal((await host.submit('取消勾选网格')).status,'blocked')
  assert.equal(issues.at(-1),'ambiguous')
  assert.equal(writes.length,2)
})

test('a private literal is kept byte-for-byte even with verbs, semicolons and a second instruction inside', async t => {
  const {start,writes,views,pick} = await fixture(t)
  const value = '  private-note；然后点击 Outline, then check Grid  '
  const result = await start({model:pick,planner:pick}).submit('在「Caption」输入框里填入“'+value+'”')
  assert.equal(result.status,'done')
  assert.equal(writes.length,1)
  assert.equal(writes[0].value,value)
  assert.equal(views.length,4)
  assert.doesNotMatch(JSON.stringify(views),/Outline|Grid/)
})

test('two model slots may reorder peers but never see a later stage as an available choice', async t => {
  const {start,writes,views,rows,app} = await fixture(t)
  rows.caption.enabled = false
  app.afterWrite = () => { if (rows.grid.checked && rows.rulers.checked) rows.caption.enabled = true }
  const choose = async v => {
    views.push(v)
    return v.choices.length ? '1:'+v.choices.length : 'done'
  }
  const result = await start({model:choose,planner:choose}).submit('Check Grid and Rulers then type "private-note" into Caption')
  assert.equal(result.status,'done')
  assert.deepEqual(writes.map(c=>c.ref),['b','a','f'])
  assert.equal(views.length,8)
  assert.deepEqual(views.map(v=>v.choices).filter((_,i)=>i%2===0),
    [['Check Grid','Check Rulers'],['Check Grid'],['Fill Caption'],[]])
})

test('independent adapters receive projected requests only, including when the review stream is truncated', async t => {
  const {start,writes,views} = await fixture(t)
  function scripted(model,broken=false) {
    return createModel({provider:'ollama',model,async fetch(_url,init) {
      const prompt = JSON.parse(init.body).messages[0].content
      const view = JSON.parse(prompt.slice(prompt.indexOf('\n')+1))
      views.push(view)
      const line = (content,done) => JSON.stringify({model,message:{role:'assistant',content},done,
        ...(done ? {done_reason:'stop'}:{})})+'\n'
      const answer = view.choices.length ? '1:1' : 'done'
      return new Response(line(answer,false)+(broken ? '' : line('',true)),{headers:{'content-type':'application/x-ndjson'}})
    }})
  }
  const host = start({model:scripted('executor'),planner:scripted('review',true)})
  assert.notEqual((await host.submit(goal)).status,'done')
  assert.equal(writes.length,0)
  await host.close()
  const result = await start({model:scripted('executor'),planner:scripted('review')}).submit(goal)
  assert.equal(result.verified,3)
  assert.equal(views.length,10)
})

test('incomplete, contradictory, conditional and risky goals stop before any model or write', async t => {
  const {start,app,writes,asks,issues,pick,views} = await fixture(t)
  const host = start({model:pick,planner:pick})
  app.rows.push(box('同意协议','bad'))
  for (const text of [
    '勾选 Grid，然后清空文件','勾选 Grid，然后勾选 Missing','不要勾选 Grid','check Grid if ready',
    'Check Grid then uncheck Grid','点击 Outline 然后勾选 Outline active',
    'Type "unfinished into Caption','Type "a" into Caption then type "b" into Caption',
    '勾选 Grid，再在 Other field 中输入“private-note”','勾选同意协议','点击删除','在密码中输入“1234”',
    'check Grid, then','check Gr','check Grid or Rulers','勾选 Grid，然后在 Caption 中输入“x”然后',
  ]) {
    const result = await host.submit(text)
    assert.equal(result.status,'blocked',text)
  }
  assert.ok(issues.includes('occupied') && issues.includes('ambiguous') && issues.includes('missing'))
  assert.deepEqual([writes.length,asks.length,views.length],[0,0,0])
})

test('a press needs a unique independent result or an explicit expectation', async t => {
  const {rows,start,app,writes,issues,pick,views} = await fixture(t)
  const host = start({model:pick})
  app.rows.push(box('Outline enabled','h'))
  assert.equal((await host.submit('Click Outline')).status,'blocked')
  assert.equal(issues.at(-1),'ambiguous')
  app.rows.pop()
  rows.proof.label='Applied'
  assert.equal((await host.submit('Click Outline')).status,'blocked')
  assert.equal(issues.at(-1),'indicator')
  assert.equal(views.length,0)
  assert.equal((await host.submit('点击「Outline」并核验「Applied」已勾选')).status,'done')
  assert.deepEqual(writes.map(v=>v.action),['press'])
  assert.equal((await host.submit('Click Outline and verify Applied is checked')).dispatched,0)
})

test('a grant cannot transfer to a changed later goal or a new interpretation while approval is pending', async t => {
  for (const mode of ['later','other','evidence','revoked','panel']) {
    const {app,start,rows,writes} = await fixture(t)
    app.approve = q => {
      if (mode === 'later') rows.rulers.ref='changed'
      if (mode === 'other') app.rows.push(box('Grid and Rulers','extra'))
      if (mode === 'evidence') rows.proof.ref='changed'
      if (mode === 'revoked') app.permit=false
      if (mode === 'panel') app.panel=true
      return ok(q)
    }
    const result = await start().submit('Check Grid and Rulers then click Outline')
    assert.equal(result.status,'stale',mode)
    assert.equal(writes.length,0,mode)
  }
})

test('a rollback after verified readback cannot be silently repaired during a later step', async t => {
  const {app,start,rows,writes,issues} = await fixture(t)
  app.approve = q => { if (q.step===2) rows.grid.checked=false; return ok(q) }
  const result = await start().submit('Check Grid then check Rulers')
  assert.equal(result.status,'stale')
  assert.equal(result.verified,1)
  assert.equal(issues.at(-1),'changed')
  assert.deepEqual(writes.map(c=>c.ref),['a'])
})

test('a replacement has a new task interpretation, new approval and no stale private arguments', async t => {
  const {app,start,asks,writes} = await fixture(t)
  const asked = Promise.withResolvers(), late = Promise.withResolvers()
  app.approve = (q,signal) => {
    if (q.goal.startsWith('Type')) { asked.resolve(signal); return late.promise }
    return ok(q)
  }
  const host = start()
  const prev = host.submit('Type "private-note" into Caption')
  const signal = await Promise.race([asked.promise,prev.then(()=>null)])
  assert.ok(signal)
  const next = host.replace('Check Grid')
  late.resolve(ok(asks[0]))
  assert.equal((await prev).status,'replaced')
  assert.ok(signal.aborted)
  assert.equal((await next).status,'done')
  assert.deepEqual(writes.map(c=>c.ref),['a'])
  assert.notEqual(asks[0].id,asks[1].id)
  assert.doesNotMatch(JSON.stringify(asks.slice(1)),/private-note/)
})

const requireOutline = 'Must click Outline and verify Outline active is checked and Rulers is checked'

test('dual selectors receive only the button, never the evidence labels or a way to set them',async t=>{
  const {app,start,rows,views,pick,asks,writes,issues} = await fixture(t)
  app.afterWrite = () => { rows.rulers.checked = true }
  const host = start({model:pick,planner:pick})
  const first = await host.submit(requireOutline)
  assert.deepEqual([first.status,first.dispatched,first.verified],['done',1,1])
  assert.deepEqual(views.map(v=>v.choices),[['Press Outline'],['Press Outline'],[],[]])
  assert.doesNotMatch(JSON.stringify(views),/Outline active|Rulers/)
  assert.match(asks[0].detail,/Must Press Outline.*Outline active.*Rulers/)
  assert.equal((await host.submit(requireOutline)).status,'blocked')
  assert.equal(issues.at(-1),'already-satisfied')
  assert.equal(views.length,4)
  assert.deepEqual(writes.map(c=>c.ref),['c'])
  assert.deepEqual(asks.map(q=>q.kind),['action','done'])
})

test('a pending mandatory click is withdrawn on replacement and a late approval cannot revive it',async t=>{
  const {app,start,asks,writes,events} = await fixture(t)
  const waiting = Promise.withResolvers(), delayed = Promise.withResolvers()
  app.approve = (q,signal)=>{
    if (q.goal===requireOutline) { waiting.resolve(signal);return delayed.promise }
    return ok(q)
  }
  const host = start()
  const pending = host.submit(requireOutline)
  const signal = await Promise.race([waiting.promise,pending.then(()=>null)])
  assert.ok(signal)
  const next = host.replace('Check Grid')
  delayed.resolve(ok(asks[0]))
  assert.equal((await pending).status,'replaced')
  assert.equal((await next).status,'done')
  assert.equal(signal.aborted,true)
  assert.deepEqual(writes.map(c=>c.ref),['a'])
  assert.deepEqual(events.filter(e=>e.id===asks[0].id).map(e=>e.phase),['asked','cancelled'])
})

test('a second approval or final confirmation cannot ignore a revoked button result',async t=>{
  for (const when of ['next','finish']) {
    const {app,start,rows,writes} = await fixture(t)
    app.afterWrite = () => { rows.rulers.checked = true }
    app.approve = q=>{
      if (q.step===2) rows.rulers.checked=false
      return ok(q)
    }
    const result=await start().submit(requireOutline+(when==='next'?', then check Reviewed':''))
    assert.notEqual(result.status,'done')
    assert.equal(result.verified,1)
    assert.deepEqual(writes.map(c=>c.ref),['c'])
  }
})

test('mandatory button tasks stop on dissent, audit failure, premature completion or prior satisfaction',async t=>{
  for (const mode of ['dissent','audit','done','prior']) {
    const {app,start,rows,pick,writes,issues} = await fixture(t)
    if (mode==='audit') app.audit = e => e.phase!=='dispatch'
    if (mode==='prior') rows.proof.checked = rows.rulers.checked = true
    const host = start({model:mode==='done' ? async ()=>'done' : pick,planner:mode==='dissent' ? async ()=>'done' : undefined})
    const result = await host.submit((mode==='prior' ? 'Check Grid, then ' : '') + requireOutline)
    assert.notEqual(result.status,'done')
    assert.equal(writes.length,0)
    if (mode==='prior') assert.deepEqual(issues,['already-satisfied'])
    if (mode==='audit') assert.equal(result.status,'audit-error')
  }
})

test('approval refusal, failed durable audit, early done and reviewer dissent never release a write', async t => {
  for (const mode of ['refusal','audit','done','veto']) {
    const {app,start,writes} = await fixture(t)
    if (mode==='refusal') app.approve = q => ({id:q.id,outcome:'rejected'})
    if (mode==='audit') app.audit = e => e.phase!=='dispatch'
    const host = start(mode==='done' ? {model:async ()=>'done'} :
      mode==='veto' ? {planner:async ()=>'blocked'} : {})
    const result = await host.submit('check Grid')
    assert.notEqual(result.status,'done')
    assert.equal(writes.length,0)
    if (mode==='audit') assert.equal(result.status,'audit-error')
  }
})

test('the host rejects any preset action list and requires real permission, audit and decision callbacks', async t => {
  const {start} = await fixture(t)
  for (const key of ['authorize','approve','audit','model','planner','onIssue','actions']) {
    assert.throws(()=>start({[key]:false}),key)
  }
})
