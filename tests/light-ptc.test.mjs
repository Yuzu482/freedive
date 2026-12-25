import { test } from 'node:test'
import assert from 'node:assert/strict'
import { registerHooks } from 'node:module'
const base = new URL('../src/host/', import.meta.url).href
const hooks = registerHooks({
  resolve(spec, ctx, next) {
    if (ctx.parentURL?.startsWith(base) && spec.startsWith('./') && spec.endsWith('.js'))
      return next(spec.slice(0, -3) + '.ts', ctx)
    return next(spec, ctx)
  },
})
const { ControlTask, parseCommand, parseInstruction, readName } = await import('../src/host/light-commands.ts')
const { installLightPtc } = await import('../src/host/light-ptc.ts')
const { PtcVisual } = await import("../src/host/ptc-visual.ts")
const { Lookahead } = await import('../src/host/lookahead.ts')
const { StreamExecution } = await import('../src/host/stream-execution.ts')
const { PlanStream } = await import('../src/host/plan-stream.ts')
const { DesktopTask, listApps, listWindows, frontWindow, takePreview, previewLifetimeMs } = await import("../src/host/desktop-task.ts")
hooks.deregister()

const window = { pid: 40, window_id: 17 }
const task = (allow = () => true) => new ControlTask(window, { task: 'Notes 和 Format', allow })
function snapshot(value = '0', token = 'private', extra = {}) {
  return { ...window, snapshot_id: token, tree_markdown: 'window', elements: [
    { element_index: 1, label: 'Notes', role: 'AXCheckBox', enabled: true, value, element_token: token, ...extra },
    { element_index: 2, label: 'Review', role: 'AXButton', element_token: 'hidden' },
  ] }
}
function observe(t, s = snapshot()) {
  const g = t.run({op:'observe'})
  assert.equal(g.next().value.name, readName)
  const view = g.next(s).value.view
  return {ref:view.rows[0]?.ref,rev:view.rev}
}

test('one literal call only, strict vocabulary and bounded parameters', () => {
  for (const code of [
    'await fd({"op":"observe"}); await fd({"op":"stop"})',
    'await fd({"op":"stop","op":"observe"})', 'await fd({"op":"observe","pid":4})',
    'await fd({"op":"observe","__proto__":{}})', 'await fd({"op":"wait","label":x})',
    'await fd({"op":"scroll","ref":"c0000000000000000","rev":1,"direction":"up","amount":6})',
  ]) assert.throws(() => parseCommand(code))
  assert.deepEqual(parseCommand('await fd({ "op": "find", "label": "Go now" });'), {op:'find',label:'Go now'})
})

test('old and foreign references never reach a new dispatch', () => {
  const a=task(), b=task()
  const old=observe(a)
  observe(b)
  assert.throws(()=>b.run({op:'click',...old}).next(), /foreign/)
  observe(a)
  assert.throws(()=>a.run({op:'click',...old}).next(), /stale/)
  a.run({op:'stop'}).next()
  assert.throws(()=>observe(a), /stopped/)
})

test('preflight refreshes the token, verifies once and retains changes', () => {
  const t=task()
  const g=t.run({op:'ensure',...observe(t),checked:true})
  assert.equal(g.next().value.name,readName)
  assert.equal(g.next(snapshot('0','fresh')).value.args.element_token,'fresh')
  assert.equal(g.next().value.name,readName)
  const result=g.next(snapshot('1','after')).value
  assert.equal(result.status,'verified')
  assert.equal(result.view.rows.length,1)
  assert.ok(result.view.rows[0].protected)
  assert.ok(result.view.changes.includes('state-changed'))
  assert.doesNotMatch(JSON.stringify(result), /private|fresh|after|Review|element_token/)
})

test('deny changed, ambiguous, disabled or unapproved targets and preserve overlay', () => {
  for (const s of [snapshot('1'),snapshot('0','x',{enabled:false}),snapshot('0','x',{parent_index:7}),
    snapshot('0','x',{subrole:'AXSecureTextField'}), snapshot('0','x',{label:'other'})]) {
    const t=task(), g=t.run({op:'ensure',...observe(t),checked:true})
    g.next()
    assert.equal(g.next(s).value.status,'target-changed')
  }
  const t=task(()=>false), g=t.run({op:'click',...observe(t)})
  g.next()
  assert.throws(()=>g.next(snapshot()),/outside-grant/)
  const dup=snapshot()
  dup.elements.push({...dup.elements[0],element_index:8})
  assert.equal(observe(task(),dup).ref,undefined)
  const overlay=snapshot()
  overlay.elements.push({element_index:9,role:'AXSheet',label:'Dialog'})
  const h=task().run({op:'observe'})
  h.next()
  const {view}=h.next(overlay).value
  assert.ok(view.blocked && view.rows.some(r=>r.protected) && view.rows.every(r=>!r.ref))
})

test('find, bounded wait, assert and idempotent ensure', () => {
  const t=task()
  const find=t.run({op:'find',label:'Notes'})
  find.next()
  assert.equal(find.next(snapshot()).value.view.rows[0].label,'Notes')
  const wait=t.run({op:'wait',label:'Notes',checked:true})
  wait.next()
  for(let i=0;i<2;i++)assert.equal(wait.next(snapshot()).value.name,readName)
  assert.equal(wait.next(snapshot()).value.status,'not-matched')
  for(const op of ['assert','ensure']){
    const g=t.run({op,...observe(t),checked:false})
    g.next()
    assert.equal(g.next(snapshot()).value.status,'verified')
  }
})

test('write mapping never releases native identifiers to the final view', () => {
  for(const [cmd,name] of [[{op:'click'},'click'],[{op:'focus'},'click'],[{op:'type',text:'abc'},'type_text'],
    [{op:'key',key:'tab'},'press_key'],[{op:'scroll',amount:1,direction:'up'},'scroll']]){
    const t=task(), s=snapshot('private','x',{role:'AXTextField'})
    const g=t.run(parseCommand('await fd('+JSON.stringify({...cmd,...observe(t,s)})+')'))
    g.next()
    assert.equal(g.next(s).value.name,'cua_driver_native__'+name)
    g.next()
    const result=g.next(s).value
    assert.equal(result.status,'delivered-unverified')
    assert.doesNotMatch(JSON.stringify(result),/element_token|private/)
  }
})

function host(visual,planning,desktopPolicy,taskText='Notes',grants={}){
  const hooks={}, tools={getAll:()=>[root],get:()=>root,
    register:t=>{tools.step=t},guard:f=>{tools.check=f}}
  const root={name:'run_code'}, agent={session:{}}
  const fd=installLightPtc({ptcRuntime:{registerEnvironmentInitializer:()=>()=>{}},
    tools,computerUse:{providerName:'cua-driver-native'},on:(k,f)=>{hooks[k]=f},effect:()=>{}})
  const emit=(type,data)=>hooks['session/event'](agent.session,{type,data})
  if(desktopPolicy)fd.bindDesktop(agent,desktopPolicy,()=>({task:taskText,dynamic:{},allow:()=>true,...grants}))
  else fd.bind(agent,window,()=>({task:planning?'Notes Review':'Notes',allow:()=>true,visual,planning}))
  const message={source:{kind:'user'},content:[{type:'text',text:taskText}]}
  emit('user/message',message)
  let n=0, current
  const start=async(cmd,expected='allow')=>{
    current={name:'run_code',agent,definition:root,token:{},callId:String(++n),signal:new AbortController().signal,
      toolStep:{agent,declares:d=>d===root},arguments:{code:typeof cmd==='string'?cmd:'await fd('+JSON.stringify(cmd)+')'}}
    assert.equal((await gate(current)).kind,expected)
  }
  const gate=e=>hooks['tools/pre-execute'](e,async()=>({kind:'allow'}))
  const child=(name,args)=>({name,arguments:args,definition:{name},agent,signal:current.signal,callId:String(++n),
    schema:{name},parent:{token:current.token},rootCallId:current.callId,token:{},toolStep:current.toolStep})
  const finish=(e,r)=>hooks['tools/result'](e,r)
  let conclusions=0
  async function step(){
    const c=child('freedive_step',{})
    c.concludeTurn=()=>{conclusions++}
    assert.equal((await gate(c)).kind,'allow')
    assert.equal(tools.check(c),undefined)
    return JSON.parse(await tools.step.execute({},c)).value
  }
  async function read(state=snapshot()){
    const {name,args}=await step()
    const c=child(name,args)
    assert.equal((await gate(c)).kind,'allow')
    assert.equal(tools.check(c),undefined)
    finish(c,{value:{structuredContent:state}})
  }
  async function request(){
    await start({op:'observe'})
    await read()
    const {view}=await step()
    finish(current,{})
    await start({op:'ensure',ref:view.rows[0].ref,rev:view.rev,checked:true})
    await read()
    const {name,args}=await step()
    const c=child(name,args)
    assert.equal((await gate(c)).kind,'ask')
    emit('approval/asked',{toolName:c.name,callId:c.callId,id:'ask'})
    return c
  }
  return {fd,agent,request,emit,tools,message,finish,read,child,gate,step,start,done:()=>finish(current,{}),
    execute:hooks['tools/execute'],conclusions:()=>conclusions}
}

test('approval is bound to the active child and one agent/window',async()=>{
  const {fd,agent,request,emit,tools}=host()
  assert.throws(()=>fd.bind({},window,()=>{}),/already-bound/)
  const c=await request()
  emit('approval/decided',{id:'wrong',outcome:'allowed-once'})
  assert.ok(tools.check(c))
  emit('approval/decided',{id:'ask',outcome:'allowed-once'})
  assert.equal(tools.check(c),undefined)
  assert.equal(tools.check(c),'expired-or-unapproved')
  fd.stop(agent)
  assert.ok(tools.check(c))
})

test('inbox invalidates before next user/message even if approval arrives late',async()=>{
  const {request,emit,tools,message}=host()
  const c=await request()
  emit('agent/inbox/spliced',{inserted:[message]})
  emit('approval/decided',{id:'ask',outcome:'allowed-once'})
  assert.equal(tools.check(c),'expired-task')
  emit('user/message',message)
  assert.equal(tools.check(c),'expired-task')
})

test('refusal, cancellation and an unbound identity cannot authorize a click', async () => {
  for (const outcome of ['rejected','cancelled']) {
    const {request,emit,tools}=host()
    const c=await request()
    emit('approval/decided',{id:'ask',outcome})
    assert.equal(tools.check(c),'expired-or-unapproved')
    assert.equal(tools.check({...c,agent:{session:c.agent.session}}),'unbound-agent')
  }
})

test('reject a mismatched window and stop a pending refresh before writing', () => {
  const t=task()
  assert.throws(()=>observe(t,{...snapshot(),window_id:111}), /invalid-observation/)
  const g=t.run({op:'ensure',...observe(t),checked:true})
  g.next()
  t.stop()
  assert.throws(()=>g.next(snapshot()),/invalid-observation/)
})

test('a callback returning a promise does not grant a synchronous authorization', () => {
  const t=task(async()=>true)
  const g=t.run({op:'ensure',...observe(t),checked:true})
  g.next()
  assert.throws(()=>g.next(snapshot()),/outside-grant/)
})

test('checkbox selection and availability remain independent', () => {
  for (const enabled of [true, false, undefined]) {
    const g = task().run({op:'observe'})
    g.next()
    const row = g.next(snapshot('0','x',{enabled})).value.view.rows[0]
    assert.equal(row.checked,false)
    assert.equal(row.enabled,enabled ?? null)
    if (enabled === false) assert.equal(row.ref,undefined)
  }
})

test('type verifies exact AX value only on the same field without returning the value', () => {
  for (const [value, change, status] of [
    ['sample', {}, 'verified'], ['sample ', {}, 'delivered-unverified'],
    [undefined, {}, 'delivered-unverified'], ['sample', {parent_index:9}, 'delivered-unverified'],
  ]) {
    const t=task(), field={role:'AXTextField'}
    const before=snapshot('', 't', field)
    const g=t.run({op:'type',text:'sample',...observe(t,before)})
    g.next()
    assert.match(g.next(before).value.name,/__type_text$/)
    g.next()
    const result=g.next(snapshot(value,'u',{...field,value,...change})).value
    assert.equal(result.status,status)
    assert.doesNotMatch(JSON.stringify(result),/sample/)
  }
})

test('sheet requires opt-in, direct parent, enabled unique target and click only', () => {
  const sheet={element_index:3,role:'AXSheet',label:'Review sheet'}
  const back={element_index:4,parent_index:3,role:'AXButton',label:'Back',enabled:true,element_token:'t'}
  const extra={...back,element_index:5,element_token:'u'}
  const make=(sheetButtons)=>new ControlTask(window,{task:'Back Notes Review',sheetButtons,allow:()=>true})
  function read(t, ...rows) {
    const s=snapshot()
    s.elements.push(sheet,back,...rows)
    const g=t.run({op:'observe'})
    g.next()
    const v=g.next(s).value.view
    assert.equal(v.blocked,true)
    return {s,v,labels:v.rows.filter(r=>r.ref).map(r=>r.label)}
  }
  assert.deepEqual(read(make()).labels,[])
  for (const row of [extra,{...sheet,element_index:5},{role:'AXDialog',element_index:5}])
    assert.deepEqual(read(make(['Back']),row).labels,[])
  for (const op of ['key','scroll','click']) {
    const allow=['Back'], t=make(allow)
    allow.length=0
    const {s,v,labels}=read(t)
    assert.deepEqual(labels,['Back'])
    assert.equal(v.sheetClickOnly,true)
    const g=t.run({op,rev:v.rev,ref:v.rows.find(r=>r.ref).ref})
    g.next()
    if(op==='click') assert.match(g.next(s).value.name,/__click$/)
    else assert.throws(()=>g.next(s),/sheet-click-only/)
  }
  for (const change of [{enabled:false},{parent_index:1},{enabled:undefined}]) {
    const t=make(['Back'])
    const {s,v}=read(t)
    const g=t.run({op:'click',ref:v.rows.find(r=>r.ref).ref,rev:v.rev})
    g.next()
    s.elements[3]={...back,...change}
    assert.equal(g.next(s).value.status,'target-changed')
  }
})

test('visual side channel tracks AX revisions without exposing pixels or issuing refs', () => {
  let push, stopped=0, valid=true
  const events=[]
  const visual=new PtcVisual({onUpdate:s=>events.push(s)},(target,fps,live,_,ended)=>{
    assert.deepEqual(target,window)
    assert.equal(fps,30)
    return {subscribe:fn=>{push=fn},stop(){ stopped++; ended() }}
  })
  const frame=(seq,byte)=>push({seq,width:32,height:32,full:seq===1,
    tiles:[{x:0,y:0,w:32,h:32,data:Buffer.alloc(4096,byte).toString('base64')}]})
  const observeAx=(rev,sheet)=>visual.observe(window,rev,sheet,()=>valid)
  observeAx(1,false)
  frame(1,0)
  assert.equal(visual.read().event,'baseline')
  observeAx(2,false)
  visual.write('click')
  frame(2,1)
  assert.equal(visual.read().event,'ax')
  frame(3,255)
  const s=visual.read()
  assert.ok(Object.isFrozen(s) && Object.isFrozen(s.bounds) && Object.isFrozen(s.peak))
  assert.equal(s.axRevision,2)
  assert.equal(s.phase,'writing')
  assert.equal(s.hint,'possible-open')
  assert.equal(s.sheet,false)
  assert.equal(s.needsReview,true)
  assert.doesNotMatch(JSON.stringify(s),/ref|token|data|tiles/)
  visual.receipt()
  frame(4,0)
  assert.equal(visual.read().phase,'verifying')
  observeAx(3,true)
  assert.equal(visual.read().hint,undefined)
  assert.equal(visual.read().needsReview,false)
  frame(5,255)
  assert.equal(visual.read().hint,'possible-close')
  valid=false
  frame(6,0)
  assert.equal(visual.read().seq,5)
  visual.stop()
  valid=true
  frame(7,255)
  assert.equal(stopped,1)
  assert.equal(visual.read(),undefined)
  assert.equal(events.at(-1).seq,5)
})

test('visual failure and subscriber exceptions leave AX task usable', () => {
  const v=new PtcVisual({onUpdate(){throw Error('reader')}},()=>{throw Error('offline')})
  v.observe(window,1,false,()=>true)
  assert.equal(v.read().event,'unavailable')
  assert.ok(v.read().needsReview)
  v.stop()
  const t=task(), g=t.run({op:'ensure',...observe(t),checked:true})
  g.next()
  g.next(snapshot())
  assert.equal(t.observationRevision,2)
  g.next()
  assert.equal(g.next(snapshot('1')).value.status,'verified')
  assert.equal(t.observationRevision,3)
})

test('a sheet hint during approval blocks dispatch and steering disposes the stream',async t=>{
  let push, ended=0
  const observe=PtcVisual.prototype.observe
  t.mock.method(PtcVisual.prototype,'observe',function(...args){
    this.startStream=(_target,_fps,_live,_changed,end)=>({
      subscribe(fn){ push=fn },
      stop(){ ended++; end() },
    })
    return observe.apply(this,args)
  })
  const {fd,agent,request,emit,tools}=host({})
  const child=await request()
  const frame=(seq,value)=>push({seq,width:2,height:2,full:seq===1,
    tiles:[{x:0,y:0,w:2,h:2,data:Buffer.alloc(16,value).toString('base64')}]})
  frame(1,0)
  frame(2,255)
  assert.equal(fd.visual(agent).hint,'possible-open')
  assert.equal(fd.visual({session:agent.session}),undefined)
  emit('approval/decided',{id:'ask',outcome:'allowed-once'})
  assert.equal(tools.check(child),'visual-change-during-approval')
  emit('agent/inbox/spliced',{inserted:[{source:{kind:'user'}}]})
  assert.equal(ended,1)
  frame(3,0)
  assert.equal(fd.visual(agent),undefined)
  assert.equal(tools.check(child),'expired-task')
})

const choices=[
  {label:'Back',role:'AXButton',op:'click',sheet:true},
  {label:'Review',role:'AXButton',op:'click',sheet:false},
  {label:'Test field',role:'AXTextField',op:'type',text:'private-input',sheet:false},
]
const visualDelta={phase:'writing',event:'delta',needsReview:true,axRevision:2,seq:7,pixels:44,sheet:false}
const firstAction={op:'ensure',role:'AXCheckBox',label:'Notes'}
function predict(think, events=[]) {
  const p=new Lookahead({choices,goal:'Notes Test field Review Back',think,graceMs:100,
    onEvent:(...x)=>events.push(x)})
  p.arm(firstAction,2)
  return p
}

test('one speculative plan consumes a matching delta, no text payload, every step needs new AX evidence',async()=>{
  let calls=0
  const p=predict(async prompt=>{
    calls++
    assert.doesNotMatch(prompt,/private-input|element_token|ref":/)
    assert.match(prompt,/"pixels":44/)
    return '321'
  })
  for(const change of [{phase:'idle'},{axRevision:1},{event:'baseline'}])p.update({...visualDelta,...change})
  await Promise.resolve()
  assert.equal(calls,0)
  p.update(visualDelta)
  p.update(visualDelta)
  await p.settle()
  assert.equal(calls,1)
  const t=new ControlTask(window,{task:'Test field Review Back',allow:()=>true,sheetButtons:['Back']})
  const s=snapshot('', 'native',{role:'AXTextField',label:'Test field'})
  s.elements[1].enabled=true
  observe(t,s)
  observe(t,s)
  observe(t,s)
  const input=p.take(3,true,c=>t.resolveChoice(c))
  assert.equal(input.text,'private-input')
  assert.equal(input.rev,3)
  p.arm(choices[2],4)
  observe(t,s)
  observe(t,s)
  const click=p.take(5,true,c=>t.resolveChoice(c))
  assert.equal(click.rev,5)
  assert.notEqual(input.ref,click.ref)
  p.arm(choices[1],6)
  assert.equal(p.take(7,false,()=>assert.fail('unconfirmed transition')),undefined)
  assert.equal(p.take(7,true,()=>assert.fail('discarded suffix')),undefined)
})

test('late, repeated, unknown and stale proposals cannot issue a command',async()=>{
  for (const code of ['332','0','1,2','4','1234','321']) {
    const p=predict(async()=>code)
    p.update(visualDelta)
    await p.settle()
    assert.equal(p.take(code==='321'?4:3,true,()=>assert.fail(code)),undefined)
  }
  let signal, resolve
  const p=predict((_,s)=>new Promise(done=>{signal=s;resolve=done}))
  p.update(visualDelta)
  await Promise.resolve()
  const waiting=p.settle()
  p.stop()
  assert.equal(signal.aborted,true)
  resolve('321')
  await waiting
  assert.equal(p.take(3,true,()=>assert.fail('cancelled')),undefined)
})

test('planned controls must have explicit enabled state, correct layer and unique live ref',()=>{
  const t=new ControlTask(window,{task:'Review',allow:()=>true})
  const s=snapshot()
  observe(t,s)
  assert.equal(t.resolveChoice(choices[1]),undefined)
  s.elements[1].enabled=true
  observe(t,s)
  assert.equal(t.resolveChoice({...choices[1],sheet:true}),undefined)
  assert.equal(t.resolveChoice(choices[1]).op,'click')
  s.elements.push({...s.elements[1],element_index:7})
  observe(t,s)
  assert.equal(t.resolveChoice(choices[1]),undefined)
})

test('declining the second write in a planned root terminates the remaining suffix',async t=>{
  let push, stopped=false
  const observe=PtcVisual.prototype.observe
  t.mock.method(PtcVisual.prototype,'observe',function(...args){
    this.startStream=(_target,_fps,_live,_changed,end)=>({
      subscribe(fn){ push=fn },
      stop(){ stopped=true; end() },
    })
    return observe.apply(this,args)
  })
  const h=host({}, {choices,goal:'Notes Review Back',think:async()=> '21',graceMs:100})
  const first=await h.request()
  h.emit('approval/decided',{id:'ask',outcome:'allowed-once'})
  assert.equal(h.tools.check(first),undefined)
  for(const seq of [1,2])push({seq,width:2,height:2,full:seq===1,
    tiles:[{x:0,y:0,w:2,h:2,data:Buffer.alloc(16,seq*32).toString('base64')}]})
  h.finish(first,{})
  const post=snapshot('1')
  post.elements[1].enabled=true
  await h.read(post)
  const fresh=structuredClone(post)
  fresh.elements[1].element_token='current-review-token'
  await h.read(fresh)
  const {name,args}=await h.step()
  assert.equal(args.element_token,'current-review-token')
  const second=h.child(name,args)
  assert.equal((await h.gate(second)).kind,'ask')
  assert.equal(h.tools.check(second),'expired-or-unapproved')
  h.emit('approval/asked',{toolName:name,callId:second.callId,id:'ask2'})
  h.emit('approval/decided',{id:'ask2',outcome:'rejected'})
  assert.equal(h.tools.check(second),'expired-or-unapproved')
  h.finish(second,{isError:true})
  assert.ok(stopped)
  assert.equal((await h.gate(h.child('freedive_step',{}))).kind,'deny')
})

test('line plans only enter lookahead after successful completion and cannot revive a miss',async()=>{
  for (const early of [true,false]) {
    const {promise,resolve}=Promise.withResolvers()
    const events=[]
    const p=new Lookahead({choices,goal:'Notes Test field Review Back',format:'lines',graceMs:100,
      think:(_prompt,_signal,format,count)=>{events.push([format,count]);return promise},
      onEvent:event=>events.push(event)})
    p.arm(firstAction,2)
    p.update(visualDelta)
    await Promise.resolve()
    assert.deepEqual(events,['start',['lines',3]])
    if(early) assert.equal(p.take(3,true,()=>assert.fail('premature command')),undefined)
    resolve('1:3\n2:2\n3:1')
    await promise
    await new Promise(done=>setImmediate(done))
    assert.equal(p.take(3,true,c=>c)?.label,early?undefined:'Test field')
    assert.deepEqual(events.slice(2),early?['miss']:['ready','accepted'])
    p.stop()
  }
})

function dynamicTask(options={},allow=()=>true) {
  return new ControlTask(window,{task:'选中通知，主题填 Luna42',dynamic:{allowSheetButtons:false,...options},allow})
}
function scene(value='',checked='0',token='a'){
  const s=snapshot(checked,token,{label:'Alerts'})
  s.elements.push({element_index:3,role:'AXTextField',enabled:true,label:'Title',value,element_token:'field'})
  return s
}
function discover(task,s=scene()){
  const run=task.execute({op:'observe'})
  assert.equal(run.next().value.name,readName)
  const {view}=run.next(s).value
  return Object.fromEntries(view.rows.filter(r=>r.ref).map(r=>[r.label,r.ref]))
}
function proposal({Title,Alerts}){
  return {op:'plan',rev:1,steps:[{op:'type',text:'Luna42',ref:Title},{op:'ensure',ref:Alerts,checked:true}]}
}

test('dynamic grammar rejects duplicate refs, extra arguments, trailing clicks and legacy plans',()=>{
  const r={Title:'c0011223344556677',Alerts:'c1111223344556677'}
  const p=proposal(r)
  const code=x=>'await fd('+JSON.stringify(x)+')'
  assert.deepEqual(parseInstruction(code(p)),p)
  assert.throws(()=>parseCommand(code(p)))
  assert.throws(()=>task().execute(p).next(),/dynamic-mode-required/)
  assert.throws(()=>dynamicTask().execute({op:'click',ref:r.Title,rev:1}).next(),/dynamic-plan-required/)
  for(const steps of [[],[p.steps[0],p.steps[0]],[{op:'click',ref:r.Title},p.steps[1]],
     [{...p.steps[0],pid:5}],[{...p.steps[1],checked:'true'}],[{op:'type',text:'\n',ref:r.Title}],
     [p.steps[0],p.steps[1],p.steps[0],p.steps[1]]])
    assert.throws(()=>parseInstruction(code({...p,steps})))
})

test('live candidates exclude unknown values by default, disabled, duplicate and secure rows',()=>{
  const s=scene()
  delete s.elements[2].value
  assert.deepEqual(Object.keys(discover(dynamicTask(),s)),['Alerts'])
  assert.ok(discover(dynamicTask({allowUnknownTextValue:true}),s).Title)
  s.elements[2].subrole='AXSecureTextField'
  s.elements.push({...s.elements[0],element_index:9})
  assert.deepEqual(discover(dynamicTask({allowUnknownTextValue:true}),s),{})
  assert.equal(discover(dynamicTask(),scene('existing')).Title,undefined)
})

test('dynamic plans validate the whole proposal before writing, then use fresh native tokens',()=>{
  const issued=[]
  const t=dynamicTask({},(cmd,row)=>{issued.push([cmd.rev,row.label]);return true})
  const p=proposal(discover(t))
  assert.throws(()=>t.execute({...p,rev:2}).next(),/expired/)
  assert.throws(()=>t.execute({...p,steps:[{...p.steps[0],text:'fabricated'}]}).next(),/text-outside-task/)
  assert.throws(()=>t.execute({...p,steps:[p.steps[0],{...p.steps[1],ref:'c0000000000000000'}]}).next(),/invalid-candidate/)
  assert.deepEqual(issued,[])
  const g=t.execute(p)
  assert.equal(g.next().value.name,readName)
  assert.equal(g.next(scene()).value.args.text,'Luna42')
  assert.equal(g.next().value.name,readName)
  assert.equal(g.next(scene('Luna42')).value.name,readName)
  assert.equal(g.next(scene('Luna42','0','fresh-token')).value.args.element_token,'fresh-token')
  assert.equal(g.next().value.name,readName)
  const result=g.next(scene('Luna42','1')).value
  assert.deepEqual(result.progress.map(a=>[a.label,a.status,a.revision]),[['Title','verified',3],['Alerts','verified',5]])
  assert.deepEqual(issued,[[1,'Title'],[3,'Alerts']])
  assert.doesNotMatch(JSON.stringify(result),/Luna42|fresh-token|element_token/)
  assert.throws(()=>t.execute(p).next(),/expired/)
})

test('dynamic continuation drops stale tail on sheet, target drift, failed readback or host refusal',()=>{
  for(const mode of ['sheet','changed','mismatch','deny']){
    let calls=0
    const t=dynamicTask({allowSheetButtons:true},()=>++calls===1 || mode!=='deny')
    const g=t.execute(proposal(discover(t)))
    g.next();g.next(scene());g.next()
    const s=scene(mode==='mismatch'?'different':'Luna42',mode==='changed'?'1':'0')
    if(mode==='sheet')s.elements.push({element_index:4,role:'AXSheet',label:'Modal'},
      {element_index:5,parent_index:4,role:'AXButton',enabled:true,label:'Return',element_token:'r'})
    const r=g.next(s)
    if(mode==='deny') {assert.throws(()=>g.next(s),/outside-grant/);continue}
    assert.ok(r.done)
    assert.equal(calls,1)
    assert.equal(r.value.status,mode==='changed'?'target-changed':'delivered-unverified')
    if(mode==='sheet')assert.deepEqual(r.value.view.rows.filter(x=>x.ref).map(x=>x.label),['Return'])
  }
})

test('dynamic task snapshots survive partial rejection, never share native refs or mutable state',()=>{
  const states=[]
  const t=dynamicTask({onState(s){
    states.push(structuredClone(s))
    s.remaining.length=0
    if(s.progress.length)s.progress[0].status='tampered'
    if(s.phase==='planned')throw Error('observer offline')
  }})
  const g=t.execute(proposal(discover(t)))
  g.next()
  g.next(scene())
  g.next()
  const filled=scene('Luna42')
  g.next(filled)
  g.next(filled)
  t.rejected()
  t.stop()
  assert.deepEqual(states.map(s=>[s.phase,s.revision,s.remaining.length,s.progress.length]),[
    ['observed',1,0,0],['planned',1,2,0],['progress',3,1,1],['rejected',4,0,1],
  ])
  assert.equal(states.at(-1).progress[0].status,'verified')
  assert.doesNotMatch(JSON.stringify(states),/Luna42|element_token|ref"|token"|c[0-9a-f]{16}/)
})

test('dynamic button cannot be issued again after opening and closing a sheet',()=>{
  const t=dynamicTask({allowSheetButtons:true})
  const s=scene()
  s.elements[1].enabled=true
  const open=discover(t,s).Review
  const sheet=structuredClone(s)
  sheet.elements.push({element_index:4,role:'AXSheet',label:'Alert'},
    {element_index:5,role:'AXButton',parent_index:4,label:'Return',element_token:'r',enabled:true})
  function click(ref,rev,before,after){
    const g=t.execute({op:'plan',rev,steps:[{op:'click',ref}]})
    g.next()
    assert.match(g.next(before).value.name,/__click$/)
    g.next()
    return g.next(after).value.view.rows.filter(r=>r.ref)
  }
  const rows=click(open,1,s,sheet)
  assert.deepEqual(rows.map(r=>r.label),['Return'])
  assert.equal(click(rows[0].ref,3,sheet,s).some(r=>r.label==='Review'),false)
  assert.equal(discover(t,s).Review,undefined)
})

test('dynamic ensure on a satisfied checkbox reads fresh evidence without requesting a write',()=>{
  const t=dynamicTask({},()=>assert.fail('unexpected grant'))
  const {Alerts}=discover(t)
  const g=t.execute({op:'plan',rev:1,steps:[{op:'ensure',ref:Alerts,checked:false}]})
  assert.equal(g.next().value.name,readName)
  const result=g.next(scene())
  assert.equal(result.done,true)
  assert.equal(result.value.progress[0].checked,false)
  assert.equal(result.value.status,'verified')
})

function desktop() {
  const targets = ['North','South','Hidden'].map((title,i)=>({
    ...window, title, window_id:17+i, is_on_screen:true, layer:0,
  }))
  const raw = {windows:targets}
  const apps = {apps:[40,41].map(pid=>({pid,name:'Desk',running:true}))}
  let lease, revoked=false
  const t = new DesktopTask({
    allowApp:a=>a.pid===40,allowWindow:w=>!revoked&&w.title!=='Hidden',allow:()=>true,
  },{task:'Notes',dynamic:{}},w=>{
    assert.equal(lease,undefined)
    lease=w
    return ()=>{lease=undefined}
  })
  function discover(){
    const g=t.execute({op:'discover'})
    assert.equal(g.next().value.name,listApps)
    assert.deepEqual(g.next(apps).value,{name:listWindows,args:{pid:40,on_screen_only:true}})
    return g.next(raw).value.view.windows
  }
  function select({window},id){
    const g=t.execute({op:'select',window})
    assert.equal(g.next().value.name,listWindows)
    const read=g.next(raw).value
    assert.equal(read.name,readName)
    assert.equal(read.args.window_id,id)
    assert.ok(t.valid(read))
    return g.next({...snapshot(),window_id:id}).value
  }
  return {t,targets,discover,select,raw,revoke:()=>{revoked=true},lease:()=>lease}
}

test('desktop isolates identical controls across switch and return, releases lease',()=>{
  const {t,discover,select,raw,lease}=desktop()
  const choices=discover()
  assert.deepEqual(choices.map(x=>x.title),['North','South'])
  assert.doesNotMatch(JSON.stringify(choices),/pid|window_id|Hidden/)
  const a=select(choices[0],17)
  const b=select(choices[1],18)
  assert.equal(lease().window_id,18)
  for(const get of [()=>b,()=>select(choices[0],17)]){
    const next=get()
    assert.notEqual(next.view.rows[0].ref,a.view.rows[0].ref)
    const g=t.execute({op:'plan',rev:next.view.rev,steps:[{op:'ensure',ref:a.view.rows[0].ref,checked:true}]})
    g.next()
    assert.throws(()=>g.next(raw),/invalid-candidate/)
  }
  t.stop()
  assert.equal(lease(),undefined)
  assert.throws(()=>discover(),/closed-desktop/)
})

test('desktop invalidates old directory and fails closed on ambiguous or changed titles',()=>{
  const {targets,discover,select}=desktop()
  const old=discover()
  targets[1].title='North'
  assert.ok(discover().every(x=>x.ambiguous&&!x.window))
  assert.throws(()=>select(old[0],17),/stale-window/)
  targets[1].title='South'
  const fresh=discover()
  targets[0].title='Changed'
  assert.throws(()=>select(fresh[0],17),/window-changed/)
})

test('desktop rechecks permission at dispatch and filters wrong PID and hidden windows',()=>{
  const {targets,discover,select,t,revoke}=desktop()
  targets.push({...targets[0],pid:41},{...targets[0],is_on_screen:false})
  const choices=discover()
  select(choices[0],17)
  const click={name:'cua_driver_native__click',args:window}
  assert.ok(t.valid(click))
  assert.ok(!t.valid({...click,args:{...window,window_id:18}}))
  revoke()
  assert.ok(!t.valid(click))
  assert.throws(()=>select(choices[1],18),/unauthorized/)
})

test('desktop navigation accepts only opaque selectors in dedicated mode',()=>{
  const select='await fd({"op":"select","window":"w0123456789"})'
  assert.deepEqual(parseInstruction(select),{op:'select',window:'w0123456789'})
  assert.throws(()=>parseCommand(select))
  assert.throws(()=>parseInstruction('await fd({"op":"select","window":"w0123456789","pid":40})'))
  assert.throws(()=>parseInstruction('await fd({"op":"discover","app":"Other"})'))
})

test('a reused window ID cannot inherit a different title after rediscovery',()=>{
  const {targets,discover,select}=desktop()
  select(discover()[0],17)
  targets[0].title='Replaced'
  assert.throws(()=>select(discover()[0],17),/window-identity-changed/)
})

test('a wake root pins agent, step, id and literal code and carries no model turn',async()=>{
  const {fd,tools,gate,agent:other}=host()
  const events=[]
  const agent={session:{append:(type,data)=>events.push({type,data})}}
  fd.bindDesktop(agent,{allowApp:()=>true,allowWindow:()=>true,allow:()=>true},()=>undefined)
  const signal=new AbortController().signal
  tools.execute=async batch=>{
    assert.equal(batch.agent,agent)
    assert.equal(batch.log,undefined)
    assert.equal(batch.calls.length,1)
    const [{id,name,arguments:args}]=batch.calls
    const root={agent,signal,token:{},definition:tools.get(),toolStep:batch.toolStep,
      name,callId:id,arguments:JSON.parse(args)}
    assert.equal(root.arguments.code,'await fd({"op":"discover"})')
    for(const patch of [{callId:'wrong'},{agent:other},{arguments:{code:'await fd({"op":"observe"})'}},
        {toolStep:{agent,declares:()=>true}}]){
      assert.equal((await gate({...root,...patch})).kind,'deny')
    }
    assert.equal((await gate(root)).kind,'allow')
    throw Error('provider offline')
  }
  await assert.rejects(fd.preload(agent,signal),/provider offline/)
  assert.deepEqual(events.map(x=>x.type),['freedive/directory-start','freedive/directory-end'])
  assert.equal(events[1].data.ready,false)
  assert.equal(events[1].data.rootCallId,events[0].data.rootCallId)
  assert.equal(await fd.preload(other,signal),undefined)
})

test('a directory snapshot grants no AX read when the target has disappeared',()=>{
  const {t,discover,targets}=desktop()
  const [choice]=discover()
  const hint=t.snapshot(performance.now())
  t.stop()
  const next=new DesktopTask({allowApp:()=>true,allowWindow:()=>true,allow:()=>true},
    {task:'Notes',dynamic:{}},()=>()=>{},hint)
  const g=next.execute({op:'select',window:choice.window})
  assert.equal(g.next().value.name,listWindows)
  assert.throws(()=>g.next({windows:targets.slice(1)}),/window-changed/)
  next.stop()
})

test('ambiguous titles suppress preloading, including when another choice is unique',()=>{
  const {t,targets,discover}=desktop()
  targets.push({...targets[0],window_id:20})
  assert.ok(discover().some(x=>x.window))
  assert.equal(t.snapshot(performance.now()),undefined)
})

function predictFixture(){
  const apps={apps:[{pid:40,name:'Desk',running:true,active:true,bundle_id:'test'}]}
  const rows=[17,18].map((window_id,i)=>({pid:40,window_id,is_on_screen:true,on_current_space:true,
    layer:0,title:i?'Other':'Front',z_index:i?3:5}))
  const listing={windows:[...rows].reverse()}
  const policy={allowApp:()=>true,allowWindow:()=>true,allowPreview:()=>true,allow:()=>true}
  const grant={task:'Notes',dynamic:{},allow:()=>true}
  const create=(directory,waking=false)=>new DesktopTask(policy,grant,()=>()=>{},directory,waking)
  function capture(raw=snapshot()){
    const t=create(undefined,true)
    const g=t.execute({op:'discover'})
    assert.equal(g.next().value.name,listApps)
    assert.equal(g.next(apps).value.name,listWindows)
    let result=g.next(listing)
    if(!result.done){
      assert.deepEqual(result.value,{name:readName,args:{...window,include_screenshot:false}})
      assert.equal(t.valid(result.value),true)
      result=g.next(raw)
    }
    assert.ok(result.done)
    const d=t.snapshot(performance.now())
    t.stop()
    return d
  }
  function plan(d){
    const {rev,rows}=JSON.parse(takePreview(d,policy))
    return {op:'plan',rev,steps:[{op:'ensure',ref:rows[0].ref,checked:true}]}
  }
  return {apps,listing,rows,policy,create,capture,plan}
}

test('wake prediction requires explicit opt-in, active app and a unique authorized top window',()=>{
  for(const variant of ['no opt-in','inactive','tie','unknown','denied','unnamed']){
    const {apps,rows,policy,capture}=predictFixture()
    if(variant==='no opt-in')delete policy.allowPreview
    if(variant==='inactive')apps.apps[0].active=false
    if(variant==='tie')rows[0].z_index=3
    if(variant==='unknown')rows[1].z_index=null
    if(variant==='denied')policy.allowWindow=w=>w.window_id!==17
    if(variant==='unnamed')rows[0].title=''
    assert.equal(capture().prediction,undefined,variant)
  }
})

test('preview discloses only projected controls, expires and checks authorization again',()=>{
  const {capture,policy,listing}=predictFixture()
  assert.equal(frontWindow(listing,40),17)
  const d=capture()
  const at=d.prediction.at
  const prompt=takePreview(d,policy,at)
  assert.match(prompt,/Notes/)
  assert.doesNotMatch(prompt,/pid|window_id|token|private|snapshot|tree_markdown/)
  assert.equal(takePreview(d,policy,at+previewLifetimeMs),undefined)
  assert.equal(d.prediction,undefined)
  const again=capture()
  policy.allowPreview=()=>false
  assert.equal(takePreview(again,policy),undefined)
  assert.equal(again.prediction,undefined)
})

test('first plan reacquires native token, changed checkbox never reaches a write',()=>{
  for(const changed of [false,true]){
    const {capture,create,apps,listing,plan}=predictFixture()
    const d=capture()
    const g=create(d).execute(plan(d))
    assert.equal(g.next().value.name,listApps)
    assert.equal(g.next(apps).value.name,listWindows)
    assert.equal(g.next(listing).value.name,readName)
    const next=g.next(snapshot(changed?'1':'0','fresh'))
    if(changed)assert.equal(next.value.status,'target-changed')
    else assert.equal(next.value.args.element_token,'fresh')
  }
})

test('different foreground invalidates prediction, explicit selection discards its refs',()=>{
  const {capture,create,apps,listing,rows,plan}=predictFixture()
  const d=capture()
  const old=plan(d)
  const g=create(d).execute(old)
  g.next()
  g.next(apps)
  rows[1].z_index=10
  assert.equal(g.next(listing).value.name,listApps)
  const task=create(d)
  const select=task.execute({op:'select',window:d.entries.find(e=>e.target.window_id===18).key})
  select.next()
  assert.equal(select.next(listing).value.args.window_id,18)
  select.next({...snapshot(),window_id:18})
  const stale=task.execute(old)
  stale.next()
  assert.throws(()=>stale.next(listing),/invalid-candidate/)
})

test('wake skips leased windows and releases its own lease on cancellation',()=>{
  for(const busy of [true,false]){
    const {apps,listing,policy}=predictFixture()
    let held=false
    const task=new DesktopTask(policy,{task:'discover',allow:()=>false},()=>{
      if(busy)throw Error('already-bound')
      held=true
      return ()=>{held=false}
    },undefined,true)
    const g=task.execute({op:'discover'})
    g.next()
    g.next(apps)
    const step=g.next(listing)
    assert.equal(step.done,busy)
    assert.equal(held,!busy)
    if(busy)assert.equal(step.value.view.windows.length,2)
    task.stop()
    assert.equal(held,false)
    if(!busy)assert.equal(task.valid(step.value),false)
  }
})

test('preview requires fresh permission at dispatch even after generating a candidate',()=>{
  const {capture,create,apps,listing,policy,plan}=predictFixture()
  const d=capture(), t=create(d)
  const g=t.execute(plan(d))
  g.next()
  g.next(apps)
  g.next(listing)
  const click=g.next(snapshot('0','new')).value
  assert.ok(t.valid(click))
  policy.allowPreview=()=>false
  assert.equal(t.valid(click),false)
})

test('preview refuses protected fields, overlays, and foreign snapshots',()=>{
  assert.equal(ControlTask.preview(window,snapshot('0','test',{subrole:'AXSecureTextField'})),undefined)
  const blocked=snapshot()
  blocked.elements.push({role:'AXSheet',element_index:3})
  assert.equal(ControlTask.preview(window,blocked),undefined)
  assert.throws(()=>ControlTask.preview(window,{...snapshot(),pid:2}),/invalid-observation/)
})

test('native focus replaces only the active-app recheck, an ABA invalidates a pending write',async()=>{
  const {apps,policy,capture,create,listing,plan}=predictFixture()
  apps.apps[0].active=false
  let current={...window,title:'Front'}
  policy.focus={current:()=>current,confirm:async t=>current===t}
  const d=capture(), task=create(d), g=task.execute(plan(d))
  assert.equal(g.next().value.name,listWindows)
  assert.equal(g.next(listing).value.name,readName)
  const write=g.next(snapshot('0','refreshed')).value
  assert.equal(write.args.element_token,'refreshed')
  assert.equal(task.valid(write),true)
  assert.equal(await task.confirmFocus(),true)
  current={...current}
  assert.equal(task.valid(write),false)
  assert.equal(await task.confirmFocus(),false)
  assert.equal(takePreview(d,policy),undefined)
})

test('focus loss cannot fall back to stale active, or reuse a prediction after reconnect',()=>{
  const {policy,capture,create,plan}=predictFixture()
  let current
  policy.focus={current:()=>current,confirm:async()=>false}
  assert.equal(capture().prediction,undefined)
  current={...window,window_id:18,title:'Front'}
  assert.equal(capture().prediction,undefined)
  current={...window,title:'Front'}
  const d=capture(), input=plan(d)
  current={...current}
  const task=create(d)
  assert.equal(task.execute(input).next().value.name,listApps)
})

test('a focus change allows one authorized readback only, never a write or another window',()=>{
  const {policy,capture,create,listing,plan}=predictFixture()
  let current={...window,title:'Front'}
  policy.focus={current:()=>current,confirm:async()=>true}
  const d=capture(), task=create(d), g=task.execute(plan(d))
  assert.equal(g.next().value.name,listWindows)
  assert.equal(g.next(listing).value.name,readName)
  const write=g.next(snapshot('0','fresh')).value
  assert.equal(task.valid(write),true)
  current=undefined
  const read=g.next().value
  assert.equal(read.name,readName)
  assert.equal(task.valid(write,true),false)
  assert.equal(task.valid(read),false)
  assert.equal(task.valid(read,true),true)
  assert.equal(task.valid({...read,args:{...read.args,window_id:18}},true),false)
  policy.allowWindow=(_,stage)=>stage!=='read'
  assert.equal(task.valid(read,true),false)
})

test('explicit selection pins foreground through approval even without a prediction',async()=>{
  const {policy,apps,listing}=predictFixture()
  let ticket={...window,title:'Front'}
  policy.focus={current:()=>ticket,confirm:async t=>t===ticket}
  const h=host(undefined,undefined,policy)
  await h.start({op:'discover'})
  await h.read(apps)
  await h.read(listing)
  const choice=(await h.step()).view.windows.find(w=>w.title==='Front')
  h.done()
  await h.start({op:'select',window:choice.window})
  await h.read(listing)
  await h.read()
  const {view}=await h.step()
  h.done()
  await h.start({op:'plan',rev:view.rev,steps:[{op:'ensure',ref:view.rows[0].ref,checked:true}]})
  await h.read(listing)
  await h.read()
  const {name,args}=await h.step()
  const c=h.child(name,args)
  assert.equal((await h.gate(c)).kind,'ask')
  h.emit('approval/asked',{toolName:name,callId:c.callId,id:'ask'})
  ticket={...ticket}
  h.emit('approval/decided',{id:'ask',outcome:'allowed-once'})
  assert.equal(h.tools.check(c),'foreground-changed-during-approval')
})

test('a changed control does not invalidate the window ticket, but invalidates an undisclosed view',()=>{
  const {policy,capture,create,plan,listing}=predictFixture()
  const ticket={...window,title:'Front'}
  let version=1
  policy.focus={current:()=>ticket,revision:()=>version,confirm:async()=>true}
  const stale=capture()
  version++
  assert.equal(takePreview(stale,policy),undefined)
  const d=capture(), input=plan(d)
  version++
  const g=create(d).execute(input)
  assert.equal(g.next().value.name,listWindows)
  assert.equal(g.next(listing).value.name,readName)
  assert.equal(g.next(snapshot('1','changed')).value.status,'target-changed')
})
test('cross-window exact title transfer requires selection, a fresh source and live route authorization',()=>{
  for(const fail of ['not-seen','rename','revoked','wrong-field','ok']){
    const {policy,apps,create,listing}=predictFixture()
    let authorized=true
    policy.allowTitleTransfer=(a,b,label)=>authorized&&a.title==='Other'&&b.title==='Front'&&label==='Title'
    const task=create()
    const g=task.execute({op:'discover'})
    g.next();g.next(apps)
    const choices=g.next(listing).value.view.windows
    function select(name,id){
      const s=task.execute({op:'select',window:choices.find(w=>w.title===name).window})
      s.next();s.next(listing)
      return s.next({...snapshot('','fresh',{label:fail==='wrong-field'?'Other':'Title',role:'AXTextField'}),window_id:id}).value.view
    }
    if(fail!=='not-seen')select('Other',18)
    const view=select('Front',17)
    const plan=task.execute({op:'plan',rev:view.rev,steps:[{op:'type',ref:view.rows[0].ref,text:'Other'}]})
    if(fail==='not-seen'){assert.throws(()=>plan.next(),/unknown-title-source/);continue}
    plan.next()
    if(fail==='rename'){assert.throws(()=>plan.next({windows:[]}),/source-changed/);continue}
    plan.next(listing)
    if(fail==='wrong-field'){assert.throws(()=>plan.next(listing),/text-outside-task/);continue}
    plan.next(listing)
    const write=plan.next(snapshot('','live',{label:'Title',role:'AXTextField'})).value
    assert.equal(write.args.text,'Other')
    authorized=fail!=='revoked'
    assert.equal(task.valid(write),authorized)
  }
})

test('terminal receipt requires successful gated dispatch, a live task and a matching fresh readback',async()=>{
  for(const variant of ['verified','extra','disabled','missing','mismatch','changed','switch','late-switch','stop','denied','revoked','error']){
    const {apps,policy,listing}=predictFixture()
    let ticket={...window,title:'Front'}, rev=1,allowed=true
    const events=[]
    policy.focus={current:()=>ticket,confirm:async t=>t===ticket,revision:()=>rev}
    policy.finishOnVerified=variant!=='disabled'?'simple':false
    policy.allowWindow=()=>allowed
    policy.onState=s=>{if(variant==='late-switch' && s.phase==='progress')ticket={...ticket}}
    policy.onReceipt=u=>{
      events.push(u.phase)
      if(variant==='revoked'&&u.phase==='waiting')allowed=false
      if(variant==='changed'&&u.phase==='received')queueMicrotask(()=>rev++)
    }
    const h=host(undefined,undefined,policy,variant==='extra'?'勾选 Front 的 Notes 并说明原因':'勾选 Front 的 Notes')
    await h.start({op:'discover'});await h.read(apps);await h.read(listing)
    const choice=(await h.step()).view.windows.find(w=>w.title==='Front')
    h.done()
    await h.start({op:'select',window:choice.window});await h.read(listing);await h.read()
    const {view}=await h.step()
    h.done()
    await h.start({op:'plan',rev:view.rev,steps:[{op:'ensure',ref:view.rows[0].ref,checked:true}]})
    await h.read(listing);await h.read()
    const {name,args}=await h.step()
    const c=h.child(name,args)
    assert.equal((await h.gate(c)).kind,'ask')
    h.emit('approval/asked',{toolName:name,callId:c.callId,id:'ask'})
    assert.equal(events.length,0)
    h.emit('approval/decided',{id:'ask',outcome:variant==='denied'?'rejected':'allowed-once'})
    if(variant==='denied'){
      assert.equal(h.tools.check(c),'expired-or-unapproved')
      assert.deepEqual(events,[])
      continue
    }
    assert.equal(h.tools.check(c),undefined)
    let dispatched=0
    const result=await h.execute(c,async()=>{
      dispatched++
      await new Promise(resolve=>setImmediate(resolve))
      assert.equal(h.conclusions(),0)
      if(variant==='stop')h.fd.stop(h.agent)
      if(variant==='switch')ticket={...ticket}
      return {isError:variant==='error'}
    })
    h.finish(c,result)
    assert.equal(h.conclusions(),0)
    if(['stop','revoked','error'].includes(variant)){
      assert.equal(dispatched,variant==='revoked'?0:1)
      assert.equal(events.at(-1),'interrupted')
      continue
    }
    assert.equal(dispatched,1)
    assert.deepEqual(events,['waiting','received'])
    if(variant==='missing'){
      h.fd.stop(h.agent)
      assert.equal(events.at(-1),'interrupted')
      continue
    }
    await h.read(snapshot(variant==='mismatch'?'0':'1','after'))
    if(variant==='changed')rev++
    assert.equal(h.conclusions(),0)
    await h.step()
    assert.equal(h.conclusions(),variant==='verified'?1:0,variant)
    assert.equal(events.at(-1),variant==='mismatch'?'unverified':'verified')
    h.done()
  }
})

test('a later checkbox resetting an earlier one makes the full plan unverified',()=>{
  const pair=(a,b)=>({...snapshot(),elements:[
    {...snapshot(a).elements[0]},
    {...snapshot(b).elements[0],element_index:2,label:'Format',element_token:'format'}
  ]})
  const t=new ControlTask(window,{task:'Notes Format',dynamic:{},allow:()=>true})
  const g=t.execute({op:'observe'})
  g.next()
  const view=g.next(pair('0','0')).value.view
  const steps=['Notes','Format'].map(label=>({op:'ensure',ref:view.rows.find(r=>r.label===label).ref,checked:true}))
  const run=t.execute({op:'plan',rev:view.rev,steps})
  run.next()
  run.next(pair('0','0'))
  assert.equal(t.receiptSteps(),undefined)
  run.next()
  run.next(pair('1','0'))
  run.next(pair('1','0'))
  assert.equal(t.receiptSteps().length,2)
  run.next()
  const result=run.next(pair('0','1'))
  assert.ok(result.done)
  assert.equal(result.value.status,'prior-target-changed')
  assert.equal(t.verifiedPlan(),false)
})

// No live driver, real timers or LLM. Test with the planner deliberately held open.
async function liveFlow(mode='independent',firstRequest){
  const {policy,listing,capture}=predictFixture()
  let ticket={...window,title:'Front'}, version=0, authorized=true,permitted=true
  policy.allow=()=>permitted
  policy.focus={current:()=>ticket,confirm:async t=>t===ticket,revision:()=>version,probe:async()=>true}
  policy.finishOnVerified='simple'
  const labels=['Notes','Format','Grid']
  let values=['0','0','0'], n=0
  const ax=()=>({...snapshot(),elements:labels.map((label,i)=>({
    element_index:i+1,role:'AXCheckBox',label,enabled:true,value:values[i],element_token:label+'-'+n
  }))})
  const directory=capture(ax())
  const {entry,controls:{view}}=directory.prediction
  const items=labels.map(label=>({ref:view.rows.find(r=>r.label===label).ref,target:{label,checked:true}}))
  const goal='勾选 Front 中的 Notes、Grid、Format。'
  const events=[], response=Promise.withResolvers()
  let observer, revision=0, index=0, text='', writes=0
  const stream=new StreamExecution({allow:()=>authorized,mode,firstRequest,waitMs:1000,onEvent:e=>events.push(e.phase)},
    goal,entry.target,view.rev,items,(prompt,signal,count,report)=>{
      assert.doesNotMatch(prompt,/token|pid|window_id|c[a-f0-9]{16}/)
      observer=new PlanStream('lines',count,report)
      observer.push({type:'start',attemptId:'turn',revision:++revision})
      return response.promise
    })
  const frame=chunk=>observer.push({type:'chunk',attemptId:'turn',revision:++revision,index:index++,chunk})
  stream.launch()
  await Promise.resolve()
  frame({type:'block-start',blockType:'reasoning',index:0})
  frame({type:'reasoning-delta',index:0,text:'1:3\n2:2\n'})
  assert.equal(events.includes('record'),false)
  const send=part=>{
    if(!text){
      frame({type:'block-end',index:0,block:{type:'reasoning'}})
      frame({type:'block-start',blockType:'text',index:1})
    }
    text+=part
    frame({type:'text-delta',index:1,text:part})
  }
  const end=async()=>{
    frame({type:'block-end',index:1,block:{type:'text',text}})
    frame({type:'finish',reason:{kind:'stop'}})
    observer.push({type:'end',attemptId:'turn',revision:++revision,index,outcome:{kind:'committed',eventType:'assistant/message'}})
    response.resolve(text)
    await new Promise(resolve=>setImmediate(resolve))
  }
  const h=host(undefined,undefined,policy,goal,{directory,stream})
  const releases=[]
  h.agent.session.append=(event,data)=>{
    assert.equal(event,'freedive/stream-release')
    assert.equal(data.ordinal,releases.length+1)
    releases.push(data.source)
  }
  await h.start(stream.executorPrompt().split('\n')[1].replace('N','1'))
  await h.read(listing)
  const prepare=async()=>{
    n++
    await h.read(ax())
    const {name,args}=await h.step()
    assert.equal(name,'cua_driver_native__click')
    assert.equal(args.element_token,['Notes','Grid','Format'][writes]+'-'+n)
    const c=h.child(name,args)
    assert.equal((await h.gate(c)).kind,'ask')
    h.emit('approval/asked',{toolName:name,callId:c.callId,id:'ask'+n})
    return c
  }
  const approve=(c,outcome='allowed-once')=>{
    h.emit('approval/decided',{id:'ask'+n,outcome})
    return h.tools.check(c)
  }
  const dispatch=async(c,during)=>{
    assert.equal(approve(c),undefined)
    const result=await h.execute(c,async()=>{
      values[[0,2,1][writes++]]='1'
      version++
      during?.()
      return {isError:false}
    })
    assert.equal(result.isError,false)
    h.finish(c,result)
    await h.read(ax())
  }
  const complete=async()=>{
    const done=await h.step()
    assert.equal(done.status,'verified')
    assert.equal(h.conclusions(),1)
    assert.equal(writes,3)
    assert.deepEqual(done.progress.map(p=>p.label),['Notes','Grid','Format'])
    if(mode==='independent')assert.deepEqual(releases,['independent','line','settled'])
    if(mode==='complete')assert.deepEqual(releases,['settled','settled','settled'])
    h.done()
    await stream.close()
  }
  const cleanup=async()=>{h.fd.stop(h.agent);response.resolve('');await stream.close()}
  return {h,events,prepare,approve,dispatch,send,end,complete,cleanup,ax,
    revokeAction:()=>{permitted=false},dirty:()=>{version++},
    revoke:()=>{authorized=false},switch:()=>{ticket={...ticket}},change:i=>{values[i]='1'},writes:()=>writes}
}

test('live PTC executes the independent step during reasoning and a second before stream end',async()=>{
  const f=await liveFlow()
  await f.dispatch(await f.prepare(),()=>assert.deepEqual(f.events,['launch','start','thinking','release']))
  f.send('1:1\n2:3')
  const second=f.prepare()
  await new Promise(resolve=>setImmediate(resolve))
  assert.equal(f.events.filter(e=>e==='release').length,1)
  f.send('\n3:')
  await f.dispatch(await second)
  assert.equal(f.events.includes('end'),false)
  f.send('2')
  await f.end()
  await f.dispatch(await f.prepare())
  await f.complete()
})

test('numeric roots keep one-use approval, owner and fresh-read guards in all stream profiles',async()=>{
  const plain=host()
  await plain.start('await fd(1,1)','deny')
  const {policy}=predictFixture()
  await host(undefined,undefined,policy).start('await fd(1,1)','deny')
  for(const compactContext of [true,false]){
    const f=await liveFlow('independent',{compactContext,compactCommand:true})
    await f.dispatch(await f.prepare())
    f.send('1:1\n2:3\n3:2\n')
    await f.end()
    const second=await f.prepare()
    if(compactContext)f.dirty()
    assert.ok(f.approve(second,compactContext?'allowed-once':'rejected'))
    assert.equal(f.writes(),1)
    assert.equal(f.h.conclusions(),0)
    await f.cleanup()
  }
})

test('line mode waits for newline, complete mode waits for a successful committed planner turn',async()=>{
  for(const mode of ['lines','complete']){
    const f=await liveFlow(mode)
    const first=f.prepare()
    f.send('1:1')
    await new Promise(resolve=>setImmediate(resolve))
    assert.ok(!f.events.includes('release'))
    f.send('\n')
    await new Promise(resolve=>setImmediate(resolve))
    assert.equal(f.events.includes('release'),mode==='lines')
    f.send('2:3\n3:2\n')
    if(mode==='complete')await f.end()
    await f.dispatch(await first)
    if(mode==='lines')await f.end()
    await f.dispatch(await f.prepare())
    await f.dispatch(await f.prepare())
    await f.complete()
  }
})

test('late contradiction, malformed suffix, revoked permission, focus switch and rejection stop a live prefix',async()=>{
  for(const fault of ['conflict','invalid','revoked','permission','version','switched','denied','inbox','changed']){
    const f=await liveFlow()
    await f.dispatch(await f.prepare(),()=>{
      if(fault==='conflict')f.send('1:3\n')
      if(fault==='changed')f.change(2)
    })
    if(fault!=='conflict')f.send('1:1\n2:3\n')
    if(fault==='conflict'||fault==='changed')await assert.rejects(f.h.step())
    else{
      const next=await f.prepare()
      if(fault==='invalid')f.send('3:3\n')
      if(fault==='switched')f.switch()
      if(fault==='revoked')f.revoke()
      if(fault==='permission')f.revokeAction()
      if(fault==='version')f.dirty()
      if(fault==='inbox')f.h.emit('agent/inbox/spliced',{inserted:[f.h.message]})
      assert.ok(f.approve(next,fault==='denied'?'rejected':'allowed-once'),fault)
    }
    assert.equal(f.writes(),1)
    assert.equal(f.h.conclusions(),0)
    await f.cleanup()
  }
})

test('a preceding checkbox that silently reverts during a planning gap blocks the next pre-read',async()=>{
  const f=await liveFlow()
  await f.dispatch(await f.prepare())
  f.send('1:1\n2:3\n')
  const stale=f.ax()
  stale.elements[0].value='0'
  await f.h.read(stale)
  await assert.rejects(f.h.step(),/stream-unverified/)
  assert.equal(f.writes(),1)
  assert.equal(f.h.conclusions(),0)
  await f.cleanup()
})

test('manual for the pinned panel excludes general actions without changing the stream protocol',()=>{
  const pinned={pinned:{directField:true}}
  const {fd,agent}=host(undefined,undefined,pinned)
  assert.equal(fd.instructions({session:agent.session}),'')
  const manual=fd.instructions(agent)
  assert.match(manual,/one click step/)
  assert.match(manual,/one type step/)
  assert.doesNotMatch(manual,/\bfocus\b|\bscroll\b|\bkey\b|sheetClickOnly/)
  for(const other of [host(),host(undefined,undefined,{...pinned,streamPlanning:{}})]){
    assert.match(other.fd.instructions(other.agent),/focus\(ref,rev\)/)
  }
  assert.throws(()=>parseInstruction('await fd({"op":"plan","rev":1,"steps":[{"op":"focus","ref":"c1234567890123456"}]})'))
})

test('malformed pinned two-step ref closes the model path before any tool, approval or native write',async()=>{
  const calls=[]
  const d={pinned:{button:'Layers',next:{label:'Reviewed',checked:true}},onDispatch:k=>calls.push(k)}
  const h=host(undefined,undefined,d)
  const plan={op:'plan',rev:1,steps:[{op:'click',ref:'c0123456789abcdef'},
    {op:'ensure',ref:'cfedcba98765432100',checked:true}]}
  await h.start(plan,'deny')
  assert.deepEqual(calls,['blocked'])
  plan.steps[1].ref='cfedcba9876543210'
  await h.start(plan,'deny')
  assert.deepEqual(calls,['blocked'])
  assert.throws(()=>parseInstruction('await fd('+JSON.stringify(plan)+')'))
  assert.deepEqual(parseInstruction('await fd('+JSON.stringify(plan)+')',true),plan)
})
