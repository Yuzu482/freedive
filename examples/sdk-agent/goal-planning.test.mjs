// Use only the installed SDK and an in-memory application. Each reset rebuilds
// every control with a fresh identity while preserving the same window grant.
import assert from 'node:assert/strict'
import {test} from 'node:test'
import {createDesktopHost,createRouteMemory,openDesktop} from '@freedive/core/desktop'

const goal='Goal: Check Notes'
const demo='Click Palette then check Notes'
const box=(label='Notes',checked=false)=>({role:'check',enabled:true,label,checked})
const field=()=>({role:'text',enabled:true,label:'Caption',value:''})
const gate=(label,proof=label+' active')=>[
  {role:'button',label,enabled:true},
  {...box(proof),enabled:false},
]
const outcome=r=>[r.status,r.dispatched,r.receipts,r.verified]

async function fixture(t) {
  let revision=0, lease=0, serial=0, host
  const errors=[],ids=new Set()
  const app={
    reset(...rows) {
      this.rows=[]
      this.add(...rows)
      this.reject=undefined
      this.onAsk=undefined
      this.onSnapshot=undefined
      this.onPress=()=>this.add(box())
      this.clearTrace()
    },
    add(...rows) {
      this.rows.push(...rows.map(row=>({...row,ref:'private-ref-'+(++serial)})))
    },
    clearTrace() {
      this.writes=[]
      this.prompts={executor:[],reviewer:[]}
      this.asks=[]
      this.events=[]
    },
    async run(instruction=goal) {
      this.clearTrace()
      const result=await host.submit(instruction)
      assert.deepEqual(errors,[])
      assert.equal(result.dispatched,this.writes.length)
      assert.equal(result.verified,this.events.filter(e=>e.phase==='verified').length)
      assert.doesNotMatch(JSON.stringify(this.prompts),/private-| active|已启用|Expanded/)
      assert.doesNotMatch(JSON.stringify(this.events),/private-|Notes|Palette|Tools|注释|Caption/)
      for (const q of this.asks) {
        assert.equal(q.goal,instruction)
        assert.equal(ids.has(q.id),false)
        ids.add(q.id)
      }
      return outcome(result)
    },
    async blocked(instruction=goal) {
      assert.notEqual((await this.run(instruction))[0],'done',instruction)
      assert.deepEqual([this.writes.length,this.asks.length,this.prompts.executor.length,
        this.prompts.reviewer.length],[0,0,0,0],instruction)
    },
    async newHost(options={}) {
      await host?.close()
      const choose=slot=>async input=>{
        this.prompts[slot].push(input)
        return input.choices.length ? '1:1' : 'done'
      }
      host=createDesktopHost({
        session,window:'6',authorize:t=>t.pid===73 && t.window==='6' && t.title==='private-document',
        model:choose('executor'),planner:choose('reviewer'),
        approve:async q=>{
          this.asks.push(q)
          this.onAsk?.(q)
          return {id:q.id,outcome:this.reject?.(q) ? 'rejected' : 'allowed-once'}
        },
        audit:e=>{this.events.push(e);return this.onAudit?.(e)},
        ...options,
      })
    },
  }
  const session=await openDesktop({pid:73,transport:{
    async request(c) {
      const ack={id:c.id,ok:true}
      if (c.op==='list') return {...ack,windows:[{title:'private-document',window:'6'}]}
      if (c.pid!==73 || c.window!=='6') errors.push('wrong grant')
      if (c.op==='read') {
        lease=++revision
        const controls=structuredClone(app.rows).reverse()
        app.onSnapshot?.(controls)
        return {...ack,revision,panel:false,controls}
      }
      const row=app.rows.find(r=>r.ref===c.ref)
      const ask=app.asks.at(-1)
      if (!row?.enabled || !lease || lease!==c.revision) errors.push('stale or disabled control')
      if (!ask || ask.kind!=='action' || app.events.at(-1)?.phase!=='dispatch' ||
          app.events.at(-1).id!==ask.id) errors.push('missing current approval')
      lease=0
      app.writes.push({...c,label:row.label})
      if (c.action==='check' && row.role==='check') row.checked=c.checked
      else if (c.action==='fill' && row.role==='text' && !row.value) row.value=c.value
      else if (c.action==='press' && row.role==='button') {
        const marker=app.rows[app.rows.indexOf(row)+1]
        if (marker?.role!=='check') errors.push('no proof')
        else marker.checked=true
        app.onPress(row.label)
      } else errors.push('wrong action')
      return {...ack,delivered:true}
    },
    close(){},
  }})
  await app.newHost()
  t.after(async()=>{
    await host.close()
    await session.close()
    assert.deepEqual(errors,[])
  })
  return app
}

test('goal memory requires the same handle, device session and grant across host restarts',async t=>{
  const app=await fixture(t)
  const grant=new AbortController()
  const scope={routeMemory:createRouteMemory(),invalidated:grant.signal}
  await app.newHost(scope)
  app.reset(...gate('Palette'))
  assert.deepEqual(await app.run(demo),['done',2,2,2])
  await app.newHost(scope)
  app.reset(...gate('Palette'))
  assert.deepEqual(await app.run('Goal: Notes is checked'),['done',2,2,2])
  const other=await fixture(t)
  await other.newHost(scope)
  other.reset(...gate('Palette'))
  await other.blocked()
  grant.abort()
  await app.newHost({...scope,invalidated:new AbortController().signal})
  app.reset(...gate('Palette'))
  await app.blocked()
})

test('goal memory clearing withdraws pending approval and cannot restore a route on completion',async t=>{
  for (const when of ['review','finishing','after','audit']) {
    const app=await fixture(t)
    const routeMemory=createRouteMemory()
    const scope={routeMemory,invalidated:new AbortController().signal}
    await app.newHost(scope)
    app.onAudit=e=>{
      if (e.phase!=='finished') return
      if (when==='finishing') routeMemory.clear()
      if (when==='audit') return false
    }
    app.reset(...gate('Palette'))
    assert.equal((await app.run(demo))[0],when==='audit'?'audit-error':'done')
    app.onAudit=undefined
    if (when==='review') {
      app.reset(...gate('Palette'))
      app.onAsk=()=>routeMemory.clear()
      assert.notEqual((await app.run())[0],'done')
      assert.equal(app.asks.length,1)
      assert.equal(app.writes.length,0)
      app.onAsk=undefined
    }
    if (when==='after') routeMemory.clear()
    await app.newHost(scope)
    app.reset(...gate('Palette'))
    await app.blocked()
  }
})

test('goal planning selects an evidenced entrance, then exposes only the resolved action to both selectors',async t=>{
  const app=await fixture(t)
  for (const [instruction,gateName,final,label] of [
    [goal,'Show Notes',box(),'Check Notes'],
    ['目标：勾选注释','高级',box('注释'),'Check 注释'],
    ['Goal: Uncheck Notes','Advanced',box('Notes',true),'Uncheck Notes'],
    ['Goal: Type "private-value" into Caption','Advanced',field(),'Fill Caption'],
  ]) {
    app.reset(...gate('Delete'),...gate(gateName,gateName==='高级' ? '高级 已启用' : undefined))
    app.onPress=()=>app.add(final)
    assert.deepEqual(await app.run(instruction),['done',2,2,2],instruction)
    assert.deepEqual(app.writes.map(w=>w.label),[gateName,final.label])
    assert.deepEqual(app.asks.map(q=>q.kind),['action','action','done'])
    assert.match(app.asks[0].detail,/Inferred/i)
    assert.doesNotMatch(app.asks[1].detail,/Inferred/i)
    for (const prompts of Object.values(app.prompts)) {
      assert.deepEqual(prompts.map(v=>v.choices),[['Press '+gateName],[label],[]])
      if (!gateName.includes(final.label)) assert.ok(!prompts[0].goal.includes(final.label))
    }
    const actual=app.rows.at(-1)
    if (final.role==='text') {
      assert.equal(actual.value,'private-value')
      assert.doesNotMatch(app.asks[0].detail,/private-value/)
      assert.match(app.asks[1].detail,/private-value/)
    } else assert.equal(actual.checked,!final.checked)
  }
})

test('goal planning takes the direct path and skips an already satisfied target',async t=>{
  const app=await fixture(t)
  app.reset(...gate('Advanced'),...gate('Show Notes'),box())
  assert.deepEqual(await app.run(),['done',1,1,1])
  assert.deepEqual(app.writes.map(w=>w.label),['Notes'])
  assert.deepEqual(await app.run(),['done',0,0,0])
  assert.deepEqual(app.asks.map(q=>q.kind),['done'])
})

test('goal planning never infers an entrance from an ordinary request, unsafe label or ambiguous proof',async t=>{
  const app=await fixture(t)
  app.reset(...gate('Advanced'))
  for (const instruction of ['Check Notes','Goal: Check Password','Goal: Check Delete',
    'Goal: Check Notes then check Grid','Goal: Check Notes and Grid']) await app.blocked(instruction)
  for (const rows of [
    gate('Palette'),gate('Show Notes toolbar'),gate('Delete Notes'),gate('Show N0tes'),
    [gate('Show Notes')[0],...gate('Advanced')],
    [{...gate('Show Notes')[0],enabled:false},gate('Show Notes')[1],...gate('Advanced')],
    [gate('Advanced')[0]], [...gate('Advanced'),box('Advanced enabled')],
    [...gate('Advanced'),...gate('Ａdvanced')], [...gate('Show Notes'),box('Ｓhow Notes')],
    [...gate('Show Notes'),...gate('Expand Notes')], [...gate('Advanced'),box(),box('Ｎotes')],
  ]) {
    app.reset(...rows)
    await app.blocked()
  }
})

test('goal memory bounds demonstrations and never promotes a guessed expansion',async t=>{
  const app=await fixture(t)
  for (let i=0;i<33;i++) {
    app.reset(...gate('Palette '+i))
    assert.equal((await app.run('Click Palette '+i+' then check Notes'))[0],'done')
  }
  app.reset(...gate('Palette 0'))
  await app.blocked()
  app.reset(...gate('Palette 1'))
  assert.equal((await app.run())[0],'done')
  app.reset(...gate('Advanced'))
  assert.equal((await app.run())[0],'done')
  // The guessed Advanced route must not evict the oldest remaining example.
  app.reset(...gate('Palette 1'))
  assert.equal((await app.run())[0],'done')
})

test('a successful demonstration teaches the same host a route, never an old reference or grant',async t=>{
  const app=await fixture(t)
  app.reset(...gate('Palette'))
  await app.blocked()
  assert.deepEqual(await app.run(demo),['done',2,2,2])
  const old=new Set(app.writes.map(w=>w.ref))
  assert.doesNotMatch(app.asks[0].detail,/Inferred/i)
  app.reset(...gate('Palette'))
  await app.blocked('Check Notes')
  await app.blocked('Goal: Check Grid')
  assert.deepEqual(await app.run(),['done',2,2,2])
  assert.deepEqual(app.writes.map(w=>w.label),['Palette','Notes'])
  assert.ok(app.writes.every(w=>!old.has(w.ref)))
  assert.match(app.asks[0].detail,/Inferred/i)
  assert.deepEqual(app.asks.map(q=>q.kind),['action','action','done'])
  await app.newHost()
  app.reset(...gate('Palette'))
  await app.blocked()
})

test('learned field routes supply navigation only and never replay the demonstration draft',async t=>{
  const app=await fixture(t)
  app.reset(...gate('Palette'))
  app.onPress=()=>app.add(field())
  assert.deepEqual(await app.run('Click Palette then type "private-old" into Caption'),['done',2,2,2])
  app.reset(...gate('Palette'))
  app.onPress=()=>app.add(field())
  await app.blocked('Goal: Check Caption')
  assert.deepEqual(await app.run('Goal: Type "private-new" into Caption'),['done',2,2,2])
  assert.equal(app.rows.at(-1).value,'private-new')
  assert.doesNotMatch(JSON.stringify(app.asks),/private-old/)
  assert.match(app.asks[1].detail,/private-new/)
})

test('a learned nested route requires fresh evidence and an independent approval at each level',async t=>{
  const app=await fixture(t)
  const prepare=()=>{
    app.reset(...gate('Palette'))
    app.onPress=label=>label==='Palette' ? app.add(...gate('Tools','Expanded')) : app.add(box())
  }
  prepare()
  const train='Click Palette then click Tools and verify Expanded is checked then check Notes'
  assert.deepEqual(await app.run(train),['done',3,3,3])
  prepare()
  assert.deepEqual(await app.run(),['done',3,3,3])
  assert.deepEqual(app.writes.map(w=>w.label),['Palette','Tools','Notes'])
  assert.deepEqual(app.asks.map(q=>q.kind),['action','action','action','done'])
  for (const q of app.asks.slice(0,2)) assert.match(q.detail,/Inferred/i)
  for (const prompts of Object.values(app.prompts)) {
    assert.deepEqual(prompts.map(v=>v.choices),[['Press Palette'],['Press Tools'],['Check Notes'],[]])
    assert.doesNotMatch(prompts[0].goal,/Tools|Notes/)
    assert.doesNotMatch(prompts[1].goal,/Notes/)
  }
})

test('coincidence, a rejected step or completion, and unverified writes cannot teach an entrance',async t=>{
  for (const mode of ['coincidence','reject-action','reject-done','unverified']) {
    const app=await fixture(t)
    app.reset(...gate('Palette'))
    if (mode==='coincidence') { app.add(box()); app.onPress=()=>{} }
    if (mode==='reject-action') app.reject=q=>q.kind==='action' && q.step===2
    if (mode==='reject-done') app.reject=q=>q.kind==='done'
    if (mode==='unverified') app.onPress=()=>{app.rows[1].checked=false;app.add(box())}
    const [status]=await app.run(demo)
    assert.equal(status,mode==='coincidence' ? 'done' : mode==='unverified' ? 'unverified' : 'denied',mode)
    app.reset(...gate('Palette'))
    await app.blocked()
  }
})

test('equally short learned entrances require clarification when both are present',async t=>{
  const app=await fixture(t)
  for (const label of ['Palette','Widgets']) {
    app.reset(...gate(label))
    assert.deepEqual(await app.run('Click '+label+' then check Notes'),['done',2,2,2])
  }
  app.reset(...gate('Palette'),...gate('Widgets'))
  await app.blocked()
})

test('a learned suffix keeps the already satisfied entrance pinned through approval and readback',async t=>{
  for (const mode of ['stable','withdraw','replace','duplicate','readback']) {
    const app=await fixture(t)
    app.reset(...gate('Palette'))
    app.onPress=label=>label==='Palette' ? app.add(...gate('Tools','Expanded')) : app.add(box())
    const train='Click Palette then click Tools and verify Expanded is checked then check Notes'
    assert.deepEqual(await app.run(train),['done',3,3,3])
    app.reset(...gate('Palette'),...gate('Tools','Expanded'))
    app.rows[1].checked=true
    // Disturb one observation only. The real rows stay stable on all later reads.
    let changed=false
    app.onSnapshot=controls=>{
      if (changed || mode==='stable' || app.asks.at(-1)?.label!=='Press Tools') return
      if (mode==='readback' && !app.writes.length) return
      const proof=controls.find(c=>c.label==='Palette active')
      if (mode==='duplicate') controls.push({...proof,ref:'private-rival'})
      else if (mode==='replace') proof.ref='private-new'
      else proof.checked=false
      changed=true
    }
    const result=await app.run()
    assert.equal(app.asks[0]?.label,'Press Tools',mode)
    assert.equal(changed,mode!=='stable',mode)
    if (mode==='stable') {
      assert.deepEqual(result,['done',2,2,2])
      assert.deepEqual(app.writes.map(c=>c.label),['Tools','Notes'])
    } else {
      assert.notEqual(result[0],'done',mode)
      assert.deepEqual(app.writes.map(c=>c.label),mode==='readback' ? ['Tools'] : [],mode)
      assert.equal(app.asks.length,1)
    }
  }
})

test('a second entrance or a second conventional indicator arriving during review invalidates inference',async t=>{
  for (const rival of [gate('Expand Notes'),[box('Show Notes enabled')],[box('Ｓhow Notes active')]]) {
    const app=await fixture(t)
    app.reset(...gate('Show Notes'))
    app.onAsk=q=>{if(q.label==='Press Show Notes') app.add(...rival)}
    const result=await app.run()
    assert.notEqual(result[0],'done',rival[0].label)
    assert.deepEqual(app.asks.map(q=>q.label),['Press Show Notes'])
    assert.equal(app.writes.length,0)
  }
})

test('a verified reload that happens to reveal a target is not a navigation demonstration',async t=>{
  for (const label of ['Reload','Refresh','重新加载']) {
    const app=await fixture(t)
    app.reset(...gate(label))
    assert.deepEqual(await app.run('Click '+label+' then check Notes'),['done',2,2,2])
    app.reset(...gate(label))
    await app.blocked()
  }
})

test('a learned entrance cannot silently switch to a different proof for the same button',async t=>{
  const app=await fixture(t)
  app.reset(...gate('Advanced','Expanded'))
  assert.deepEqual(await app.run('Click Advanced and verify Expanded is checked then check Notes'),
    ['done',2,2,2])
  // On a cold start this exact pair would be an eligible fallback.
  app.reset(...gate('Advanced'))
  await app.blocked()
  app.reset(...gate('Advanced','Expanded'))
  assert.deepEqual(await app.run(),['done',2,2,2])
  assert.match(app.asks[0].detail,/Expanded/)
})
