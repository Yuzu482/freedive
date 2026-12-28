// Public SDK only. Each application is an in-memory transport. No desktop,
// network, provider key, driver executable or file-backed fixture is needed.
import assert from 'node:assert/strict'
import {test} from 'node:test'
import {createDesktopHost,openDesktop} from '@freedive/core/desktop'

const openNotes = 'Click Advanced, then check Notes'
const full = openNotes+', then type "private-draft" into Caption'
const allow = q => ({id:q.id,outcome:'allowed-once'})
const box = (label,ref) => ({role:'check',label,ref,enabled:true,checked:false})
const counts = r => [r.status,r.dispatched,r.receipts,r.verified]

async function fixture(t) {
  const button = {role:'button',label:'Advanced',ref:'private-button',enabled:true}
  const proof = {...box('Advanced active','private-proof'),enabled:false}
  const notes = box('Notes','private-notes')
  const caption = {role:'text',label:'Caption',ref:'private-field',enabled:true,value:''}
  const rows = [button,proof,box('Grid','private-grid')]
  const writes=[], events=[], prompts=[], questions=[], issues=[], effects=[], failures=[]
  let revision=0, lease=0, afterPress=0, visible=0
  const app = {
    rows,notes,caption,proof,writes,events,prompts,questions,issues,
    frame(n) { if (n===1) rows.push(notes,caption) },
    decision:allow,
  }
  const session = await openDesktop({pid:82,transport:{
    async request(c) {
      const ack={id:c.id,ok:true}
      if (c.op==='list') return {...ack,windows:[{title:'private-document',window:'5'}]}
      if (c.pid!==82 || c.window!=='5') failures.push('scope')
      if (c.op==='read') {
        if (writes.length===1 && writes[0].action==='press') app.frame(++afterPress)
        visible = rows.includes(notes) ? visible+1 : 0
        lease=++revision
        rows.reverse() // Real reordering, with unchanged control identities.
        const controls=structuredClone(rows)
        app.onSnapshot?.(controls)
        return {...ack,revision,controls,panel:!!app.panel,
          ...(c.observeRegions && app.regions ? {regions:structuredClone(app.regions)} : {})}
      }
      const row=rows.find(item=>item.ref===c.ref)
      if (!row?.enabled || !lease || c.revision!==lease) failures.push('stale')
      if (events.at(-1)?.phase!=='dispatch' || events.at(-1)?.id!==questions.at(-1)?.id)
        failures.push('unapproved')
      lease=0
      writes.push(c)
      if (c.action==='press' && row===button) proof.checked=!app.ignorePress
      else if (c.action==='press' && row===app.second) app.expand()
      else if (c.action==='check' && row?.role==='check') row.checked=c.checked
      else if (c.action==='fill' && row===caption && !row.value) row.value=c.value
      else failures.push('wrong action')
      return {...ack,delivered:true}
    },
    close(){},
  }})
  const choose = slot => async input=>{
    prompts.push({slot,input,visible})
    if (slot==='reviewer' && app.veto && input.choices.includes('Check Notes')) return 'blocked'
    return input.choices.length ? '1:1' : 'done'
  }
  const host=createDesktopHost({
    session,window:'5',timeoutMs:4000,
    authorize:t=>t.pid===82 && t.window==='5' && t.title==='private-document' && !app.revoked,
    model:choose('executor'),planner:choose('reviewer'),
    async approve(q,signal) {
      questions.push(q)
      return app.decision(q,signal)
    },
    onIssue:i=>issues.push(i),
    onEffect:r=>effects.push(r),
    audit(e){ events.push(e);return app.audit?.(e) },
  })
  t.after(async()=>{
    await host.close()
    await session.close()
    assert.deepEqual(failures,[])
    assert.doesNotMatch(JSON.stringify({prompts,events,effects,issues}),/private-|Advanced active/)
    assert.doesNotMatch(JSON.stringify({events,effects,issues}),/Advanced|Notes|Caption|Grid/)
    assert.equal(new Set(questions.map(q=>q.id)).size,questions.length)
  })
  return {device:app,host,proof,notes,caption,rows,writes,events,prompts,questions,issues}
}

test('dynamic host waits for a stable, verified target without extra model or approval calls',async t=>{
  for (const [goal,first] of [[full,1],['点击 Advanced，然后勾选 Notes，然后在 Caption 中输入“private-draft”',3]]) {
    const {device,host,notes,caption,questions,prompts,events,writes}=await fixture(t)
    device.frame=n=>{ if (n===first) device.rows.push(notes,caption) }
    const result=await host.submit(goal)
    assert.deepEqual(counts(result),['done',3,3,3])
    assert.deepEqual(writes.map(c=>c.ref),['private-button','private-notes','private-field'])
    assert.ok(notes.checked)
    assert.equal(caption.value,'private-draft')
    assert.deepEqual(questions.map(q=>q.kind),['action','action','action','done'])
    assert.match(questions[0].detail,/Advanced active/)
    assert.match(questions[0].detail,/Wait for 2/)
    assert.doesNotMatch(questions[0].detail,/private-draft/)
    assert.match(questions[2].detail,/private-draft/)
    for (const slot of ['executor','reviewer']) {
      const calls=prompts.filter(p=>p.slot===slot)
      assert.doesNotMatch(calls[0].input.goal,/Caption|Notes/)
      assert.deepEqual(calls.map(p=>p.input.choices),[['Press Advanced'],['Check Notes'],['Fill Caption'],[]])
      assert.ok(calls[1].visible>=2)
    }
    for (const q of questions.slice(0,3)) {
      assert.deepEqual(events.filter(e=>e.id===q.id).map(e=>e.phase),
        ['asked','allowed','released','dispatch','receipt','verified'])
    }
    assert.equal(events.at(-1).status,'done')
  }
})

test('a deferred target cannot rescue an invalid plan or an already satisfied prerequisite',async t=>{
  const {host,proof,writes,questions,prompts}=await fixture(t)
  for (const goal of ['Check Grid, then check Notes','Click Missing, then check Notes',
    openNotes+', then uncheck Notes',openNotes+', then click Delete',
    'Click Advanced, then type "private-draft" into Password']) {
    assert.equal((await host.submit(goal)).status,'blocked',goal)
  }
  proof.checked=true
  assert.notEqual((await host.submit(openNotes)).status,'done')
  assert.deepEqual([writes.length,questions.length,prompts.length],[0,0,0])
})

test('an absent target exhausts a bounded read-only wait without pressing again',{timeout:6500},async t=>{
  const {device,host,writes,prompts,questions,issues}=await fixture(t)
  let reads=0
  device.frame=()=>{ reads++ }
  assert.deepEqual(counts(await host.submit(openNotes)),['blocked',1,1,1])
  assert.ok(issues.includes('not-appeared'))
  assert.equal(reads,6) // One button readback, a normal observation and four retries.
  assert.deepEqual(writes.map(w=>w.action),['press'])
  assert.deepEqual(questions.map(q=>q.kind),['action'])
  assert.equal(prompts.length,2)
})

test('revealing the missing controls cannot verify the button on its own',async t=>{
  const {device,host,questions,writes}=await fixture(t)
  device.ignorePress=true
  assert.deepEqual(counts(await host.submit(openNotes)),['unverified',1,1,0])
  assert.deepEqual(writes.map(w=>w.action),['press'])
  assert.equal(questions.length,1)
})

test('a target appearing during the opener approval invalidates that approval',async t=>{
  const {device,host,questions,writes}=await fixture(t)
  device.decision=q=>{device.rows.push(device.notes);return allow(q)}
  assert.deepEqual(counts(await host.submit(openNotes)),['stale',0,0,0])
  assert.equal(questions.length,1)
  assert.equal(writes.length,0)
})

test('the first sighting pins identity, including controls for later groups',async t=>{
  for (const mode of ['replace','vanish','duplicate','occupied','panel','rollback','existing']) {
    const {device,host,notes,caption,rows,questions,writes}=await fixture(t)
    if (mode==='existing') rows.push(caption)
    device.frame=n=>{
      if (n===1) {
        rows.push(notes)
        if (mode!=='existing') rows.push(caption)
        if (mode==='existing') caption.ref='another'
        if (mode==='occupied') caption.value='private-user-input'
        if (mode==='duplicate') rows.push({...box('Ｎotes','other'),enabled:false})
      }
      if (n===2) {
        if (mode==='replace') notes.ref='other-note'
        if (mode==='vanish') rows.splice(rows.indexOf(notes),1)
        if (mode==='panel') device.panel=true
        if (mode==='rollback') device.proof.checked=false
      }
    }
    const result=await host.submit(full)
    assert.notEqual(result.status,'done',mode)
    assert.deepEqual(writes.map(w=>w.action),['press'],mode)
    assert.equal(questions.length,1,mode)
    if (mode==='occupied') assert.equal(caption.value,'private-user-input')
  }
})

test('a newly bound control needs its own current approval, agreement, audit and intact proof',async t=>{
  for (const mode of ['deny','replace','proof','panel','revoke','audit','veto']) {
    const {device,host,notes,proof,events,writes}=await fixture(t)
    device.veto=mode==='veto'
    device.audit=e=>!(mode==='audit' && e.step===2 && e.phase==='dispatch')
    device.decision=q=>{
      if (q.step===2) {
        if (mode==='deny') return {id:q.id,outcome:'rejected'}
        if (mode==='replace') notes.ref='replacement'
        if (mode==='proof') proof.checked=false
        if (mode==='panel') device.panel=true
        if (mode==='revoke') device.revoked=true
      }
      return allow(q)
    }
    const result=await host.submit(openNotes)
    assert.notEqual(result.status,'done',mode)
    assert.deepEqual(writes.map(c=>c.action),['press'],mode)
    assert.equal(notes.checked,false)
    assert.equal(events.filter(e=>e.phase==='verified').length,1)
    if (mode==='deny') assert.equal(result.status,'denied')
    if (mode==='audit') assert.equal(result.status,'audit-error')
  }
})

test('replacement while waiting for a new control retires the pending plan',{timeout:6500},async t=>{
  const {device,host,writes,events,questions}=await fixture(t)
  const waiting=Promise.withResolvers()
  device.frame=()=>{if (events.some(e=>e.phase==='verified')) waiting.resolve(true)}
  const previous=host.submit(full)
  assert.equal(await Promise.race([waiting.promise,previous.then(()=>false)]),true)
  const current=host.replace('Check Grid')
  device.rows.push(device.notes,device.caption)
  assert.equal((await previous).status,'replaced')
  assert.deepEqual(counts(await current),['done',1,1,1])
  assert.deepEqual(writes.map(c=>c.ref),['private-button','private-grid'])
  assert.deepEqual(questions.map(q=>q.kind),['action','action','done'])
  assert.notEqual(questions[0].runId,questions[1].runId)
  assert.doesNotMatch(JSON.stringify(questions.slice(1)),/private-draft|Caption|Notes/)
})

test('stop during discovery leaves the verified press alone and cancels retries',{timeout:3000},async t=>{
  const {device,host,writes,events,questions,prompts}=await fixture(t)
  const waiting=Promise.withResolvers()
  let reads=0
  device.frame=()=>{
    reads++
    if (events.some(e=>e.phase==='verified')) waiting.resolve(true)
  }
  const work=host.submit(openNotes)
  assert.equal(await Promise.race([waiting.promise,work.then(()=>false)]),true)
  await host.stop()
  assert.deepEqual(counts(await work),['cancelled',1,1,1])
  assert.deepEqual([reads,questions.length,writes.length,prompts.length],[2,1,1,2])
  assert.equal(events.at(-1).status,'cancelled')
})

test('a competing label first seen during final approval prevents completion',async t=>{
  const {device,host,rows,questions,events}=await fixture(t)
  device.decision=q=>{
    if (q.kind==='done') rows.push({role:'button',label:'Notes',ref:'private-rival',enabled:true})
    return allow(q)
  }
  const result=await host.submit(openNotes)
  assert.deepEqual(questions.map(q=>q.kind),['action','action','done'])
  assert.equal(result.verified,2)
  assert.notEqual(result.status,'done')
  assert.equal(events.at(-1).status,result.status)
})

test('a new cross-role namesake during approval invalidates the bound target',async t=>{
  const {device,host,rows,questions,writes,notes,events}=await fixture(t)
  device.decision=q=>{
    if (q.kind==='action' && q.step===2)
      rows.push({role:'button',label:'Ｎotes',ref:'private-other',enabled:true})
    return allow(q)
  }
  const result=await host.submit(openNotes)
  assert.notEqual(result.status,'done')
  assert.deepEqual(questions.map(q=>q.label),['Press Advanced','Check Notes'])
  assert.deepEqual(writes.map(c=>c.ref),['private-button'])
  assert.equal(events.filter(e=>e.phase==='dispatch').length,1)
  assert.equal(notes.checked,false)
})

test('conflicting roles for a missing label block the entire plan before opening',async t=>{
  const {host,prompts,questions,writes}=await fixture(t)
  const result=await host.submit(openNotes+', then type "private-draft" into Notes')
  assert.deepEqual(counts(result),['blocked',0,0,0])
  assert.deepEqual([prompts.length,questions.length,writes.length],[0,0,0])
})

test('one transient replacement of a later target during readback stops the plan',async t=>{
  const {device,host,rows,notes,questions,writes}=await fixture(t)
  const grid=rows.find(row=>row.label==='Grid')
  let injected=false
  device.onSnapshot=controls=>{
    if (!notes.checked || injected) return
    // Change only this copy. Even the very next read would show the original.
    controls.find(row=>row.label==='Grid').ref='private-temporary'
    injected=true
  }
  const result=await host.submit(openNotes+', then check Grid')
  assert.equal(injected,true)
  assert.notEqual(result.status,'done')
  assert.deepEqual(writes.map(c=>c.ref),['private-button','private-notes'])
  assert.deepEqual(questions.map(q=>q.label),['Press Advanced','Check Notes'])
  assert.equal(grid.checked,false)
})

test('renaming an existing control cannot supply a new target with a recycled reference',async t=>{
  const {device,host,rows,questions,writes}=await fixture(t)
  const grid=rows.find(row=>row.label==='Grid')
  device.frame=n=>{ if (n===1) grid.label='Notes' }
  const result=await host.submit(openNotes)
  assert.equal(grid.label,'Notes')
  assert.notEqual(result.status,'done')
  assert.deepEqual(writes.map(c=>c.ref),['private-button'])
  assert.deepEqual(questions.map(q=>q.label),['Press Advanced'])
  assert.equal(grid.checked,false)
})

test('two nested presses each need their own independent, stable evidence and approval',async t=>{
  for (const mode of ['normal','early','already-open','no-proof']) {
    const {device,host,rows,notes,questions,writes,prompts}=await fixture(t)
    const marker=box('Expanded','private-expanded')
    device.second={role:'button',label:'Details',ref:'private-details',enabled:true}
    device.frame=n=>{
      if (n===1) rows.push(device.second)
      if (n===2) {
        marker.checked=mode==='already-open'
        rows.push(marker)
        if (mode==='early') rows.push(notes)
      }
    }
    device.expand=()=>{marker.checked=true;rows.push(notes)}
    const condition=mode==='no-proof' ? '' : ' and verify Expanded is checked'
    const result=await host.submit('Click Advanced then click Details'+condition+' then check Notes')
    const targets=mode==='normal' ? ['private-button','private-details','private-notes'] :
      mode==='no-proof' ? [] : ['private-button']
    assert.deepEqual(writes.map(row=>row.ref),targets,mode)
    assert.equal(questions.filter(q=>q.kind==='action').length,targets.length)
    assert.equal(result.verified,targets.length)
    assert.equal(result.status,mode==='normal' ? 'done' : 'blocked',mode)
    if (mode==='normal') {
      const calls=prompts.filter(p=>p.slot==='executor')
      assert.doesNotMatch(calls[0].input.goal,/Details|Expanded|Notes/)
      assert.doesNotMatch(calls[1].input.goal,/Expanded|Notes/)
      assert.match(calls[2].input.goal,/Notes/)
    }
  }
})

test('wait for enablement, preserve completed progress and stop on a withdrawn value',async t=>{
  for (const mode of ['enable','met','withdraw-check','withdraw-text','withdraw-proof']) {
    const {device,host,notes,caption,rows,writes,questions}=await fixture(t)
    device.frame=n=>{
      if (n===1) {
        rows.push(notes,caption)
        notes.enabled=mode!=='enable'
        notes.checked=mode==='met' || mode==='withdraw-check'
        if (mode==='withdraw-text') caption.value='private-draft'
      }
      if (n===2 && mode==='withdraw-check') notes.checked=false
      if (n===2 && mode==='withdraw-text') caption.value=''
      if (n===3) notes.enabled=true
    }
    let withdrawn=false
    device.onSnapshot=controls=>{
      if (mode==='withdraw-proof' && notes.checked && !withdrawn) {
        controls.find(c=>c.ref===device.proof.ref).checked=false
        withdrawn=true
      }
    }
    const result=await host.submit(full)
    const targets=mode==='met' ? ['press','fill'] : mode==='enable' ? ['press','check','fill'] :
      mode==='withdraw-proof' ? ['press','check'] : ['press']
    assert.equal(result.status,mode.startsWith('withdraw') ? 'blocked' : 'done',mode)
    assert.deepEqual(writes.map(c=>c.action),targets,mode)
    assert.equal(questions.filter(q=>q.kind==='action').length,targets.length)
    assert.equal(withdrawn,mode==='withdraw-proof')
  }
})

test('a newly loaded table and a lagging filter result are verified separately',async t=>{
  for (const mode of ['filter-first','filter-later','duplicate','incomplete','no-projection']) {
    const {device,host,rows,caption,notes,writes,questions,prompts}=await fixture(t)
    const list={ref:'private-table',role:'table',label:'Drafts',complete:mode!=='incomplete',
      items:[],selected:[]}
    if (mode!=='no-projection') device.regions=[]
    const populate=()=>{list.items=['private-draft','private-other']}
    if (mode==='filter-first') {
      rows.push(caption)
      populate()
      device.regions.push(list)
    }
    let filtering=0
    device.onSnapshot=()=>{
      if (writes.at(-1)?.action==='press' && !rows.includes(notes) && mode==='filter-first') rows.push(notes)
      if (caption.value && ++filtering===2) list.items=['private-draft']
    }
    device.frame=n=>{
      if (n===1) {
        rows.push(caption)
        device.regions.push(list)
      }
      if (n===2) populate()
      if (n===3 && mode==='duplicate') rows.push(box('Ｄrafts','other'))
    }
    const filter='Filter Drafts by "private-draft" in Caption'
    const goal=mode==='filter-first' ? filter+', then '+openNotes : 'Click Advanced, then '+filter
    const result=await host.submit(goal)
    if (mode.startsWith('filter-')) {
      assert.equal(result.status,'done',mode)
      assert.deepEqual(writes.map(c=>c.action),mode==='filter-first' ? ['fill','press','check'] : ['press','fill'])
      assert.deepEqual(writes.find(c=>c.action==='fill').regionRefs,['private-table'])
      assert.equal(result.verified,writes.length)
      assert.ok(filtering>=3)
      assert.match(questions.find(q=>q.label==='Fill Caption').detail,/table/)
    } else {
      assert.equal(result.status,'blocked',mode)
      assert.deepEqual(writes.map(c=>c.action),mode==='no-projection' ? [] : ['press'])
    }
    assert.doesNotMatch(JSON.stringify(prompts),/Drafts|private-/)
  }
})
