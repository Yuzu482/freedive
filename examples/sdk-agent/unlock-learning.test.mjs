// Exercise only the installed SDK. No demonstrations name a prerequisite.
// Each submission gets fresh device references in the same granted window.
import assert from 'node:assert/strict'
import {test} from 'node:test'
import {createDesktopHost,createRouteMemory,openDesktop} from '@freedive/core/desktop'

const goals='Goals: Check Other; Type "private-draft" into Caption; Check Grid'
const cold=['Other','Grid','Caption']
const learned=['Grid','Other','Caption']
const hint=/learned|observed/i
const box=(label,checked=false)=>({role:'check',label,enabled:true,checked})

async function fixture(t,scope={}) {
  let revision=0,serial=0,lease=0
  const faults=[],ids=new Set()
  const app={
    async bind(options) {
      await this.host?.close()
      const select=async input=>{
        this.prompts.push(input)
        return input.choices.length?'1:1':'done'
      }
      this.host=createDesktopHost({
        session,window:'6',authorize:w=>w.pid===52 && w.window==='6' && !this.revoked,
        model:select,planner:select,
        approve:async q=>{
          if (ids.has(q.id)) faults.push('reused approval')
          ids.add(q.id)
          this.asks.push(q)
          return {id:q.id,outcome:this.review?.(q)===false?'rejected':'allowed-once'}
        },
        audit:e=>{this.events.push(e);return this.audit?.(e)},
        ...options,
      })
    },
    async run(goal=goals,options={}) {
      const {target={role:'text',label:'Caption',value:'',enabled:false},inverse=false,
        unlock=true,after,review,audit,read,extra=[]}=options
      const rows=[box('Grid',inverse),box('Other'),target,box('Noise'),...extra]
      this.rows=rows.map(row=>({...row,ref:'private-ref-'+(++serial)}))
      this.unlock=unlock
      this.after=after
      this.review=review
      this.audit=audit
      this.read=read
      this.revoked=false
      this.writes=[]
      this.events=[]
      this.prompts=[]
      this.asks=[]
      this.reads=0
      const r=await this.host.submit(goal)
      assert.deepEqual(faults,[])
      assert.equal(r.dispatched,this.writes.length)
      assert.equal(r.verified,this.events.filter(e=>e.phase==='verified').length)
      assert.doesNotMatch(JSON.stringify(this.prompts),/private-|learned|observed|Noise/i)
      assert.doesNotMatch(JSON.stringify(this.events),/private-|Other|Caption|Grid|Noise/)
      if (r.status==='done') {
        assert.deepEqual([r.dispatched,r.receipts,r.verified],[this.writes.length,this.writes.length,this.writes.length])
        assert.equal(this.asks.length,this.writes.length+1)
        assert.equal(this.prompts.length,2*this.asks.length)
        assert.equal(this.reads,3*this.writes.length+2)
      }
      return r.status
    },
    // A separate user task starts in the same state and edits a different
    // checkbox. Never inject a comparison into the host's own workflow.
    async compare(options={}) {
      assert.equal(await this.run('Check Other',options),'done')
      assert.deepEqual(this.writes,['Other'])
    },
    async paired(n=2,options={}) {
      const {target,extra,inverse}=options
      await this.compare({target,extra,inverse})
      await this.teach(n,options)
    },
    async teach(n=2,options={}) {
      for (let i=0;i<n;i++) {
        assert.equal(await this.run(options.inverse?'Uncheck Grid':'Check Grid',options),'done')
        assert.deepEqual(this.writes,['Grid'])
        assert.doesNotMatch(this.asks[0].detail,hint)
      }
    },
    async expect(order,goal=goals,options={}) {
      assert.equal(await this.run(goal,options),'done')
      assert.deepEqual(this.writes,order)
    },
  }
  const session=await openDesktop({pid:52,transport:{
    async request(c) {
      const ack={id:c.id,ok:true}
      if (c.op==='list') return {...ack,windows:[{window:'6',title:'private-title'}]}
      if (c.pid!==52 || c.window!=='6' || c.observeRegions) faults.push('scope changed')
      if (c.op==='read') {
        lease=++revision
        const controls=structuredClone(app.rows)
        app.reads++
        app.read?.(controls,app.reads)
        if (revision%2) controls.reverse()
        return {...ack,controls,revision,panel:false}
      }
      const row=app.rows.find(r=>r.ref===c.ref)
      const event=app.events.at(-1),ask=app.asks.at(-1)
      if (!lease || c.revision!==lease || !row?.enabled) faults.push('invalid lease')
      if (event?.phase!=='dispatch' || event.id!==ask?.id || ask.kind!=='action') faults.push('unapproved')
      lease=0
      app.writes.push(row.label)
      if (c.action==='check' && row.role==='check') row.checked=c.checked
      else if (c.action==='fill' && row.role==='text' && !row.value) row.value=c.value
      else faults.push('wrong operation')
      if (row.label==='Grid' && app.unlock) app.rows[2].enabled=true
      app.after?.(app.rows,row)
      return {...ack,delivered:true}
    },
    close(){},
  }})
  await app.bind(scope)
  t.after(async()=>{
    await app.host.close()
    await session.close()
    assert.deepEqual(faults,[])
  })
  return app
}

test('a comparison and two separate verified edits are necessary for promotion',async t=>{
  for (const n of [0,1,2]) {
    const app=await fixture(t)
    await app.paired(n)
    await app.expect(n===2 ? learned : cold)
    assert.equal(app.rows[2].value,'private-draft')
    assert.equal(hint.test(app.asks[0].detail),n===2)
    assert.ok(app.asks.slice(1,-1).every(q=>!hint.test(q.detail)))
    assert.doesNotMatch(app.asks[0].detail,/private-draft/)
    assert.match(app.asks[2].detail,/private-draft/)
    for (const q of app.asks.slice(0,-1)) {
      assert.deepEqual(app.events.filter(e=>e.id===q.id).map(e=>e.phase),
        ['asked','allowed','released','dispatch','receipt','verified'])
    }
  }
})

test('a clean counterexample retracts the ordering immediately and one new success is insufficient',async t=>{
  const app=await fixture(t)
  await app.paired()
  await app.expect(learned)
  await app.teach(1,{unlock:false})
  await app.teach(1)
  await app.expect(cold)
})

test('learning can help a disabled checkbox but cannot add an action or change a script',async t=>{
  const app=await fixture(t)
  const target={...box('Notes'),enabled:false}
  await app.paired(2,{target})
  assert.equal(await app.run('Goal: Check Notes',{target}),'blocked')
  assert.deepEqual([app.asks,app.writes],[[],[]])
  await app.expect(['Other','Grid','Notes'],'Check Other then check Grid then check Notes',{target})
  await app.expect(['Grid','Other','Notes'],'Goals: Check Other; Check Notes; Check Grid',{target})
  assert.match(app.asks[0].detail,hint)
})

test('an observation must survive the preflight, readback and subsequent confirmations',async t=>{
  for (const mode of ['preflight','temporary-lock','replaced','noise','other-value','brief','rollback','duplicate']) {
    const app=await fixture(t)
    await app.paired(2,{
      read(rows,n) {
        // 1 proposal, 2 preflight, 3 independent readback, 4 observation, 5 final check.
        if (mode==='preflight' && n===2) rows[2].enabled=true
        if (mode==='temporary-lock' && n===1) rows[2].enabled=true
        if (mode==='replaced' && n>=3) rows[2].ref='private-replacement'
        if (mode==='noise' && n>=3) rows[3].checked=true
        if (mode==='other-value' && n>=3) rows[2].value='private-other'
        if (mode==='brief' && n===4 || mode==='rollback' && n===5) rows[2].enabled=false
        if (mode==='duplicate') rows[3].label='Ｃaption'
      },
    })
    await app.expect(cold)
    assert.doesNotMatch(app.asks[0].detail,hint,mode)
  }
})

test('a delayed unlock must be the only change and survive another independent read',async t=>{
  for (const mode of ['stable','late','withdrawn','recycled','noise']) {
    const app=await fixture(t)
    await app.paired(2,{read(rows,n) {
      if (n===3 || (mode==='late' && n===4) || (mode==='withdrawn' && n===5)) rows[2].enabled=false
      if (mode==='recycled' && n>=4) rows[2].ref='private-reuse'
      if (mode==='noise' && n>=4) rows[3].checked=true
    }})
    await app.expect(mode==='stable'?learned:cold)
  }
})

test('an audited but blocked dependency retracts the priority without crediting new associations',async t=>{
  const app=await fixture(t)
  await app.paired()
  assert.equal(await app.run(goals,{unlock:false}),'blocked')
  assert.deepEqual(app.writes,['Grid','Other'])
  await app.expect(cold)
})

test('withdrawal of an earlier edit during a later readback invalidates the whole demonstration',async t=>{
  const app=await fixture(t)
  await app.paired(1)
  const status=await app.run('Check Grid then check Other',{read(rows,n){
    if (n===6) rows[0].checked=false
  }})
  assert.notEqual(status,'done')
  assert.deepEqual(app.writes,['Grid','Other'])
  await app.expect(cold)
})

test('stopping from the blocked callback suppresses a late dependency suggestion',async t=>{
  const hints=[]
  const app=await fixture(t,{
    onIssue:issue=>{if (issue==='unavailable') void app.host.stop()},
    onPrerequisite:h=>hints.push(h),
  })
  await app.paired()
  assert.equal(await app.run('Goal: Type "private-draft" into Caption'),'cancelled')
  assert.deepEqual([hints,app.writes,app.asks],[[],[],[]])
})

test('a disabled goal may explain a unique prerequisite locally, never sending or proposing it',async t=>{
  const messages=[]
  const app=await fixture(t,{onPrerequisite:h=>{messages.push(h);throw Error('ignored renderer')}})
  const fill='Goal: Type "private-draft" into Caption'
  await app.paired(1)
  assert.equal(await app.run(fill),'blocked')
  assert.deepEqual(messages,[])
  await app.teach(1)
  assert.equal(await app.run(fill),'blocked')
  assert.equal(messages.length,1)
  assert.equal(messages[0].support,2)
  assert.match(messages[0].detail,/Caption.*checking.*Grid/)
  assert.ok(Object.isFrozen(messages[0]))
  assert.doesNotMatch(JSON.stringify(messages),/private-|Noise|Other/)
  assert.deepEqual([app.prompts,app.asks,app.writes],[[],[],[]])
  assert.equal(await app.run('Goals: Uncheck Grid; Type "private-draft" into Caption'),'blocked')
  assert.equal(messages.length,1)
  assert.equal(await app.run(fill,{read:rows=>{rows[3].label='Ｇrid'}}),'blocked')
  assert.equal(messages.length,1)
})

test('two observed sources for the same control cannot choose one another by frequency',async t=>{
  const tips=[]
  const app=await fixture(t,{onPrerequisite:h=>tips.push(h)})
  const extra=[box('Reserve')]
  await app.paired(3,{extra})
  for (let i=0;i<2;i++){
    assert.equal(await app.run('Check Other',{extra,after:rows=>{rows[2].enabled=true}}),'done')
  }
  assert.equal(await app.run('Goal: Type "private-draft" into Caption',{extra}),'blocked')
  assert.deepEqual(tips,[])
  const goal='Goals: Check Reserve; Type "private-draft" into Caption; Check Grid; Check Other'
  await app.expect(['Reserve','Grid','Caption','Other'],goal,{extra})
  assert.ok(app.asks.every(q=>!hint.test(q.detail)))
})

test('only one to three clean unlocks per step count and ties preserve the original priority',async t=>{
  const locked=label=>({...box(label),enabled:false})
  for (const n of [1,2,3,4]) {
    const app=await fixture(t)
    const extra=Array.from({length:n-1},(_,i)=>locked('Option '+i))
    await app.paired(2,{extra,after:rows=>{for(const option of rows.slice(4)) option.enabled=true}})
    await app.expect(n<4?learned:cold,goals,{extra})
  }
  const app=await fixture(t)
  const extra=[locked('Rulers'),box('Reserve'),box('Spare')]
  const later={target:{role:'text',label:'Caption',enabled:true,value:''},
    inverse:true,extra:[locked('Rulers'),box('Reserve',true),box('Spare')]}
  // Learn the tie at the original state and the remaining dependency
  // separately at the state after the first two edits.
  await app.teach(2,{extra})
  const enableRulers=(rows,row)=>{if (row.label==='Other') rows[4].enabled=true}
  for (const setup of [{extra},later]) {
    assert.equal(await app.run('Check Spare',setup),'done')
    for (let i=0;i<2;i++) {
      assert.equal(await app.run('Check Other',{...setup,after:enableRulers}),'done')
    }
  }
  await app.expect(['Reserve','Grid','Other','Caption','Rulers'],
    'Goals: Check Reserve; Type "private-draft" into Caption; Check Grid; Check Other; Check Rulers',
    {extra,after:enableRulers})
  assert.deepEqual(app.asks.map(q=>hint.test(q.detail)),[false,false,true,false,false,false])
})

test('only the 64 most recent pairs in one grant are retained',async t=>{
  const tips=[]
  const app=await fixture(t,{onPrerequisite:h=>tips.push(h)})
  const target=label=>({...box(label),enabled:false})
  for (let i=0;i<65;i++) await app.paired(2,{target:target('Field '+i)})
  for (const i of [0,1,64]) {
    const label='Field '+i
    assert.equal(await app.run('Goal: Check '+label,{target:target(label)}),'blocked')
    assert.deepEqual([app.writes,app.prompts,app.asks],[[],[],[]])
  }
  assert.equal(tips.length,2)
  assert.match(tips[0].detail,/Field 1"/)
  assert.match(tips[1].detail,/Field 64"/)
})

test('denial, a withdrawn grant or a failed finish audit cannot supply a second vote',async t=>{
  for (const mode of ['action','done','revoked','audit']) {
    const scope={routeMemory:createRouteMemory(),invalidated:new AbortController().signal}
    const app=await fixture(t,scope)
    await app.paired(1)
    const status=await app.run('Check Grid',{
      review(q) {
        if (mode==='revoked' && q.kind==='done') app.revoked=true
        return q.kind!==mode
      },
      audit:e=>!(mode==='audit' && e.phase==='finished'),
    })
    assert.equal(status,mode==='revoked'?'stale':mode==='audit'?'audit-error':'denied')
    assert.deepEqual(app.writes,mode==='action'?[]:['Grid'])
    await app.bind(scope)
    await app.expect(cold)
  }
})

test('learned ordering is private unless the memory, grant and session all match',async t=>{
  const scope={routeMemory:createRouteMemory(),invalidated:new AbortController().signal}
  const app=await fixture(t,scope)
  await app.paired()
  await app.bind(scope)
  await app.expect(learned)
  const other=await fixture(t,scope)
  await other.expect(cold)
  await app.bind({...scope,invalidated:new AbortController().signal})
  await app.expect(cold)
  const isolated=await fixture(t)
  await isolated.paired()
  await isolated.bind()
  await isolated.expect(cold)
})

test('clear discards existing and in-flight learning and withdraws an outstanding learned approval',async t=>{
  for (const mode of ['after','finishing','approval']) {
    const routeMemory=createRouteMemory()
    const app=await fixture(t,{routeMemory,invalidated:new AbortController().signal})
    if (mode==='finishing') {
      await app.paired(1)
      await app.teach(1,{audit:e=>{if (e.phase==='finished') routeMemory.clear()}})
      await app.paired(1)
    } else {
      await app.paired()
      if (mode==='after') routeMemory.clear()
      else {
        const status=await app.run(goals,{review:()=>{routeMemory.clear()}})
        assert.notEqual(status,'done')
        assert.deepEqual(app.writes,[])
        assert.match(app.asks[0].detail,hint)
      }
    }
    await app.expect(cold)
  }
})

test('action direction, destination role and the current enabled state all matter',async t=>{
  const app=await fixture(t)
  await app.paired()
  const inverse=goals.replace('Check Grid','Uncheck Grid')
  await app.expect(cold,inverse,{inverse:true})
  await app.expect(cold,'Goals: Check Other; Check Caption; Check Grid',
    {target:{...box('Caption'),enabled:false}})
  await app.expect(['Other','Caption','Grid'],goals,
    {target:{role:'text',label:'Caption',value:'',enabled:true}})
  await app.paired(2,{inverse:true})
  await app.expect(learned,inverse,{inverse:true})
})

test('learned priority cannot overcome denial, stale bindings or the actual disabled state',async t=>{
  for (const mode of ['reject','stale','disabled']) {
    const app=await fixture(t)
    await app.paired()
    const status=await app.run(goals,{
      unlock:mode!=='disabled',
      review(q) {
        if (q.label!=='Check Grid') return
        if (mode==='reject') return false
        if (mode==='stale') app.rows[0].ref='private-replacement'
      },
    })
    assert.match(app.asks[0].detail,hint)
    assert.notEqual(status,'done')
    assert.equal(app.rows[2].value,'')
    assert.ok(!app.asks.some(q=>q.label==='Fill Caption'))
    if (mode!=='disabled') assert.deepEqual(app.writes,[])
  }
})

test('an independently enabled target during approval retires the promoted choice',async t=>{
  const app=await fixture(t)
  await app.paired()
  const status=await app.run(goals,{review(q){
    if (q.label==='Check Grid') app.rows[2].enabled=true
  }})
  assert.equal(status,'stale')
  assert.deepEqual(app.writes,[])
  assert.deepEqual(app.asks.map(q=>q.label),['Check Grid'])
  assert.match(app.asks[0].detail,hint)
  assert.deepEqual(app.events.filter(e=>e.id===app.asks[0].id).map(e=>e.phase),['asked','allowed'])
  // This preflight saw an independent enablement on the same control,
  // so the obsolete proposal must not promote it again on the next task.
  await app.expect(cold)
})

test('learnPrerequisites false disables both training and promotion within a shared scope',async t=>{
  const scope={routeMemory:createRouteMemory(),invalidated:new AbortController().signal}
  const off={...scope,learnPrerequisites:false}
  const app=await fixture(t,off)
  await app.paired()
  await app.bind(scope)
  await app.expect(cold)
  await app.paired()
  await app.expect(learned)
  await app.bind(off)
  await app.expect(cold)
  assert.ok(app.asks.slice(0,-1).every(q=>!hint.test(q.detail)))
})


test('repeat successes, an unchanged idle view or a miss by the same edit never supply a control',async t=>{
  for (const mode of ['none','idle','same','modified','noisy','late','one-read','already-typed']) {
    const tips=[]
    const app=await fixture(t,{onPrerequisite:h=>tips.push(h)})
    const extra=mode==='already-typed'?[{role:'text',label:'Peer',enabled:true,value:''}]:[]
    if (mode==='idle') assert.equal(await app.run('Uncheck Other'),'done')
    if (mode==='same') await app.teach(1,{unlock:false})
    if (mode==='modified') await app.compare({inverse:true})
    if (mode==='noisy') await app.compare({after:rows=>{rows[3].checked=true}})
    if (mode==='late') await app.compare({read:(rows,n)=>{if(n===5) rows[2].enabled=true}})
    if (mode==='one-read') await app.compare({read:(rows,n)=>{if(n===4) rows[2].enabled=true}})
    if (mode==='already-typed') await app.compare({extra:[{...extra[0],value:'private-filled'}]})
    await app.teach(3,{extra})
    assert.equal(await app.run('Goal: Type "private-draft" into Caption',{extra}),'blocked')
    assert.deepEqual([tips,app.asks,app.writes,app.prompts],[[],[],[],[]],mode)
    await app.expect(cold,goals,{extra})
    assert.doesNotMatch(app.asks[0].detail,hint)
  }
})

test('a matched comparison can arrive first, last or between successful edits',async t=>{
  for (const slot of [0,1,2]) {
    const app=await fixture(t)
    await app.teach(slot)
    await app.compare()
    await app.teach(2-slot)
    await app.expect(learned)
    assert.match(app.asks[0].detail,/same starting state/i)
  }
})

test('a later user task can naturally supply the missing comparison without exploratory edits',async t=>{
  const app=await fixture(t)
  await app.teach()
  await app.expect(cold)
  assert.equal(app.reads,11)
  await app.expect(learned)
  assert.equal(app.reads,11)
})

test('passive enablement before the first dispatch or at zero-write confirmation vetoes the same state',async t=>{
  for (const phase of ['before','after','preflight']) {
    const app=await fixture(t)
    const idle=async()=>{
      assert.equal(await app.run('Uncheck Other',{read(rows,n){if (n===2) rows[2].enabled=true}}),'done')
      assert.deepEqual([app.reads,app.writes,app.asks.length],[2,[],1])
    }
    if (phase==='before') await idle()
    await app.paired()
    if (phase==='after') await idle()
    if (phase==='preflight') await app.compare({read(rows,n){if (n>=2) rows[2].enabled=true}})
    await app.teach(2)
    await app.expect(cold)
  }
})

test('background evidence must match the same pre-state and survive identity checks',async t=>{
  for (const mode of ['changed','replaced','value','duplicate','other']) {
    const app=await fixture(t)
    await app.paired()
    const status=await app.run('Uncheck Other',{read(rows,n){
      if (mode==='other') rows[3].checked=true
      if (n!==2) return
      rows[2].enabled=true
      if (mode==='replaced') rows[2].ref='private-replacement'
      if (mode==='changed') rows[3].checked=true
      if (mode==='value') rows[2].value='private-external'
      if (mode==='duplicate') rows[3].label='Ｃaption'
    }})
    assert.equal(status,'done')
    await app.expect(learned)
  }
})

test('another edit followed by the same enablement vetoes the hint even if that edit is not requested',async t=>{
  for (const tick of [3,4]) {
    const tips=[]
    const app=await fixture(t,{onPrerequisite:h=>tips.push(h)})
    const extra=[box('Spare')]
    await app.paired(2,{extra})
    // The timer depends only on the read number.
    assert.equal(await app.run('Check Spare',{extra,read(rows,n){
      if (n>=tick) rows[2].enabled=true
    }}),'done')
    assert.equal(await app.run('Goal: Type "private-draft" into Caption',{extra}),'blocked')
    assert.deepEqual(tips,[])
    await app.expect(cold,goals,{extra})
  }
})

test('a background change vetoes the affected target without erasing another target',async t=>{
  const tips=[]
  const app=await fixture(t,{onPrerequisite:h=>tips.push(h)})
  const extra=[{...box('Notes'),enabled:false}]
  await app.paired(2,{extra,after:rows=>{rows[4].enabled=true}})
  assert.equal(await app.run('Uncheck Other',{extra,read(rows,n){
    if (n===2) rows[2].enabled=true
  }}),'done')
  assert.equal(await app.run('Goal: Type "private-draft" into Caption',{extra}),'blocked')
  assert.deepEqual(tips,[])
  assert.equal(await app.run('Goal: Check Notes',{extra}),'blocked')
  assert.equal(tips.length,1)
  assert.match(tips[0].detail,/Notes.*Grid/)
})

test('a mismatched scene cannot borrow evidence even with the same source and target names',async t=>{
  for (const mode of ['checked','rename','add','role','enabled','unsafe','value']) {
    const app=await fixture(t)
    const extra=mode==='value'?[{role:'text',label:'Peer',value:'',enabled:true}]:[]
    await app.paired(2,{extra})
    await app.expect(cold,goals,{extra:mode==='add'?[box('Spare')]:extra,read(rows){
      if (mode==='checked') rows[3].checked=true
      if (mode==='rename') rows[3].label='Another'
      if (mode==='role') rows[3].role='button'
      if (mode==='enabled') rows[3].enabled=false
      if (mode==='unsafe') rows[3].label='Password'
      if (mode==='value') rows[4].value='private-occupied'
    }})
  }
})

test('a changed peer during approval invalidates the learned order before any write',async t=>{
  const app=await fixture(t)
  await app.paired()
  assert.equal(await app.run(goals,{review(q){
    if (q.kind==='action') app.rows[3].checked=true
  }}),'stale')
  assert.deepEqual(app.writes,[])
  assert.equal(app.asks.length,1)
  assert.match(app.asks[0].detail,hint)
})

test('rejected, revoked and unaudited comparison trials do not teach',async t=>{
  for (const mode of ['action','done','revoked','audit','stop']) {
    const scope={routeMemory:createRouteMemory(),invalidated:new AbortController().signal}
    const app=await fixture(t,scope)
    await app.teach()
    const status=await app.run('Check Other',{
      review(q){
        if (mode==='revoked' && q.kind==='done') app.revoked=true
        return q.kind!==mode
      },
      audit(e){
        if (e.phase==='finished' && mode==='stop') void app.host.stop()
        return !(mode==='audit' && e.phase==='finished')
      },
    })
    assert.equal(status,mode==='revoked'?'stale':mode==='audit'?'audit-error':mode==='stop'?'done':'denied')
    await app.bind(scope)
    await app.expect(cold)
  }
})

test('a synchronous stop at the finish audit cannot add a vote or a passive veto',async t=>{
  for (const veto of [false,true]) {
    const app=await fixture(t)
    await app.paired(veto?2:1)
    const status=await app.run(veto?'Uncheck Other':'Check Grid',{
      read(rows,n){if (veto && n===2) rows[2].enabled=true},
      audit(e){if (e.phase==='finished') void app.host.stop()},
    })
    assert.equal(status,'done')
    await app.expect(veto?learned:cold)
  }
})

test('an incomplete blocked trial can revoke but cannot create a comparison',async t=>{
  const app=await fixture(t)
  await app.teach()
  assert.equal(await app.run('Goals: Check Other; Type "private-draft" into Caption'),'blocked')
  assert.deepEqual(app.writes,['Other'])
  await app.expect(cold)
  const other=await fixture(t)
  await other.paired()
  assert.equal(await other.run('Goals: Check Grid; Type "private-draft" into Caption',{unlock:false}),'blocked')
  assert.deepEqual(other.writes,['Grid'])
  await other.expect(cold)
})


test('a verified rival can veto existing support even when a different goal stays disabled',async t=>{
  const tips=[]
  const app=await fixture(t,{onPrerequisite:h=>tips.push(h)})
  const extra=[{...box('Notes'),enabled:false}]
  await app.paired(2,{extra})
  assert.equal(await app.run('Goals: Check Other; Check Notes',{extra,read(rows,n){
    if (n>=3) rows[2].enabled=true
  }}),'blocked')
  assert.deepEqual(app.writes,['Other'])
  assert.equal(await app.run('Goal: Type "private-draft" into Caption',{extra}),'blocked')
  assert.deepEqual(tips,[])
  await app.expect(cold,goals,{extra})
})

test('a noisy final recheck cannot count as a clean failure or as a new sample',async t=>{
  for (const mode of ['identity','checked']) {
    const app=await fixture(t)
    await app.paired()
    assert.equal(await app.run('Goals: Check Grid; Type "private-draft" into Caption',{
      unlock:false,read(rows,n) {
        if (n!==5) return
        if (mode==='identity') rows[3].ref='private-replaced'
        else rows[3].checked=true
      },
    }),'blocked')
    assert.equal(app.reads,5)
    await app.expect(learned)
  }
})

test('an exhausted action budget skips the final wait, read and proposals',async t=>{
  const app=await fixture(t,{limit:1})
  const result=await app.run('Goals: Check Grid; Type "private-draft" into Caption',{
    unlock:false,read(rows,n){ if (n>=5) rows[2].enabled=true },
  })
  assert.equal(result,'blocked')
  assert.deepEqual([app.writes,app.asks.length,app.prompts.length,app.reads],[['Grid'],1,2,4])
})

test('clearing memory or revoking the grant while waiting retires the view without another read',async t=>{
  for (const mode of ['clear','revoke']) {
    const routeMemory=createRouteMemory()
    const app=await fixture(t,{routeMemory})
    const result=await app.run('Goals: Check Grid; Type "private-draft" into Caption',{
      unlock:false,read(rows,n) {
        if (n===4) setTimeout(()=>{
          if (mode==='clear') routeMemory.clear()
          else app.revoked=true
        },0)
      },
    })
    assert.equal(result,'stale')
    assert.deepEqual([app.writes,app.asks.length,app.prompts.length,app.reads],[['Grid'],1,2,4])
  }
})

// Time is local to the memory owner. No test changes a global clock or
// sleeps to cross a threshold.
async function timed(t,options={halfLifeMs:1000}) {
  const clock={at:0}
  const hints=[]
  const routeMemory=createRouteMemory({...options,now:()=>{
    if(clock.at===null) throw Error('unavailable')
    return clock.at
  }})
  const scope={routeMemory,invalidated:new AbortController().signal,onPrerequisite:hint=>hints.push(hint)}
  const app=await fixture(t,scope)
  async function lookup(at,options) {
    clock.at=at
    hints.length=0
    assert.equal(await app.run('Goal: Type "private-draft" into Caption',options),'blocked')
    assert.deepEqual([app.prompts,app.asks,app.writes],[[],[],[]])
    assert.ok(hints.length<=1)
    return hints[0]
  }
  return {app,clock,lookup,routeMemory,reconnect:()=>app.bind(scope)}
}

test('prerequisite strength ages on reads, honors the two-hit threshold and caps dense support',async t=>{
  const {app,clock,lookup}=await timed(t)
  await app.paired()
  for (const at of [0,125,250,415]) {
    const result=await lookup(at)
    assert.deepEqual(Object.keys(result).sort(),['confidence','detail','support'])
    assert.equal(result.support,2)
    assert.ok(Math.abs(result.confidence-2**(-at/1000))<1e-12)
    assert.match(result.detail,/Evidence strength \d+%/)
  }
  assert.equal(await lookup(416),undefined)
  clock.at=5000
  await app.paired(10)
  assert.equal((await lookup(5800)).support,8)
  assert.equal(await lookup(6000),undefined)
  await app.compare()
  assert.equal((await lookup(6000)).confidence,1)
  clock.at=9000
  await app.compare()
  await app.teach(1)
  assert.equal(await lookup(9000),undefined)
  await app.teach(1)
  assert.equal((await lookup(9000)).support,2)
})

test('a successful edit cannot keep a different comparison alive or reset the other hits',async t=>{
  const {app,clock,lookup}=await timed(t)
  await app.compare()
  clock.at=900
  await app.teach()
  const hint=await lookup(999)
  assert.ok(Math.abs(hint.confidence-2**(-0.999))<1e-12)
  assert.equal(await lookup(1000),undefined)
  await app.compare()
  assert.ok(Math.abs((await lookup(1000)).confidence-2**(-0.1))<1e-12)
  clock.at=1100
  await app.expect(learned)
  assert.match(app.asks[0].detail,/Evidence strength 87%/)
  assert.doesNotMatch(JSON.stringify([app.prompts,app.events]),/strength|confidence|cutoff|halfLife/i)
})

test('evidence ages from the readback even if final approval takes several half-lives',async t=>{
  for (const last of ['hit','comparison']) {
    const {clock,app,lookup}=await timed(t)
    const wait={review(q){if(q.kind==='done') clock.at=5000}}
    if (last==='hit') {
      await app.teach(1,wait)
      await app.compare()
      await app.teach(1)
    } else {
      await app.compare(wait)
      await app.teach()
    }
    assert.equal(await lookup(5000),undefined)
  }
})

test('rival and passive enablement need a new matched comparison outside quarantine',async t=>{
  for (const rival of [true,false]) {
    const {app,clock,lookup}=await timed(t)
    await app.paired()
    clock.at=100
    if (rival) await app.compare({after:rows=>{rows[2].enabled=true}})
    else assert.equal(await app.run('Uncheck Other',{read(rows,n){if (n===2) rows[2].enabled=true}}),'done')
    clock.at=1099
    await app.paired()
    assert.equal(await lookup(1100),undefined)
    await app.teach()
    assert.equal(await lookup(1100),undefined)
    await app.teach(1,{unlock:false})
    await app.teach()
    // Neither an earlier comparison nor a miss by Grid qualifies.
    assert.equal(await lookup(1101),undefined)
    await app.compare()
    assert.equal((await lookup(1101)).support,2)
  }
})

test('a fresh comparison can precede both new hits after a prerequisite changes',async t=>{
  const {app,clock,lookup}=await timed(t)
  await app.paired()
  clock.at=10
  const rival={after:rows=>{rows[2].enabled=true}}
  await app.compare(rival)
  clock.at=1010
  await app.teach(1,{unlock:false})
  await app.compare(rival)
  assert.equal(await lookup(1010),undefined)
  await app.compare(rival)
  assert.match((await lookup(1010)).detail,/checking "Other"/)
})

test('clock faults or rollback invalidate the generation without failing an explicit action',async t=>{
  for (const fault of [-1,NaN,Infinity,null,10,Number.MAX_VALUE]) {
    const {app,clock,lookup}=await timed(t)
    clock.at=100
    await app.paired()
    assert.equal((await lookup(100)).support,2)
    assert.equal(await lookup(fault),undefined)
    assert.equal(await lookup(120),undefined)
    await app.paired()
    await app.expect(learned)
    clock.at=fault
    await app.teach(1)
    assert.equal(await lookup(150),undefined)
  }
})

test('clock configuration is captured per handle and an opted-out host never consults it',async t=>{
  for(const input of [null,[],{now:42},...[-1,0,1.5,Infinity,NaN,Number.MAX_SAFE_INTEGER].map(halfLifeMs=>({halfLifeMs}))]) {
    assert.throws(()=>createRouteMemory(input),error=>error.code==='invalid')
  }
  let at=0,calls=0
  const config={halfLifeMs:1000,now:()=>{calls++;return at}}
  const routeMemory=createRouteMemory(config)
  config.now=()=>0
  config.halfLifeMs=60000
  const app=await fixture(t,{routeMemory,learnPrerequisites:false})
  await app.paired()
  await app.expect(cold)
  assert.equal(calls,0)
  await app.bind({routeMemory})
  await app.paired()
  routeMemory.clear()
  await app.expect(cold)
  await app.paired()
  at=500
  await app.expect(cold)
  assert.ok(calls>0)
})

test('an expired promotion cannot survive approval, preflight, release or dispatch audit',async t=>{
  for (const phase of ['approval','preflight','released','dispatch']) {
    const {app,clock}=await timed(t)
    await app.paired()
    const status=await app.run(goals,{
      review(){if(phase==='approval') clock.at=500},
      read(_,n){if(phase==='preflight' && n===2) clock.at=500},
      audit(e){if(e.phase===phase) clock.at=500},
    })
    assert.equal(status,'stale',phase)
    assert.deepEqual([app.writes,app.asks.length,app.events.at(-1).dispatched],[[],1,0])
    assert.equal(app.asks[0].label,'Check Grid')
    assert.ok(!app.events.some(e=>['receipt','verified','replanned'].includes(e.phase)))
    await app.expect(cold)
  }
})

test('expiry in the device queue records a withdrawn proposal and zero dispatched writes',async t=>{
  const {app,clock}=await timed(t)
  await app.paired()
  const status=await app.run(goals,{audit(e){
    if (e.phase==='dispatch') queueMicrotask(()=>{clock.at=500})
  }})
  assert.equal(status,'stale')
  assert.deepEqual(app.events.map(e=>e.phase),['started','observed','asked','allowed','released','dispatch','finished'])
  const end=app.events.at(-1)
  assert.deepEqual([app.writes,end.dispatched,end.receipts,end.verified],[[],0,0,0])
  await app.expect(cold)
})

test('expiry after the device accepted a write still requires its own receipt and readback',async t=>{
  const {app,clock}=await timed(t)
  await app.paired()
  await app.expect(learned,goals,{after(){clock.at=5000}})
  assert.deepEqual(app.events.filter(e=>e.id===app.asks[0].id).map(e=>e.phase),
    ['asked','allowed','released','dispatch','receipt','verified'])
})

test('a passive change in the exact preflight that expired a promotion still vetoes renewal',async t=>{
  const {app,clock,lookup}=await timed(t)
  await app.paired(4)
  clock.at=999
  assert.equal(await app.run(goals,{read(rows,n){
    if (n===2) {clock.at=1000;rows[2].enabled=true}
  }}),'stale')
  assert.deepEqual(app.writes,[])
  await app.compare()
  assert.equal(await lookup(1000),undefined)
  clock.at=2000
  await app.paired()
  assert.equal((await lookup(2000)).support,2)
})

test('queue checks fail closed if the clock revokes authorization or the grant check throws',async t=>{
  for (const mode of ['throw','revoke','clear','rollback']) {
    let armed=false, allowed=true
    const routeMemory=createRouteMemory({now:()=>{
      if (armed && mode==='revoke') allowed=false
      if (armed && mode==='clear') routeMemory.clear()
      return armed && mode==='rollback'?0:100
    }})
    const app=await fixture(t,{routeMemory,authorize:()=>{
      if (armed && mode==='throw') throw Error('unavailable')
      return allowed
    }})
    await app.paired()
    const status=await app.run(goals,{audit(e){
      if(e.phase==='dispatch') queueMicrotask(()=>{armed=true})
    }})
    assert.deepEqual([status,app.asks.length,app.events.at(-1).dispatched,app.writes],['stale',1,0,[]],mode)
  }
})

test('an equally strong reason for another target cannot replace the approved one',async t=>{
  const {app,lookup}=await timed(t)
  const extra=[{...box('Option'),enabled:false}]
  await app.paired(2,{extra})
  const target={role:'text',label:'Caption',enabled:true,value:''}
  const after=rows=>{rows[4].enabled=true}
  await app.paired(2,{target,extra,after})
  // Both states have exactly one dependency on Grid. The dependent
  // changed while the user was considering the original suggestion.
  const status=await app.run(goals+'; Check Option',{extra,after,review(q){
    if (q.label==='Check Grid') app.rows[2].enabled=true
  }})
  assert.deepEqual([status,app.asks.length,app.writes],['stale',1,[]])
  assert.equal(await lookup(0,{extra}),undefined)
})

const adaptive={halfLifeMs:1000,adaptive:true}

async function repeatPairs(app,n,options={}) {
  for (let i=0;i<n;i++) await app.paired(1,options)
}

test('host defaults adapt, while explicit fixed intervals retain their original boundaries',async t=>{
  for (const options of [{}, {adaptive:false}, {halfLifeMs:1000}, adaptive]) {
    const {app,lookup}=await timed(t,options)
    const h=options.halfLifeMs ?? 1800000
    await repeatPairs(app,8)
    const expected=options.adaptive ?? options.halfLifeMs===undefined
    const result=await lookup(h*1.5)
    assert.equal(!!result,expected)
    if (expected) assert.ok(Math.abs(result.confidence-Math.SQRT1_2)<1e-12)
    assert.equal(await lookup(3*h),undefined)
  }
  for (const options of [{adaptive:null},{adaptive:1},{adaptive:'true'},
    {adaptive:true,halfLifeMs:Math.floor(Number.MAX_SAFE_INTEGER/4)}]) {
    assert.throws(()=>createRouteMemory(options),error=>error.code==='invalid')
  }
})

test('longer horizons belong only to new hits and never extend an isolated comparison',async t=>{
  const {app,clock,lookup}=await timed(t,adaptive)
  await app.paired(8)
  assert.equal(await lookup(1000),undefined)
  clock.at=4000
  await app.compare()
  // Three 1H hits expired. Four 2H and one 3H hit weigh under 1.5.
  assert.equal(await lookup(4000),undefined)
  await app.teach(1)
  assert.equal((await lookup(4000)).support,6)
  clock.at=16000
  await app.paired()
  assert.equal((await lookup(16000)).support,2)
  assert.equal(await lookup(16416),undefined)
})

test('stable and repeatedly contradicted histories diverge under identical recent observations',async t=>{
  const a=await timed(t,adaptive),b=await timed(t,adaptive)
  for (let i=0;i<3;i++) {
    for (const owner of [a,b]) {
      await owner.app.paired()
      await owner.app.teach(1,{unlock:owner===a})
    }
  }
  for (const owner of [a,b]) await owner.app.paired()
  assert.ok(await a.lookup(100))
  assert.ok(await b.lookup(100))
  assert.ok(await a.lookup(110))
  assert.equal(await b.lookup(110),undefined)
  b.routeMemory.clear()
  await b.app.paired()
  assert.ok(await b.lookup(410))
  assert.ok(await a.lookup(1500))
})

test('cooldown excludes older long-lived comparisons and hits from inside the quiet interval',async t=>{
  const {app,clock,lookup}=await timed(t,adaptive)
  await repeatPairs(app,8)
  assert.equal(await app.run('Uncheck Other',{read(rows,n){if(n===2) rows[2].enabled=true}}),'done')
  clock.at=499
  await app.paired()
  clock.at=500
  await app.teach()
  assert.equal(await lookup(500),undefined)
  await app.compare()
  const restored=await lookup(500)
  assert.equal(restored.support,2)
  assert.equal(await lookup(710),undefined)
})

test('a proven source replacement can start at base without inheriting the former long lifetime',async t=>{
  for(const mature of [false,true]){
    const {app,clock,lookup}=await timed(t,adaptive)
    await repeatPairs(app,mature?8:2)
    clock.at=100
    await app.teach(1,{unlock:false})
    await app.compare({after:rows=>{rows[2].enabled=true}})
    assert.equal(await lookup(100),undefined)
    await app.compare({after:rows=>{rows[2].enabled=true}})
    assert.match((await lookup(100)).detail,/checking "Other"/)
    assert.equal(!!await lookup(400),mature)
    assert.equal(await lookup(520),undefined)
  }
})

test('a late approval must still meet the extended horizon at the actual send',async t=>{
  const {app,clock}=await timed(t,adaptive)
  await repeatPairs(app,8)
  clock.at=1500
  const status=await app.run(goals,{audit(e){
    if(e.phase==='dispatch') queueMicrotask(()=>{clock.at=3000})
  }})
  assert.equal(app.asks[0].label,'Check Grid')
  assert.deepEqual([status,app.writes,app.events.at(-1).dispatched],['stale',[],0])
  assert.doesNotMatch(JSON.stringify([app.prompts,app.events]),/halfLife|stability|confidence|adaptive/i)
})

test('rejected and unaudited attempts cannot build an adaptive streak',async t=>{
  for (const phase of ['action','finished']) {
    const {app,lookup,reconnect}=await timed(t,adaptive)
    await repeatPairs(app,3)
    if (phase==='action') {
      assert.equal(await app.run('Check Grid',{review:()=>false}),'denied')
      assert.deepEqual(app.writes,[])
    } else {
      assert.equal(await app.run('Check Grid',{audit:e=>e.phase!=='finished'}),'audit-error')
      assert.deepEqual(app.writes,['Grid'])
      await reconnect()
    }
    await app.compare()
    assert.equal((await lookup(0)).support,3)
    // Only the comparison has earned 2H. Three base hits weigh 1.5 at H.
    assert.equal((await lookup(1000)).support,3)
    assert.equal(await lookup(1001),undefined)
  }
})

test('another passive conflict can never shorten an outstanding cooldown',async t=>{
  const {app,clock,lookup}=await timed(t,adaptive)
  await repeatPairs(app,8)
  for(const time of [0,10]){
    clock.at=time
    assert.equal(await app.run('Uncheck Other',{read(rows,n){if(n===2)rows[2].enabled=true}}),'done')
    assert.equal(app.writes.length,0)
  }
  clock.at=270
  await app.paired()
  assert.equal(await lookup(270),undefined)
  assert.equal(await lookup(500),undefined)
  await app.paired()
  assert.equal((await lookup(500)).support,2)
})

test('a newer short comparison cannot hide the stronger, still valid matched observation',async t=>{
  const {app,clock,lookup}=await timed(t,adaptive)
  const extra=[box('Reserve')]
  await repeatPairs(app,8,{extra})
  clock.at=50
  assert.equal(await app.run('Check Reserve',{extra}),'done')
  for(const at of [200,1049,1050,1500]) {
    const hint=await lookup(at,{extra})
    assert.ok(Math.abs(hint.confidence-2**(-at/3000))<1e-12)
  }
  assert.equal(await lookup(3000,{extra}),undefined)
})

test('a verified rival in a blocked task retires its old comparison history',async t=>{
  const {app,clock,lookup}=await timed(t,adaptive)
  const extra=[{...box('Notes'),enabled:false}]
  await repeatPairs(app,8,{extra})
  assert.equal(await app.run('Goals: Check Other; Check Notes',{extra,read(rows,n){
    if(n>=3) rows[2].enabled=true
  }}),'blocked')
  assert.deepEqual(app.writes,['Other'])
  clock.at=501
  await app.teach(8,{extra})
  assert.equal(await lookup(501,{extra}),undefined)
  await app.compare({extra})
  assert.ok(await lookup(501,{extra}))
  assert.equal(await lookup(2100,{extra}),undefined)
})

test('only post-cooldown comparisons may lengthen the recovered dependency lifetime',async t=>{
  const {app,clock,lookup}=await timed(t,adaptive)
  await app.paired()
  assert.equal(await app.run('Uncheck Other',{read(rows,n){if(n===2) rows[2].enabled=true}}),'done')
  for(let i=1;i<=8;i++){
    clock.at=i*50
    await app.compare()
  }
  clock.at=501
  await app.teach(8)
  await app.compare()
  assert.ok(await lookup(501))
  assert.equal(await lookup(2100),undefined)
  await app.teach(2)
  assert.equal(await lookup(2100),undefined)
  for(let i=0;i<4;i++) await app.compare()
  assert.ok(await lookup(3200))
})
