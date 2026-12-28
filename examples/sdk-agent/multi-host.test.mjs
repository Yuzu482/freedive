// Public SDK only. Simulate a single granted window and fresh, one-use write
// leases. No control references survive a reset, even for a repeated layout.
import assert from 'node:assert/strict'
import {test} from 'node:test'
import {createDesktopHost,openDesktop} from '@freedive/core/desktop'

const request='Goals: Check Notes; Type "private-draft" into Caption'
const box=(label='Notes',checked=false)=>({role:'check',label,checked,enabled:true})
const text=(label='Caption',value='')=>({role:'text',label,value,enabled:true})
const gate=(label,marker=label+' active')=>[
  {role:'button',label,enabled:true},{...box(marker),enabled:false},
]
const allow=q=>({id:q.id,outcome:'allowed-once'})
const counts=r=>[r.status,r.dispatched,r.receipts,r.verified]
const done=n=>['done',n,n,n]

async function fixture(t,...rows) {
  let serial=0,revision=0,lease=0
  const errors=[],ids=new Set()
  const app={
    reset(...rows) {
      this.rows=[]
      this.add(...rows)
      this.writes=[]
      this.asks=[]
      this.events=[]
      this.prompts={model:[],planner:[]}
    },
    add(...rows){this.rows.push(...rows.map(row=>({...row,ref:'private-'+(++serial)})))},
    row(label){return this.rows.find(row=>row.label===label)},
    labels(){return this.writes.map(w=>w.label)},
    async run(goal=request) { return counts(await this.host.submit(goal)) },
  }
  app.reset(...rows)
  const session=await openDesktop({pid:61,transport:{
    async request(c) {
      const ack={id:c.id,ok:true}
      if (c.op==='list') return {...ack,windows:[{title:'private-title',window:'9'}]}
      if (c.pid!==61 || c.window!=='9') errors.push('wrong window')
      if (c.op==='read') {
        lease=++revision
        const controls=structuredClone(app.rows)
        if (revision%2) controls.reverse()
        app.onRead?.(controls)
        return {...ack,revision,panel:false,controls}
      }
      const row=app.rows.find(r=>r.ref===c.ref)
      const q=app.asks.at(-1),event=app.events.at(-1)
      if (!row?.enabled || !lease || lease!==c.revision) errors.push('invalid lease')
      if (q?.kind!=='action' || event?.phase!=='dispatch' || event.id!==q.id)
        errors.push('missing approval or audit')
      lease=0
      app.writes.push({...c,label:row.label})
      if (c.action==='check' && row.role==='check') row.checked=c.checked
      else if (c.action==='fill' && row.role==='text' && !row.value) row.value=c.value
      else if (c.action==='press' && row.role==='button') {
        const proof=app.rows[app.rows.indexOf(row)+1]
        const desired=app.expectChecked ?? true
        if (proof?.role!=='check' || proof.checked===desired) errors.push('invalid or repeated opener')
        else proof.checked=desired
      } else errors.push('unexpected write')
      app.after?.(row)
      return {...ack,delivered:true}
    },
    close(){},
  }})
  const select=slot=>async input=>{
    app.prompts[slot].push(input)
    return input.choices.length ? '1:1' : 'done'
  }
  app.host=createDesktopHost({
    session,window:'9',authorize:w=>!app.revoked && w.pid===61 && w.window==='9' && w.title==='private-title',
    model:select('model'),planner:select('planner'),
    approve:async(q,signal)=>{
      if (ids.has(q.id)) errors.push('approval reused')
      ids.add(q.id)
      app.asks.push(q)
      return app.review ? app.review(q,signal) : allow(q)
    },
    audit:e=>{app.events.push(e);return app.audit?.(e)},
  })
  t.after(async()=>{
    await app.host.close()
    await session.close()
    assert.deepEqual(errors,[])
    assert.doesNotMatch(JSON.stringify(app.prompts),/private-|海风| active|已启用|Expanded/)
    assert.doesNotMatch(JSON.stringify(app.events),/private-|Notes|Caption|海风|注释|高级/)
  })
  return app
}

test('multi-goal host shares one verified disclosure and separately approves all remaining writes',async t=>{
  for (const [goal,entry,marker,label,field,value] of [
    [request,'Advanced','Advanced active','Notes','Caption','private-draft'],
    ['目标：注释已勾选；在说明中输入“海风”','高级','高级 已启用','注释','说明','海风'],
  ]) {
    const app=await fixture(t,...gate(entry,marker))
    app.after=row=>{if (row.label===entry) app.add(box(label),text(field))}
    assert.deepEqual(await app.run(goal),done(3))
    assert.equal(app.labels()[0],entry)
    assert.deepEqual(app.labels().slice(1).sort(),[label,field].sort())
    assert.ok(app.row(label).checked)
    assert.equal(app.row(field).value,value)
    assert.deepEqual(app.asks.map(q=>q.kind),['action','action','action','done'])
    assert.ok(app.asks.every(q=>q.goal===goal))
    assert.match(app.asks[0].detail,/Inferred/i)
    assert.ok(!app.asks[0].detail.includes(value))
    assert.ok(app.asks[app.labels().indexOf(field)].detail.includes(value))
    assert.deepEqual(app.events.filter(e=>e.phase==='verified').map(e=>e.id),app.asks.slice(0,3).map(q=>q.id))
    for (const prompts of Object.values(app.prompts)) {
      assert.deepEqual(prompts[0].choices,['Press '+entry])
      assert.ok(!prompts[0].goal.includes(label) && !prompts[0].goal.includes(field))
    }
    assert.deepEqual(await app.run(goal),done(0))
    assert.equal(app.writes.length,3)
    assert.deepEqual(app.asks.slice(4).map(q=>q.kind),['done'])
  }
})

test('independent disclosures bind only their own requested controls',async t=>{
  const app=await fixture(t,...gate('Show Notes'),...gate('Show Caption'))
  app.after=row=>{
    if (row.label==='Show Notes') app.add(box())
    if (row.label==='Show Caption') app.add(text())
  }
  assert.deepEqual(await app.run(),done(4))
  const labels=app.labels()
  assert.deepEqual(labels.toSorted(),['Caption','Notes','Show Caption','Show Notes'])
  for (const target of ['Notes','Caption']) assert.ok(labels.indexOf('Show '+target)<labels.indexOf(target))
  assert.ok(app.row('Notes').checked)
  assert.equal(app.row('Caption').value,'private-draft')
})

test('separate demonstrations can share a prefix without asking for it twice or replaying a draft',async t=>{
  const app=await fixture(t,...gate('Palette'))
  app.after=row=>{
    if (row.label==='Palette') app.add(box(),...gate('Tools','Expanded'))
    if (row.label==='Tools') app.add(text())
  }
  assert.deepEqual(await app.run('Click Palette then check Notes'),done(2))
  app.reset(...gate('Palette'))
  assert.deepEqual(await app.run('Click Palette then click Tools and verify Expanded is checked then type "private-old" into Caption'),done(3))
  const old=new Set(app.rows.map(row=>row.ref))
  app.reset(...gate('Palette'))
  assert.deepEqual(await app.run('Goals: Type "private-new" into Caption; Check Notes'),done(4))
  assert.equal(app.labels()[0],'Palette')
  assert.deepEqual(app.labels().toSorted(),['Caption','Notes','Palette','Tools'])
  assert.ok(app.labels().indexOf('Tools')<app.labels().indexOf('Caption'))
  assert.ok(app.writes.every(w=>!old.has(w.ref)))
  assert.doesNotMatch(JSON.stringify(app.asks),/private-old/)
  assert.equal(app.row('Caption').value,'private-new')
})

test('six goals and three distinct disclosures fit one run with one final confirmation',async t=>{
  const app=await fixture(t,...gate('Show Notes'),...gate('Show Caption'),...gate('Show Grid'),
    box('Guides',true),box('Rulers'),box('Headers'))
  app.after=row=>{
    if (row.label==='Show Notes') app.add(box())
    if (row.label==='Show Caption') app.add(text())
    if (row.label==='Show Grid') app.add(box('Grid'))
  }
  assert.deepEqual(await app.run(request+'; Check Grid; Uncheck Guides; Check Rulers; Check Headers'),done(9))
  assert.deepEqual(app.labels().toSorted(),
    ['Caption','Grid','Guides','Headers','Notes','Rulers','Show Caption','Show Grid','Show Notes'])
  for (const target of ['Caption','Grid','Notes'])
    assert.ok(app.labels().indexOf('Show '+target)<app.labels().indexOf(target))
  assert.equal(app.row('Guides').checked,false)
  assert.equal(app.row('Caption').value,'private-draft')
  assert.equal(app.asks.length,10)
  assert.equal(new Set(app.asks.map(q=>q.runId)).size,1)
  assert.equal(app.asks.at(-1).kind,'done')
})

test('a disabled first goal is reconsidered only after its prerequisite is verified',async t=>{
  for (const reveal of [false,true]) {
    const rows=[{...text(),enabled:false},box()]
    const app=await fixture(t,...(reveal ? gate('Advanced') : rows))
    app.after=row=>{
      if (row.label==='Advanced') app.add(...rows)
      if (row.label==='Notes') app.row('Caption').enabled=true
    }
    assert.deepEqual(await app.run('Goals: Type "private-draft" into Caption; Check Notes'),done(reveal ? 3 : 2))
    assert.deepEqual(app.labels().slice(-2),['Notes','Caption'])
    assert.ok(app.prompts.model.slice(0,-2).every(p=>!p.choices.includes('Fill Caption')))
    assert.equal(app.row('Caption').value,'private-draft')
  }
})

test('a newly revealed goal can become enabled while the only other goal is already met',async t=>{
  const app=await fixture(t,box('Grid',true),...gate('Advanced'))
  app.after=row=>{if (row.label==='Advanced') app.add(box())}
  let frames=0
  app.onRead=controls=>{
    if (app.writes.length===1 && ++frames<=2) controls.find(c=>c.label==='Notes').enabled=false
  }
  assert.deepEqual(await app.run('Goals: Check Notes; Check Grid'),done(2))
  assert.deepEqual(app.labels(),['Advanced','Notes'])
  assert.ok(frames>=4)
})

test('a completed goal during review retires that approval, never crediting it as a write',async t=>{
  for (const mode of ['stable','replaced','withdrawn']) {
    const app=await fixture(t,box(),text())
    app.review=q=>{
      if (q.label==='Check Notes') {
        app.row('Notes').checked=true
        if (mode==='replaced') app.row('Notes').ref='private-replacement'
      }
      if (mode==='withdrawn' && q.label==='Fill Caption') app.row('Notes').checked=false
      return allow(q)
    }
    const result=await app.run()
    if (mode==='stable') {
      assert.deepEqual(result,done(1))
      assert.deepEqual(app.labels(),['Caption'])
      assert.deepEqual(app.events.filter(e=>e.id===app.asks[0].id).map(e=>e.phase),['asked','allowed','replanned'])
    } else {
      assert.notEqual(result[0],'done')
      assert.deepEqual(app.labels(),[])
      assert.equal(app.asks.length,mode==='replaced' ? 1 : 2)
    }
  }
})

test('a detour cannot undo the proof of an already verified entrance',async t=>{
  const app=await fixture(t,...gate('Palette','Expanded'))
  app.after=row=>{if (row.role==='button') app.add(box())}
  assert.deepEqual(await app.run('Click Palette and verify Expanded is checked then check Notes'),done(2))
  app.reset(...gate('Widgets','Expanded'))
  app.row('Expanded').checked=true
  app.expectChecked=false
  assert.deepEqual(await app.run('Click Widgets and verify Expanded is unchecked then check Notes'),done(2))
  app.reset(box('Grid',true),...gate('Palette','Expanded'))
  app.expectChecked=true
  app.after=row=>{if (row.label==='Palette') app.add(gate('Widgets')[0])}
  app.review=q=>q.label==='Press Widgets' ? {id:q.id,outcome:'rejected'} : allow(q)
  assert.notEqual((await app.run('Goals: Check Grid; Check Notes'))[0],'done')
  assert.deepEqual(app.labels(),['Palette'])
  assert.deepEqual(app.asks.map(q=>q.label),['Press Palette'])
})

test('a detour keeps completed goals, references and action keys across a changed route',async t=>{
  const goal='Goals: Check Grid; Check Notes; Type "private-draft" into Caption'
  for (const mode of ['before','absent','changed','partial','twice']) {
    const app=await fixture(t,box('Grid'),...gate('Advanced'))
    app.review=q=>{
      if (q.label==='Press Advanced' && mode!=='absent') {
        if (mode==='partial') app.add(box())
        else {
          app.rows.splice(1)
          app.add(...gate('Show Notes'),...gate('Show Caption'))
          if (mode==='changed') app.row('Grid').ref='private-replacement'
        }
      } else if (q.label==='Press Show Caption' && mode==='twice') app.add(text())
      return allow(q)
    }
    app.after=row=>{
      if (row.label==='Advanced') app.add(...gate('Show Notes'),...gate('Show Caption'))
      if (row.label==='Show Notes') app.add(box())
      if (row.label==='Show Caption') app.add(text())
    }
    const result=await app.run(goal)
    const changes=app.events.filter(e=>e.phase==='replanned')
    if (mode==='changed' || mode==='partial') {
      assert.notEqual(result[0],'done')
      assert.deepEqual(app.labels(),['Grid'])
      assert.equal(changes.length,0)
    } else if (mode==='twice') {
      assert.notEqual(result[0],'done')
      assert.deepEqual(app.labels(),['Grid','Show Notes','Notes'])
      assert.equal(changes.length,1)
    } else {
      const extra=mode==='absent' ? ['Advanced'] : []
      assert.deepEqual(result,done(5+extra.length))
      assert.deepEqual(app.labels(),['Grid',...extra,'Show Notes','Notes','Show Caption','Caption'])
      assert.equal(changes.length,1)
      assert.equal(changes[0].id,mode==='before' ? app.asks[1].id : undefined)
      assert.ok(app.events.every(e=>e.runId===changes[0].runId))
    }
  }
})

test('already satisfied and incidental results do not become writes or verification credits',async t=>{
  const app=await fixture(t,box(),box('Grid',true),box('Rulers'))
  app.after=row=>{if (row.label==='Notes') app.row('Rulers').checked=true}
  assert.deepEqual(await app.run('Goals: Check Grid; Check Notes; Check Rulers'),done(1))
  assert.deepEqual(app.labels(),['Notes'])
  assert.deepEqual(app.asks.map(q=>q.kind),['action','done'])
  assert.equal(app.events.filter(e=>e.phase==='verified').length,1)
})

test('an unreachable, occupied or ambiguous remaining goal blocks the whole initial proposal',async t=>{
  const app=await fixture(t)
  for (const rest of [[],[text('Caption','private-existing')],[text(),text('Ｃaption')],[box('Caption')]]) {
    app.reset(box(),...rest)
    assert.notEqual((await app.run())[0],'done')
    assert.deepEqual([app.writes,app.asks,app.prompts.model,app.prompts.planner],[[],[],[],[]])
  }
})

test('a transient incidental match cannot turn into a new permission to restore it',async t=>{
  const app=await fixture(t,box(),box('Grid'))
  let flashed=false
  app.onRead=rows=>{
    if (!flashed && app.writes.length===1) {
      flashed=true
      rows.find(c=>c.label==='Grid').checked=true
    }
  }
  assert.deepEqual(await app.run('Goals: Check Notes; Check Grid'),['blocked',1,1,1])
  assert.ok(flashed)
  assert.deepEqual(app.labels(),['Notes'])
  assert.equal(app.asks.length,1)
})

test('a set of disabled goals is blocked without consulting a selector',async t=>{
  const app=await fixture(t,{...box(),enabled:false},{...text(),enabled:false})
  assert.deepEqual(await app.run(),['blocked',0,0,0])
  assert.deepEqual([app.asks,app.prompts.model,app.prompts.planner],[[],[],[]])
})

test('partial arrivals under one disclosure cannot expose or operate a sibling prematurely',async t=>{
  for (const mode of ['late','replaced','occupied','no-proof','partial']) {
    const app=await fixture(t,...gate('Advanced'))
    app.after=row=>{
      if (row.label!=='Advanced') return
      if (mode==='no-proof') app.row('Advanced active').checked=false
      app.add(box(),text('Caption',mode==='occupied' ? 'private-existing' : ''))
    }
    let reads=0
    app.onRead=controls=>{
      if (app.writes.length!==1) return
      reads++
      if (reads===1 && mode==='replaced') controls.find(c=>c.label==='Notes').ref='private-other'
      if (mode==='partial' || reads<=2 && mode==='late') controls.splice(controls.findIndex(c=>c.label==='Caption'),1)
    }
    app.review=q=>{
      if (q.step===2 && mode==='late' && reads<4) return {id:q.id,outcome:'rejected'}
      return allow(q)
    }
    const result=await app.run()
    if (mode==='late') {
      assert.deepEqual(result,done(3))
      for (const prompts of Object.values(app.prompts)) assert.equal(prompts.length,4)
    } else {
      assert.notEqual(result[0],'done',mode)
      assert.deepEqual(app.labels(),['Advanced'],mode)
      assert.equal(app.asks.length,1)
      assert.equal(result[3],mode==='no-proof'?0:1)
      for (const prompts of Object.values(app.prompts)) assert.equal(prompts.length,1)
    }
  }
})

test('an outstanding write cannot reuse evidence withdrawn during its approval or final check',async t=>{
  for (const mode of ['replace','rollback','already-met','marker','final']) {
    const prechecked=mode==='already-met'
    const app=await fixture(t,...gate('Advanced'))
    app.after=row=>{if (row.label==='Advanced') app.add(box('Notes',prechecked),text())}
    let disturbed=false
    app.review=q=>{
      if (mode==='final' ? q.kind==='done' : q.label==='Fill Caption') {
        disturbed=true
        if (mode==='replace') app.row('Caption').ref='private-new'
        else if (mode==='marker') app.row('Advanced active').checked=false
        else app.row('Notes').checked=false
      }
      return allow(q)
    }
    const result=await app.run()
    assert.ok(disturbed,mode)
    assert.notEqual(result[0],'done',mode)
    const expected=prechecked ? ['Advanced'] : ['Advanced','Notes']
    if (mode==='final') expected.push('Caption')
    assert.deepEqual(app.labels(),expected,mode)
    assert.equal(result[3],expected.length,mode)
    assert.equal(app.events.at(-1).status,result[0])
  }
})

test('rejecting a remaining goal stops the task and retrying does not repeat previous writes',async t=>{
  const app=await fixture(t,...gate('Advanced'))
  app.after=row=>{if (row.label==='Advanced') app.add(box(),text())}
  app.review=q=>q.label==='Fill Caption' ? {id:q.id,outcome:'rejected'} : allow(q)
  assert.deepEqual(await app.run(),['denied',2,2,2])
  assert.deepEqual(app.labels(),['Advanced','Notes'])
  assert.equal(app.row('Caption').value,'')
  const rejected=app.asks.at(-1)
  assert.deepEqual(app.events.filter(e=>e.id===rejected.id).map(e=>e.phase),['asked','rejected'])
  app.review=allow
  assert.deepEqual(await app.run(),done(1))
  assert.deepEqual(app.labels(),['Advanced','Notes','Caption'])
  assert.equal(app.row('Caption').value,'private-draft')
  assert.notEqual(app.asks.at(-2).id,rejected.id)
})

test('a revoked grant or refused dispatch audit prevents the next physical write',async t=>{
  for (const mode of ['revoked','audit']) {
    const app=await fixture(t,box(),text())
    app.review=q=>{
      if (mode==='revoked' && q.label==='Fill Caption') app.revoked=true
      return allow(q)
    }
    app.audit=e=>!(mode==='audit' && e.phase==='dispatch' && e.step===2)
    const result=await app.run()
    assert.deepEqual(result,[mode==='audit'?'audit-error':'stale',1,1,1],mode)
    assert.deepEqual(app.labels(),['Notes'],mode)
    assert.equal(app.asks.at(-1).label,'Fill Caption')
    assert.equal(app.row('Caption').value,'')
    const phases=app.events.filter(e=>e.id===app.asks.at(-1).id).map(e=>e.phase)
    assert.equal(phases.includes('dispatch'),mode==='audit')
    assert.ok(!phases.includes('receipt') && !phases.includes('verified'))
  }
})

test('stop and replacement retire a pending multi-goal approval, including a late allowance',{timeout:5000},async t=>{
  for (const replace of [false,true]) {
    const app=await fixture(t,box(),text(),box('Grid'))
    const waiting=Promise.withResolvers(),late=Promise.withResolvers()
    app.review=(q,signal)=>{
      if (q.label!=='Fill Caption') return allow(q)
      waiting.resolve({q,signal})
      return late.promise
    }
    const old=app.host.submit(request)
    const pending=await Promise.race([waiting.promise,old.then(()=>undefined)])
    assert.ok(pending)
    const next=replace ? app.host.replace('Check Grid') : app.host.stop()
    late.resolve(allow(pending.q))
    assert.deepEqual(counts(await old),[replace?'replaced':'cancelled',1,1,1])
    if (replace) {
      assert.deepEqual(counts(await next),done(1))
      assert.doesNotMatch(JSON.stringify(app.asks.slice(2)),/private-draft|Notes|Caption/)
    } else await next
    assert.ok(pending.signal.aborted)
    assert.equal(app.row('Caption').value,'')
    assert.deepEqual(app.labels(),replace ? ['Notes','Grid'] : ['Notes'])
    assert.deepEqual(app.events.filter(e=>e.id===pending.q.id).map(e=>e.phase),['asked','cancelled'])
  }
})


test('a final disabled goal gets one bounded recheck after a verified checkbox',async t=>{
  for (const mode of ['late','never','lost','replaced','occupied','denied','stop','revoke']) {
    const app=await fixture(t,box(),{...text(),enabled:false})
    let reads=0
    app.onRead=()=>{
      if (++reads===4 && mode==='stop') void app.host.stop()
      if (reads===4 && mode==='revoke') app.revoked=true
      if (reads===4 && !['never','stop','revoke'].includes(mode)) {
        app.row('Caption').enabled=true
        if (mode==='lost') app.row('Notes').checked=false
        if (mode==='replaced') app.row('Caption').ref='private-new'
        if (mode==='occupied') app.row('Caption').value='private-other'
      }
    }
    app.review=q=>mode==='denied' && q.label==='Fill Caption'?{id:q.id,outcome:'rejected'}:allow(q)
    const result=await app.run()
    if (mode==='late') {
      assert.deepEqual(result,done(2))
      assert.equal(reads,9)
      assert.deepEqual(app.labels(),['Notes','Caption'])
      assert.equal(app.row('Caption').value,'private-draft')
      assert.deepEqual(app.asks.map(q=>q.kind),['action','action','done'])
      assert.equal(app.prompts.model.length,3)
      assert.equal(app.prompts.planner.length,3)
    } else {
      assert.notEqual(result[0],'done')
      assert.deepEqual(app.labels(),['Notes'])
      assert.equal(app.asks.length,mode==='denied'?2:1)
      assert.equal(app.prompts.model.length,app.asks.length)
      assert.equal(app.prompts.planner.length,app.asks.length)
      if (mode==='denied') assert.equal(result[0],'denied')
      if (mode==='stop') assert.equal(result[0],'cancelled')
      assert.equal(reads,['stop','revoke'].includes(mode)?4:5,mode)
    }
  }
})

test('initially disabled and scripted requests get no speculative recheck',async t=>{
  for (const goal of ['Goal: Type "private-draft" into Caption','Check Notes then type "private-draft" into Caption']){
    const app=await fixture(t,box(),{...text(),enabled:false})
    let reads=0
    app.onRead=()=>{reads++}
    const result=await app.run(goal)
    assert.equal(result[0],'blocked')
    assert.equal(reads,goal.startsWith('Goal')?1:4)
  }
})
