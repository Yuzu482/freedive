// Offline replay only. R2 provided control labels, flags and the old outcomes.
// Process/window IDs, values, approvals, writes, regions and timing are synthetic.
// No recorded desktop, model, installed app, disk fixture or private path is needed.
import assert from 'node:assert/strict'
import {test} from 'node:test'
import {createDesktopHost,createDesktopKernel,openDesktop} from '@freedive/core/desktop'

const button = label => ({role:'button',label,enabled:true})
const check = (label,checked=false) => ({role:'check',label,checked,enabled:true})
const field = (label,value='') => ({role:'text',label,value,enabled:true})
const region = (role,label,items) => ({
  role,label,items,ref:'region1',selected:[],selectionKnown:true,complete:true,
})
const pick = async view => view.choices.length ? '1:1' : 'done'

async function replay(t,rows,regions=[],actions) {
  const controls = rows.map((row,i)=>({...row,ref:'control'+i}))
  const writes=[],audit=[],questions=[],effects=[],issues=[],invalid=[]
  let revision=0,lease=0
  const app={controls,regions,writes,questions,effects,issues}
  const session=await openDesktop({pid:42,transport:{
    async request(c) {
      const ack={id:c.id,ok:true}
      if (c.op==='list') return {...ack,windows:[{window:'8',title:'Local fixture'}]}
      if (c.pid!==42 || c.window!=='8') invalid.push('window')
      if (c.op==='read') {
        app.beforeRead?.()
        lease=++revision
        return {...ack,revision,panel:false,controls:structuredClone(controls),
          ...(c.observeRegions ? {regions:structuredClone(regions)} : {})}
      }
      const row=controls.find(v=>v.ref===c.ref)
      if (!row?.enabled || c.revision!==lease || !lease) invalid.push('target')
      if (c.action!==({check:'check',text:'fill',button:'press'})[row?.role]) invalid.push('action')
      // Every composite fixture has exactly one proof region (first). Keep it
      // pinned through subsequent steps, even when they toggle a checkbox.
      if (regions.length ? c.regionRefs?.length!==1 || c.regionRefs[0]!==regions[0].ref :
          c.regionRefs!==undefined) invalid.push('region')
      lease=0
      writes.push(row.label)
      if (c.action==='check') row.checked=c.checked
      if (c.action==='fill') row.value=c.value
      app.onWrite?.(row,c)
      return {...ack,delivered:true}
    },
    close(){},
  }})
  const options={
    session,window:'8',authorize:x=>x.pid===42 && x.window==='8' && x.title==='Local fixture',
    audit(e){audit.push(e)},
    onEffect(e){effects.push(e)},
    async approve(q) {
      questions.push(q)
      return app.decision?.(q) ?? {id:q.id,outcome:'allowed-once'}
    },
  }
  const kernel=actions ? createDesktopKernel({...options,actions,model:pick}) :
    createDesktopHost({...options,onIssue(issue){issues.push(issue)}})
  t.after(async()=>{
    await kernel.close()
    await session.close()
    assert.deepEqual(invalid,[])
    assert.doesNotMatch(JSON.stringify({audit,effects}),/FD-QA-27|private-other|Local fixture|region1|control0/)
  })
  app.run=async goal=>{
    const start=writes.length,previous=effects.length
    const result=await kernel.submit(goal)
    const events=audit.filter(e=>e.runId===result.runId)
    const observed=effects.slice(previous)
    assert.equal(events.at(-1).status,result.status)
    assert.equal(result.dispatched,writes.length-start)
    assert.equal(result.receipts,result.dispatched)
    assert.equal(observed.length,result.dispatched)
    const verified=events.filter(e=>e.phase==='verified')
    assert.equal(verified.length,result.verified)
    assert.deepEqual(verified.map(e=>e.verdict),Array(result.verified).fill('success'))
    if (result.status==='unverified') assert.equal(events.at(-1).verdict,observed.at(-1).verdict)
    const sent=events.filter(e=>e.phase==='dispatch')
    assert.equal(sent.length,result.dispatched)
    for (const [i,e] of sent.entries()) {
      assert.equal(observed[i].step,e.step)
      assert.ok(questions.some(q=>q.id===e.id && q.kind==='action' && q.runId===result.runId && q.step===e.step))
      assert.deepEqual(events.filter(other=>other.id===e.id).map(other=>other.phase),
        ['asked','allowed','released','dispatch','receipt',...(i<result.verified ? ['verified'] : [])])
    }
    return result
  }
  return app
}

test('HandBrake 1.12.0 R2 HB1–HB16: a satisfied indicator does not imply a press', async t=>{
  const app=await replay(t,[check('Web Optimized'),check('Align A/V Start',true),
    button('Reload'),button('Preview'),field('Output filename','occupied')])
  const [web,align]=app.controls
  app.onWrite=row=>{
    if (row.label==='Reload') { web.checked=false; align.checked=true }
  }
  const reload='Click Reload and verify Web Optimized is unchecked'
  // Expected status, dispatch count and both readback bits are independent of the device.
  const cases=[
    ['Check Web Optimized','done',1,true,true],
    ['Check Web Optimized','done',0,true,true],
    ['取消勾选“Web Optimized”','done',1,false,true],
    ['Check Web Optimized, then uncheck Align A/V Start','done',2,true,false],
    ['Uncheck Web Optimized, then check Align A/V Start','done',2,false,true],
    ['Click Preview','blocked',0,false,true],
    ['Type "sample" into Output filename','blocked',0,false,true],
    ['Check Absent','blocked',0,false,true],
    ['Check Web Optimized','done',1,true,true],
    [reload,'done',1,false,true],
    [reload,'done',0,false,true],
    ['Check Web Optimized, then click Reload and verify Web Optimized is unchecked','blocked',0,false,true],
    ['Check Web Optimized','denied',0,false,true],
    ['Uncheck Align A/V Start','done',1,false,false],
    [reload,'done',0,false,false],
    ['Click Reload and verify Align A/V Start is checked','done',1,false,true],
  ]
  for (const [i,[goal,status,count,w,a]] of cases.entries()) {
    app.decision=i===12 ? q=>({id:q.id,outcome:'rejected'}) : undefined
    const r=await app.run(goal)
    assert.deepEqual([r.status,r.dispatched,r.verified,web.checked,align.checked],[status,count,count,w,a],'HB'+(i+1))
  }
  assert.equal(app.writes.filter(label=>label==='Reload').length,2)
})

// Counterfactual replays of the two indicators in HB10, HB15 and HB16. The
// richer commands and test responses are synthetic, never recorded presses.
const reloadBoth='Click Reload and verify Web Optimized is unchecked and Align A/V Start is checked'
const strictReload='Must '+reloadBoth
const zhReload='必须点击「Reload」并核验「Web Optimized」未勾选且「Align A/V Start」已勾选'
const markers=()=>[{label:'Web Optimized',checked:false},{label:'Align A/V Start',checked:true}]
const hb=(web,align)=>[button('Reload'),check('Web Optimized',web),check('Align A/V Start',align)]

test('button outcomes: HB15 needs one real press when the second indicator is still wrong',async t=>{
  for (const [goal,web,align] of [[reloadBoth,true,true],[strictReload,false,false],[zhReload,true,false]]) {
    const app=await replay(t,hb(web,align))
    app.onWrite=()=>{
      app.controls[1].checked=false
      app.controls[2].checked=true
    }
    const r=await app.run(goal)
    assert.deepEqual([r.status,r.dispatched,r.receipts,r.verified],['done',1,1,1])
    assert.deepEqual(app.writes,['Reload'])
    assert.deepEqual(app.questions.map(q=>q.kind),['action','done'])
    assert.match(app.questions[0].detail,/Web Optimized.*false.*Align A\/V Start.*true/)
    assert.equal(app.effects[0].reads,2)
    assert.deepEqual(app.effects[0].indicators,{total:2,before:Number(!web)+Number(align),after:2})
    assert.doesNotMatch(JSON.stringify(app.effects),/Reload|Web Optimized|Align A/)
  }
})

test('button outcomes: a preexisting state satisfies a normal goal but cannot prove a mandatory click',async t=>{
  const app=await replay(t,hb(false,true))
  assert.equal((await app.run(reloadBoth)).status,'done')
  for (const goal of [strictReload,zhReload,'Must press Reload and verify Web Optimized is unchecked'])
    assert.equal((await app.run(goal)).status,'blocked')
  assert.deepEqual(app.issues,['already-satisfied','already-satisfied','already-satisfied'])
  assert.deepEqual(app.writes,[])
  assert.deepEqual(app.questions.map(q=>q.kind),['done'])
})

test('button outcomes: all proof identities and their initial states are checked again after approval',async t=>{
  for (const change of ['replace','one-bit','both','denied','duplicate']) {
    const app=await replay(t,hb(true,false))
    app.decision=q=>{
      if (change==='replace') app.controls[2].ref='changed'
      if (change==='one-bit' || change==='both') app.controls[1].checked=false
      if (change==='both') app.controls[2].checked=true
      if (change==='duplicate') app.controls.push({...check('ALIGN A/V START'),ref:'second'})
      return {id:q.id,outcome:change==='denied'?'rejected':'allowed-once'}
    }
    assert.equal((await app.run(strictReload)).status,change==='denied'?'denied':'stale')
    assert.deepEqual(app.writes,[])
  }
})

test('button outcomes: partial, silent, false and withdrawn confirmations never start the next action',async t=>{
  for (const [mode,expected] of [['partial','partial'],['silent','ineffective'],['withdraw','unknown'],
    ['replace','unknown'],['regression','unknown'],['delay','success']]) {
    const app=await replay(t,[...hb(mode!=='regression',false),check('Reviewed')])
    let reads=0
    app.onWrite=row=>{
      if (row.label!=='Reload') return
      if (mode!=='silent') app.controls[1].checked=mode==='regression'
      if (['withdraw','replace','regression'].includes(mode)) app.controls[2].checked=true
      if (mode==='replace') app.controls[2].ref='new-row'
    }
    app.beforeRead=()=>{
      if (app.writes.length!==1 || ++reads!==2) return
      if (mode==='withdraw') app.controls[2].checked=false
      if (mode==='delay') app.controls[2].checked=true
    }
    const r=await app.run(strictReload+', then check Reviewed')
    assert.equal(r.status,mode==='delay'?'done':'unverified',mode)
    assert.equal(app.effects[0].verdict,expected,mode)
    assert.deepEqual(app.writes,mode==='delay'?['Reload','Reviewed']:['Reload'],mode)
    assert.equal(app.controls[3].checked,mode==='delay')
  }
})

test('button outcomes: same-name collisions, malformed predicates and conflicting actions fail before approval',async t=>{
  const app=await replay(t,[...hb(true,false),check('Third'),check('Fourth')])
  for (const goal of [
    reloadBoth+' and Third is checked and Fourth is unchecked',
    reloadBoth+' and Web Optimized is checked',
    reloadBoth+' and Third is checked and',
    reloadBoth+' and Another is checked',
    reloadBoth+' and check Third',
    reloadBoth+', then check Align A/V Start',
    'Click Reload and verify Web Optimized is unchecked or Align A/V Start is checked',
    '必须点击 Reload 并核验 Web Optimized 未勾选或者 Align A/V Start 已勾选',
  ]) assert.equal((await app.run(goal)).status,'blocked',goal)
  app.controls.push({...check('Ｗeb Optimized'),ref:'other'})
  assert.equal((await app.run(strictReload)).status,'blocked')
  assert.equal(app.issues.at(-1),'ambiguous')
  assert.deepEqual(app.questions,[])
  assert.deepEqual(app.writes,[])
})

test('button outcomes: quoted labels are indivisible and three conditions are checked in the same read',async t=>{
  const app=await replay(t,[button('Layout'),check('A is checked and B'),check('A'),check('B'),
    check('C 和 D'),check('Last',true)])
  assert.equal((await app.run('Click Layout and verify A is checked and B is checked')).status,'blocked')
  assert.deepEqual(app.issues,['ambiguous'])
  assert.deepEqual(app.questions,[])
  app.onWrite=()=>{
    app.controls[1].checked=true
    app.controls[4].checked=true
  }
  const result=await app.run('必须点击「Layout」并核验「A is checked and B」已勾选和「C 和 D」已勾选且「Last」已勾选')
  assert.equal(result.status,'done')
  assert.deepEqual(app.writes,['Layout'])
  assert.deepEqual(app.effects[0].indicators,{total:3,before:1,after:3})
  assert.match(app.questions[0].detail,/"A is checked and B" = true AND "C 和 D" = true AND "Last" = true/)
})

test('button outcomes: explicit region commands also respect the mandatory press policy', async t=>{
  const status=region('text','State',['Closed'])
  const app=await replay(t,[button('Show')],[status])
  const task='Must click Show and verify State equals "Open"'
  app.onWrite=()=>{status.items=['Open']}
  assert.equal((await app.run(task)).status,'done')
  assert.equal((await app.run(task)).status,'blocked')
  assert.deepEqual(app.issues,['already-satisfied'])
  assert.deepEqual(app.writes,['Show'])
})

test('HandBrake R2 F1–F3: plain input accepts an empty field once and refuses overwrite', async t=>{
  const app=await replay(t,[field('Output filename')])
  const fill='Type "sample" into Output filename'
  assert.equal((await app.run(fill)).verified,1)
  assert.equal((await app.run(fill)).dispatched,0)
  assert.equal((await app.run('Type "different" into Output filename')).status,'blocked')
  assert.deepEqual(app.writes,['Output filename'])
  assert.equal(app.controls[0].value,'sample')
})

const editor=()=>[button('Split Editor'),button('Inspector')]
const inspect='Click Inspector and verify Sidebar equals "Open"'
test('CotEditor 7.2.1 R2 C1–C3: two exposed buttons provide no outcome on their own', async t=>{
  const app=await replay(t,editor())
  for (const goal of ['Click Inspector','Click Split Editor','Type "sample" into Editor'])
    assert.equal((await app.run(goal)).status,'blocked')
  assert.deepEqual(app.issues,['indicator','indicator','missing'])
  assert.deepEqual(app.writes,[])
})

test('CotEditor synthetic sidebar: the named text must change, not unrelated content', async t=>{
  for (const [changed,verdict] of [['Sidebar','success'],['Status','unknown'],['none','ineffective']]) {
    const sidebar=region('text','Sidebar',['Closed'])
    const other={...region('text','Status',['Closed']),ref:'region2'}
    const app=await replay(t,editor(),[sidebar,other])
    app.onWrite=()=>{
      if (changed==='Sidebar') sidebar.items=['Open']
      if (changed==='Status') other.items=['Open']
    }
    const r=await app.run(inspect)
    assert.equal(r.status,changed==='Sidebar'?'done':'unverified',changed)
    assert.deepEqual(app.writes,['Inspector'])
    assert.equal(app.effects.at(-1).verdict,verdict,changed)
  }
})

test('CotEditor synthetic table: a matching row is insufficient without its selection', async t=>{
  for (const selected of [true,false]) {
    const table=region('table','Sections',['Layers','Details'])
    table.selected=[0]
    const app=await replay(t,editor(),[table],[{action:'press',label:'Inspector',
      result:{role:'table',label:'Sections',test:'selected',value:'Details'}}])
    app.onWrite=()=>{if (selected) table.selected=[1]}
    const r=await app.run('Show details')
    assert.equal(r.status,selected?'done':'unverified')
    assert.equal(r.verified,Number(selected))
    assert.deepEqual(app.writes,['Inspector'])
  }
})

// Godot 4.7.2 R2 exposed these labels via AX, not via the old driver.
// Project names and list responses below are synthetic counterfactuals.
const filter='Filter Projects by "FD-QA-27" in Filter Projects'
const sequence=filter+', then uncheck Projects'
const items=['FD-QA-27','private-other']
function projectManager(t,actions) {
  return replay(t,[field('Filter Projects'),check('Projects',true),button('Import')],
    [region('list','Projects',[...items])],actions)
}

test('Godot replay: value-only and shorter wrong lists must stop dependent actions', async t=>{
  for (const next of [items,['private-other']]) {
    const app=await projectManager(t)
    app.onWrite=()=>{app.regions[0].items=[...next]}
    const r=await app.run(sequence)
    assert.deepEqual([r.status,r.verified],['unverified',0])
    assert.deepEqual(app.writes,['Filter Projects'])
    assert.equal(app.controls[0].value,'FD-QA-27')
    assert.equal(app.controls[1].checked,true)
    assert.equal(app.effects.at(-1).verdict,'partial')
    assert.equal(app.effects.at(-1).change.removed,items.length-next.length)
    assert.equal(app.questions.length,1)
  }
})

test('Godot replay: direct and delayed filtering release the second step only after proof', async t=>{
  for (const delay of [0,1]) {
    const app=await projectManager(t)
    let reads=0
    app.beforeRead=()=>{
      if (app.writes.length===1 && ++reads>delay) app.regions[0].items=['FD-QA-27']
    }
    const r=await app.run(sequence)
    assert.deepEqual([r.status,r.verified],['done',2])
    assert.deepEqual(app.writes,['Filter Projects','Projects'])
    assert.ok(reads>=delay+2)
    const [first]=app.effects
    assert.equal(first.verdict,'success')
    assert.ok(first.reads>=delay+2)
    assert.deepEqual([first.change.added,first.change.removed],[0,1])
    assert.deepEqual(app.questions.map(q=>q.kind),['action','action','done'])
    assert.match(app.questions[0].detail,/FD-QA-27/)
    assert.match(app.questions[0].detail,/list "Projects"/)
    assert.match(app.questions[1].detail,/Uncheck Projects/)
  }
})

test('Godot replay: a transient match, rollback or recreated first control stops the sequence', async t=>{
  const actions=[
    {action:'fill',label:'Filter Projects',value:items[0],
      result:{role:'list',label:'Projects',test:'filter',value:items[0]}},
    {action:'check',label:'Projects',checked:false},
  ]
  for (const rollback of ['during-readback','during-approval','new-ref','fixed-new-ref']) {
    const app=await projectManager(t,rollback==='fixed-new-ref'?actions:undefined)
    let reads=0
    app.beforeRead=()=>{
      if (app.writes.length===1) {
        if (++reads===1) app.regions[0].items=['FD-QA-27']
        if (reads===2 && rollback==='during-readback') app.regions[0].items=[...items]
      }
    }
    app.decision=q=>{
      if (q.step===2 && rollback==='during-approval') app.regions[0].items=[...items]
      if (q.step===2 && rollback.endsWith('new-ref')) app.controls[0].ref='replacement'
    }
    const r=await app.run(sequence)
    assert.deepEqual(app.writes,['Filter Projects'],rollback)
    if (rollback==='during-readback') {
      assert.equal(r.status,'unverified')
      assert.equal(app.effects.at(-1).verdict,'unknown')
    } else {
      assert.equal(r.verified,1)
      assert.equal(r.status,'stale')
    }
  }
})

test('Godot replay: denied, mismatched or obsolete approvals cannot write to a changed list', async t=>{
  for (const mode of ['refused','wrong-id','replacement','new-items']) {
    const app=await projectManager(t)
    app.decision=q=>{
      if (mode==='replacement') app.regions[0].ref='fresh'
      if (mode==='new-items') app.regions[0].items.push('new project')
      return {id:mode==='wrong-id'?'other':q.id,outcome:mode==='refused'?'rejected':'allowed-once'}
    }
    const r=await app.run(filter)
    assert.equal(r.status,mode==='refused'||mode==='wrong-id'?'denied':'stale',mode)
    assert.equal(app.questions.length,1)
    assert.deepEqual(app.writes,[])
    assert.deepEqual(app.effects,[])
  }
})

test('Godot replay: an initial field match only counts if the complete named list agrees', async t=>{
  for (const situation of ['satisfied','unfiltered','missing','partial','duplicate']) {
    const app=await projectManager(t)
    app.controls[0].value='FD-QA-27'
    const list=app.regions[0]
    if (situation!=='unfiltered') list.items=['FD-QA-27']
    if (situation==='missing') app.regions.pop()
    if (situation==='partial') list.complete=false
    if (situation==='duplicate') app.regions.push({...list,ref:'another'})
    const r=await app.run(filter)
    assert.equal(r.status,situation==='satisfied'?'done':'blocked',situation)
    assert.deepEqual(app.writes,[])
    assert.deepEqual(app.effects,[])
  }
})

test('Godot replay: losing the list during the final question invalidates completion', async t=>{
  const app=await projectManager(t)
  app.onWrite=()=>{app.regions[0].items=['FD-QA-27']}
  app.decision=q=>{
    if (q.kind==='done') app.regions[0].items=[...items]
  }
  const r=await app.run(filter)
  assert.notEqual(r.status,'done')
  assert.equal(r.verified,1)
  assert.deepEqual(app.questions.map(q=>q.kind),['action','done'])
  assert.deepEqual(app.writes,['Filter Projects'])
})

test('Godot replay: only an explicit, unique unnamed list can satisfy an anonymous binding', async t=>{
  const result={role:'list',label:'',test:'filter',value:'FD-QA-27'}
  for (const mode of ['single','named','multiple','mixed']) {
    const list=region('list',mode==='named'?'Projects':'',[...items])
    const regions=[list]
    if (mode==='multiple'||mode==='mixed') regions.push({...list,ref:'nextList',label:mode==='mixed'?'Projects':''})
    const app=await replay(t,[field('Filter Projects')],regions,[
      {action:'fill',label:'Filter Projects',value:result.value,result},
    ])
    app.onWrite=()=>{list.items=['FD-QA-27']}
    const r=await app.run('Filter the unnamed list')
    const unique=mode==='single'
    assert.equal(r.status==='done',unique,mode)
    assert.deepEqual(app.writes,unique?['Filter Projects']:[],mode)
    assert.equal(r.verified,Number(unique))
  }
})
