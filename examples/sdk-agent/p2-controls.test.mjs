// Public host contract. No native process, external model or desktop access.
import assert from 'node:assert/strict'
import {test} from 'node:test'
import {createDesktopHost,createDesktopKernel,openDesktop} from '@freedive/core/desktop'

const popup = 'Choose "Private150" from Size'
const show = 'Click Inspector and verify Sidebar appears'
const grant = t=>t.window==='8' && t.title==='Window' && t.pid===42
const sidebar = (more={})=>({role:'text',ref:'private-side',label:'Sidebar',complete:true,
  items:['private-body'],selected:[],...more})

async function fixture(t) {
  const row=(ref,role,label,props={})=>({ref:'private-'+ref,role,label,enabled:true,...props})
  const editor=row('editor','text','Editor',{value:'',multiline:true})
  const size=row('size','popup','Size',{value:'100',options:['100','Private150','200']})
  const tab=row('tab','tab','Details',{selected:false})
  const radio=row('radio','radio','Red',{selected:false})
  const button=row('press','button','Inspector')
  const controls=[editor,radio,tab,size,button]
  const reads=[],writes=[],reports=[],issues=[],asks=[],models=[],audit=[],regions=[]
  const app={editor,size,tab,radio,button,controls,regions,reads,writes,reports,issues,asks,audit}
  const session=app.session=await openDesktop({pid:42,transport:{
    async request(command) {
      const ack={id:command.id,ok:true}
      if (command.op==='list') return {...ack,windows:[{window:'8',title:'Window'}]}
      if (command.op==='read') {
        reads.push(command)
        app.beforeRead?.()
        return {...ack,panel:app.panel??false,revision:reads.length,controls:structuredClone(controls),
          ...(command.observeRegions && !app.noEvidence ? {regions:structuredClone(regions)} : {})}
      }
      writes.push(command)
      const c=controls.find(c=>c.ref===command.ref)
      if (app.write) app.write(c,command)
      else if (command.action==='press') regions.push(sidebar())
      else if (Object.hasOwn(command,'value')) c.value=command.value
      else c.selected=true
      return {...ack,delivered:true}
    },
    close(){},
  }})
  let host
  app.options={session,window:'8',authorize:grant,
    model:async view=>{models.push(view); return view.choices.length?'1:1':'done'},
    approve:async q=>{asks.push(q); return app.approve?.(q)??{id:q.id,outcome:'allowed-once'}},
    audit:e=>{audit.push(e)},onEffect:r=>reports.push(r),onIssue:i=>issues.push(i)}
  app.start=(opts={})=>host=createDesktopHost({...app.options,...opts})
  app.fixed=actions=>host=createDesktopKernel({...app.options,actions})
  t.after(async()=>{
    await host?.close()
    await session.close()
    assert.doesNotMatch(JSON.stringify({models,audit,reports,issues}),/Private150|private-|Blue|Sea|Window/)
  })
  return app
}

test('inspection exposes immutable choices and occupancy, with no refs or document body',async t=>{
  const a=await fixture(t)
  a.editor.occupied=true
  const {controls}=await a.session.inspect('8',grant)
  assert.deepEqual(controls[0],{role:'text',label:'Editor',enabled:true,empty:false,multiline:true})
  assert.ok(Object.isFrozen(controls[3].options))
  assert.throws(()=>controls[3].options.push('extra'))
  assert.doesNotMatch(JSON.stringify(controls),/private-|occupied/)
  assert.equal((await a.start().submit('Type "Blue" into Editor')).status,'blocked')
  assert.deepEqual(a.issues,['occupied'])
  assert.equal(a.asks.length,0)
})

test('Chinese controls and English effects share the exact same binding and local approval',async t=>{
  const a=await fixture(t)
  const cmd='在 Editor 中输入“Blue\\nSea”，然后选择单选按钮 Red，然后选择标签页 Details，然后在 Size 中选择“Private150”，然后点击 Inspector 并核验 Sidebar 出现'
  const r=await a.start({approvalLanguage:'zh'}).submit(cmd)
  assert.deepEqual([r.status,r.dispatched,r.receipts,r.verified],['done',5,5,5])
  assert.deepEqual(a.writes.map(w=>[w.action,w.value]),[
    ['fill','Blue\nSea'],['select',undefined],['select',undefined],['select','Private150'],['press',undefined]])
  assert.deepEqual(a.writes.at(-1).regionRefs,[])
  assert.ok(a.writes.slice(1,3).every(c=>!('value' in c)))
  assert.match(a.asks[0].detail,/Blue\\nSea/)
  assert.match(a.asks[3].detail,/下拉框「Size」中选择 "Private150"/)
  assert.match(a.asks[4].detail,/核验文本「Sidebar」出现/)
  assert.ok(a.reports.every(r=>r.verdict==='success' && r.reads===2))
  assert.deepEqual(a.asks.map(q=>q.kind),['action','action','action','action','action','done'])
  for (const q of a.asks.slice(0,5))
    assert.deepEqual(a.audit.filter(e=>e.id===q.id).map(e=>e.phase),
      ['asked','allowed','released','dispatch','receipt','verified'])
})

test('single line fields keep literal backslashes, actual line breaks require a text area',async t=>{
  const a=await fixture(t)
  delete a.editor.multiline
  assert.equal((await a.start().submit('Type "Blue\\nSea" into Editor')).verified,1)
  assert.equal(a.editor.value,'Blue\\nSea')
  const b=await fixture(t)
  delete b.editor.multiline
  assert.equal((await b.fixed([{action:'fill',label:'Editor',value:'Blue\nSea'}]).submit('Fill')).dispatched,0)
  assert.equal(b.asks.length,0)
})

test('fixed effects reject mixed shapes and require a complete named appearance goal',async t=>{
  const a=await fixture(t)
  for (const bad of [
    {action:'select',kind:'popup',label:'Size'},
    {action:'select',kind:'tab',label:'Details',value:'x'},
    {action:'select',kind:'radio',label:'Red',checked:true},
    {action:'select',kind:'text',label:'Editor'},
    {action:'press',label:'Inspector',result:{role:'text',test:'appears',label:'',value:''}},
    {action:'fill',label:'Editor',value:'A',result:{role:'text',test:'appears',label:'Sidebar',value:''}},
  ]) assert.throws(()=>a.fixed([bad]),{code:'invalid'})
  assert.equal(a.reads.length,0)
  const r=await a.fixed([{action:'select',kind:'popup',label:'Size',value:'Private150'}]).submit('Choose')
  assert.equal(r.verified,1)
  assert.equal(a.asks[0].detail,'PID 42 · "Window" [8] · Select popup Size ← "Private150"')
})

test('unavailable, ambiguous, sensitive or unspecified choices cannot reach approval',async t=>{
  for (const [goal,alter] of [
    ['Select Red',()=>{}],['Select tab Red',()=>{}],['Goal: Select radio Red',()=>{}],
    ['Choose "Delete" from Size',a=>a.size.options.push('Delete')],
    [popup,a=>a.size.options.splice(1,2)],
    [popup,a=>a.size.options.push('private150')],
    [popup,a=>{a.size.options=[];a.size.enabled=false}],
    ['Select radio Red',a=>a.controls.push({...a.radio,label:'RED',ref:'another'})],
  ]) {
    const a=await fixture(t)
    alter(a)
    const r=await a.start().submit(goal)
    assert.equal(r.status,'blocked',goal)
    assert.equal(a.asks.length,0)
    assert.equal(a.writes.length,0)
  }
})

test('invalid native choice or occupancy projections close the transport',async t=>{
  for (const invalid of [
    a=>{a.editor.occupied='true'},a=>{a.editor.value='private-body';a.editor.occupied=true},
    a=>{a.tab.selected=1},a=>{a.size.options=['100','100']},
    a=>{a.size.options=['100','\r']},a=>{a.size.options=Array.from({length:65},(_,i)=>String(i+100))},
    a=>{a.size.value='unlisted'},a=>{a.size.options.push('x'.repeat(257))},
  ]) {
    const a=await fixture(t)
    invalid(a)
    await assert.rejects(a.session.inspect('8',grant),{code:'protocol'})
    await assert.rejects(a.session.inspect('8',grant),{code:'closed'})
  }
})

test('approval expires if options, previous value, reference, role or proof changes',async t=>{
  for (const [goal,alter] of [[popup,a=>a.size.options.reverse()],[popup,a=>a.size.value='200'],
    ['Select radio Red',a=>a.radio.ref='changed'],['Select tab Details',a=>a.tab.role='radio'],
    ['Type "Blue" into Editor',a=>delete a.editor.multiline],
    [show,a=>a.regions.push(sidebar())],[show,a=>a.regions.push(sidebar({label:'Unrelated'}))]]) {
    const a=await fixture(t)
    a.approve=()=>{alter(a)}
    const r=await a.start().submit(goal)
    assert.equal(r.status,'stale',goal)
    assert.equal(a.writes.length,0)
  }
})

test('a missing projection, incomplete or conflicting names never prove absence',async t=>{
  for (const alter of [a=>a.noEvidence=true,a=>a.regions.push(sidebar({label:'Other',complete:false})),
    a=>a.regions.push(sidebar({role:'list'})),a=>a.regions.push(sidebar(),sidebar({ref:'other'})),
    a=>a.controls.push({...a.button,label:'Sidebar',ref:'other'})]) {
    const a=await fixture(t)
    alter(a)
    assert.equal((await a.start().submit(show)).status,'blocked')
    assert.equal(a.asks.length,0)
    assert.equal(a.writes.length,0)
  }
})

test('already visible evidence skips ordinary press and cannot satisfy mandatory press',async t=>{
  const a=await fixture(t)
  a.regions.push(sidebar())
  const host=a.start()
  assert.equal((await host.submit(show)).status,'done')
  assert.equal((await host.submit('Must '+show)).status,'blocked')
  assert.ok(a.issues.includes('already-satisfied'))
  assert.equal(a.writes.length,0)
})

test('a renamed region, a single-frame flash or replacement never verifies a press',async t=>{
  for (const mode of ['renamed','flash','replacement','incomplete','wrong-role']) {
    const a=await fixture(t)
    if (mode==='renamed') a.regions.push(sidebar({label:'Earlier'}))
    let n=0
    a.write=()=>{a.regions.splice(0,1,sidebar())}
    a.beforeRead=()=>{
      if (!a.writes.length) return
      n++
      if (mode==='flash' && n===2) a.regions.pop()
      if (mode==='replacement' && n===2) a.regions[0].ref='other'
      if (mode==='incomplete') a.regions[0].complete=false
      if (mode==='wrong-role') a.regions[0].role='list'
    }
    const r=await a.start().submit(show+' then Select radio Red')
    assert.deepEqual([r.status,r.dispatched,r.receipts,r.verified],['unverified',1,1,0],mode)
  }
})

test('selection needs two consistent reads and remains pinned across later approvals',async t=>{
  for (const mode of ['replacement','rollback','unrelated','revoke']) {
    const a=await fixture(t)
    let n=0
    a.beforeRead=()=>{
      if (!a.writes.length || ++n!==2) return
      if (mode==='replacement') a.tab.ref='new-tab'
      if (mode==='rollback') a.tab.selected=false
      if (mode==='unrelated') a.panel=true
    }
    a.approve=q=>{if (mode==='revoke' && q.step===2) a.tab.selected=false}
    const r=await a.start().submit('Select tab Details then Select radio Red')
    assert.equal(r.status,mode==='revoke'?'stale':'unverified')
    assert.equal(a.writes.length,1)
    assert.equal(r.verified,mode==='revoke'?1:0)
  }
})

test('a later choice is resolved from two fresh views after the verified disclosure',async t=>{
  const a=await fixture(t)
  a.controls.splice(a.controls.indexOf(a.tab),1)
  a.write=(c,command)=>{
    if (command.action==='press') { a.regions.push(sidebar()); a.controls.push(a.tab) }
    else c.selected=true
  }
  const r=await a.start().submit(show+' then Select tab Details')
  assert.deepEqual([r.status,r.verified],['done',2])
  assert.equal(a.writes[1].ref,a.tab.ref)
})

test('late editors interpret the draft only after the opener reveals the field type',async t=>{
  for (const multiline of [true,false]) {
    const a=await fixture(t)
    a.controls.shift()
    if (!multiline) delete a.editor.multiline
    a.write=(c,command)=>{
      if (command.action==='press') { a.regions.push(sidebar()); a.controls.push(a.editor) }
      else c.value=command.value
    }
    const r=await a.start().submit(show+' then Type "Blue\\nSea" into Editor')
    assert.deepEqual([r.status,r.verified],['done',2])
    const wanted=multiline?'Blue\nSea':'Blue\\nSea'
    assert.equal(a.editor.value,wanted)
    assert.ok(a.asks[1].detail.endsWith(JSON.stringify(wanted)))
  }
})
