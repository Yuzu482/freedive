import assert from 'node:assert/strict'
import { test } from 'node:test'
import { registerHooks } from 'node:module'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { setImmediate as tick } from 'node:timers/promises'

const root=new URL('../src/',import.meta.url).href
const hooks=registerHooks({resolve(spec,ctx,next){
  return next(ctx.parentURL?.startsWith(root)&&spec.startsWith('.')&&spec.endsWith('.js')?spec.slice(0,-3)+'.ts':spec,ctx)
}})
const {resident}=await import('../src/standalone/resident.ts')
const {AuditUnavailable}=await import('../src/standalone/audit.ts')
const {pinnedObservations,current,validTarget,sameTarget,practiceTarget}=await import('../src/standalone/target.ts')
const {intent,privateGoal}=await import('../src/standalone/intent.ts')
const {instruction,input,desktopPolicy}=await import('../src/standalone/policy.ts')
const {describe,report,driver}=await import('../src/standalone/driver.ts')
const {DesktopTask,listApps,listWindows}=await import('../src/host/desktop-task.ts')
const {readName,ControlTask}=await import('../src/host/light-commands.ts')
const {launchSettings}=await import('../src/standalone/runtime.ts')
const {prepareMove,moveReceipt,toolFor,navigationView}=await import('../src/host/window-navigation.ts')
hooks.deregister()

function lease(){
  const target={pid:45,window_id:76,title:'Garden',name:'Example',bundle:'local.example'}
  let ticket={pid:45,window_id:76,title:'Garden'}
  const lost=new AbortController()
  const focus={current:()=>ticket,confirm:async q=>q===ticket,probe:async()=>true,revision:()=>0}
  return {target,ticket,focus,lost:lost.signal,close:()=>lost.abort(),replace:()=>{ticket={...ticket}}}
}
const ok={ok:true,message:'done'}
function panel(t,execute,capture=async()=>lease()){
  const events=[]
  const host=resident(capture,execute,v=>events.push(v))
  t.after(()=>host.close())
  const last=()=>events.at(-1)
  async function send(op,values={}){
    const {task,scope,question}=last()??{}
    host.receive({op,scope,task,question,...values})
    await tick()
    return last()
  }
  return {host,events,last,send,run:(goal='勾选 A')=>send('run',{mode:'act',goal})}
}

test('a hidden, failed or superseded observation cannot expose a usable lease',async t=>{
  const a=lease(),b=lease()
  const wait=Promise.withResolvers()
  let count=0
  const h=panel(t,async()=>assert.fail('no task'),async signal=>{
    if(++count===1){await wait.promise;assert.equal(signal.aborted,true);return a}
    if(count===2)return b
    throw Error('not sent to panel')
  })
  await h.send('wake')
  await h.send('hide')
  const ready=await h.send('wake')
  wait.resolve()
  await tick()
  assert.ok(a.lost.aborted&&!b.lost.aborted)
  assert.equal(h.last(),ready)
  await h.send('hide')
  assert.ok(b.lost.aborted)
  const error=await h.send('wake')
  assert.equal(error.phase,'error')
  assert.equal(error.scope,undefined)
  assert.doesNotMatch(error.message,/not sent/)
})

test('a single exact question can authorize only one operation within one task',async t=>{
  const choices=[]
  const h=panel(t,async run=>{
    choices.push(await run.ask('one'))
    choices.push(await run.ask('two'))
    return ok
  })
  const wake=await h.send('wake')
  const a=await h.run()
  assert.equal(a.phase,'approval')
  assert.notEqual(a.scope,wake.scope)
  for(const bad of [{scope:wake.scope},{task:'fake'},{question:'stale'},{allow:1}]){
    await h.send('answer',{allow:true,...bad})
    assert.equal(h.last(),a)
  }
  const b=await h.send('answer',{allow:true})
  assert.equal(b.task,a.task)
  assert.notEqual(b.question,a.question)
  await h.send('answer',{question:a.question,allow:true})
  assert.deepEqual(choices,['allowed-once'])
  const result=await h.send('answer',{allow:false})
  assert.equal(result.phase,'result')
  assert.notEqual(result.scope,b.scope)
  assert.deepEqual(choices,['allowed-once','rejected'])
  await h.send('run',{scope:b.scope,goal:'勾选 B',mode:'act'})
  assert.equal(h.last(),result)
})

test('changed focus and returning to an identically named window revoke old answers',async t=>{
  for(const lost of [true,false]){
    const a=lease(), choices=[]
    const h=panel(t,async run=>{choices.push(await run.ask('pending'));return ok},async()=>a)
    await h.send('wake')
    await h.run()
    if(lost)a.close()
    else a.replace()
    const v=await h.send('answer',{allow:true})
    assert.equal(v.phase,'error')
    assert.ok(!v.scope&&!v.task&&!v.question)
    assert.deepEqual(choices,['cancelled'])
    assert.ok(!current(a))
  }
})

test('replacing during approval cancels it, drains execution and starts fresh read-only work',async t=>{
  const calls=[],choices=[],gate=Promise.withResolvers()
  const h=panel(t,async e=>{
    calls.push(e.input)
    if(e.input.mode==='act'){
      choices.push(await e.ask('old'))
      await gate.promise
      e.progress('stale')
    }
    return ok
  })
  await h.send('wake')
  const a=await h.run()
  await h.send('replace',{mode:'read',goal:'/freedive'})
  assert.equal(h.last(),a)
  await h.send('replace',{mode:'read',goal:'已勾选哪些？'})
  await h.send('answer',{allow:true})
  assert.equal(h.last().phase,'stopping')
  assert.deepEqual(choices,['cancelled'])
  assert.equal(calls.length,1)
  gate.resolve()
  await tick()
  assert.deepEqual(calls.map(c=>c.mode),['act','read'])
  assert.equal(h.last().phase,'result')
  assert.ok(!h.events.some(v=>v.message==='stale'))
})

test('stop can cancel a queued replacement and rapid hide then wake does not hang',async t=>{
  for(const hide of [true,false]){
    const gate=Promise.withResolvers()
    let captures=0,calls=0
    const h=panel(t,async e=>{
      calls++
      await e.ask('one')
      await gate.promise
      return ok
    },async()=>{captures++;return lease()})
    await h.send('wake')
    const a=await h.run()
    await h.send('replace',{mode:'act',goal:'勾选 B'})
    if(hide){await h.send('hide');await h.send('wake')}
    else await h.send('stop')
    assert.equal(captures,1)
    gate.resolve()
    await tick()
    assert.equal(calls,1)
    assert.equal(captures,hide?2:1)
    assert.equal(h.last().phase,hide?'ready':'result')
    assert.notEqual(h.last().scope,a.scope)
  }
})

test('timeout, host shutdown and cancellation cannot leave unanswered approvals',async t=>{
  t.mock.timers.enable({apis:['setTimeout']})
  for(const timeout of [true,false]){
    let answer
    const h=panel(t,async e=>{answer=await e.ask('one');return ok})
    await h.send('wake')
    await h.run()
    if(timeout)t.mock.timers.tick(60_001)
    else await h.host.close()
    await tick()
    assert.equal(answer,'cancelled')
    if(timeout)assert.equal(h.last().phase,'result')
    else {
      const n=h.events.length
      await h.send('answer',{allow:true})
      assert.equal(h.events.length,n)
    }
  }
})

test('strict window identity is required even when the caller grants broad permission',()=>{
  const a=lease()
  assert.ok(validTarget(a.target))
  for(const patch of [{pid:0},{window_id:1.5},{title:'a\nb'},{name:''},{bundle:'\u202e'}])
    assert.ok(!validTarget({...a.target,...patch}))
  for(const patch of [{pid:2},{window_id:2},{title:'Other'},{bundle:'other'}])
    assert.ok(!sameTarget(a.target,{...a.target,...patch}))
  const p=desktopPolicy(a,input('查看','read'),new AbortController().signal,()=>{})
  const task=new DesktopTask({...p,allowApp:()=>true,allowWindow:()=>true},{task:'observe',allow:()=>false},()=>()=>{})
  const flow=task.execute({op:'discover'})
  const lookup=flow.next()
  assert.deepEqual(lookup.value,{name:listWindows,args:{pid:45,on_screen_only:true}})
  assert.ok(task.valid(lookup.value))
  assert.ok(!task.valid({name:listApps,args:{}}))
  assert.ok(!task.valid({name:listWindows,args:{pid:99}}))
  const row={pid:45,layer:0,is_on_screen:true,window_id:76,title:'Garden'}
  const result=flow.next({windows:[row,{...row,title:'secret',window_id:443}]})
  assert.ok(result.done)
  assert.equal(result.value.view.windows.length,1)
  assert.equal(result.value.view.windows[0].title,'Garden')
  const select=task.execute({op:'select',window:result.value.view.windows[0].window})
  assert.equal(select.next().value.name,listWindows)
  const read=select.next({windows:[row]}).value
  assert.equal(read.name,readName)
  assert.ok(task.valid(read))
  a.replace()
  assert.ok(!task.valid(read))
  task.stop()
})

function snapshot(id,patch={}){
  return {pid:45,window_id:76,window_title:'Garden',snapshot_id:id,tree_markdown:'Garden',elements:[
    {role:'AXCheckBox',label:'Notes',element_index:1,element_token:'box-'+id,value:'0'}
  ],...patch}
}
test('pinned views require a fresh snapshot, unambiguous tokens and the exact window',async()=>{
  for(const [reason,make] of [
    ['window',()=>snapshot('two',{pid:42})],
    ['window',()=>snapshot('two',{window_id:77})],
    ['window',()=>snapshot('two',{window_title:'Other'})],
    ['window',()=>snapshot('two',{window_title:undefined})],
    ['snapshot',()=>snapshot('one')],
    ['token',()=>snapshot('two',{elements:snapshot('one').elements})],
    ['token',()=>{const r=snapshot('two');r.elements.push({...r.elements[0],element_index:2});return r}],
  ]){
    const leaseA=lease()
    const check=pinnedObservations(leaseA)
    assert.equal(await check(snapshot('one'),false),'ok')
    assert.equal(await check(make(),true),reason)
    assert.ok(!current(leaseA))
    assert.equal(await check(snapshot('three'),false),'expired')
  }
})
test('a pinned readback confirms its original ticket after the NEXT reply, even across an await',async()=>{
  for(const why of ['confirmed','denied','replaced','lost','thrown']){
    const a=lease()
    let confirmations=0
    a.focus.confirm=async t=>{
      confirmations++
      assert.equal(t,a.ticket)
      await tick()
      if(why==='thrown')throw Error('offline')
      if(why==='lost')a.close()
      if(why==='replaced')a.replace()
      return why!=='denied'
    }
    const check=pinnedObservations(a)
    assert.equal(await check(snapshot('one'),false),'ok')
    assert.equal(confirmations,0)
    assert.equal(await check(snapshot('two'),true),why==='confirmed'?'ok':'expired')
    assert.equal(confirmations,1)
    assert.equal(current(a),why==='confirmed')
  }
})
test('a failed post-write identity check revokes a queued replacement and its old panel scope',async t=>{
  const a=lease()
  const gate=Promise.withResolvers()
  let calls=0
  const h=panel(t,async()=>{
    calls++
    await gate.promise
    const check=pinnedObservations(a)
    await check(snapshot('after',{window_title:'changed'}),true)
    return ok
  },async()=>a)
  await h.send('wake')
  const started=await h.run()
  await h.send('replace',{mode:'act',goal:'勾选 Grid'})
  gate.resolve()
  await tick()
  assert.equal(h.last().phase,'error')
  assert.equal(h.last().scope,undefined)
  await h.send('run',{scope:started.scope,mode:'act',goal:'勾选 Grid'})
  assert.equal(calls,1)
  assert.ok(a.lost.aborted)
})

test('the practice hint follows a confirmed lease and cannot survive a window change',async t=>{
  const a=lease(),b=lease()
  a.practice=true
  for(const item of [a,b]){
    item.target.bundle='local.freedive.practice'
    item.target.title=item.ticket.title='显示选项'
  }
  const targets=[a,b]
  const h=panel(t,async()=>ok,async()=>targets.shift())
  assert.equal((await h.send('wake')).practice,true)
  assert.equal((await h.run('勾选 网格 和 标尺')).practice,true)
  a.close()
  assert.equal(h.last().phase,'error')
  assert.ok(!h.last().practice)
  await h.send('hide')
  assert.ok(!(await h.send('wake')).practice)
  assert.deepEqual(intent('勾选 网格 和 标尺',b.target.title),{op:'ensure',labels:['网格','标尺'],checked:true})
  assert.match(instruction(input('哪些复选框已选中？','read'),b.target.title),/仅观察/)
})

test('practice requires the exact child process, bundle and window',()=>{
  const window={...lease().target,bundle:'local.freedive.practice',title:'显示选项'}
  assert.ok(practiceTarget(window,'45'))
  for(const patch of [{pid:46},{bundle:'other'},{title:'Settings'},{window_id:0}])
    assert.ok(!practiceTarget({...window,...patch},'45'))
  assert.ok(!practiceTarget(window,'0045'))
  assert.ok(!practiceTarget(window,undefined))
})

test('single-line input rejects commands and controls before dispatch',()=>{
  for(const value of [undefined,7,' ','a\nb','a\0b','  /freedive stop','replace x','status','sToP','\u202eab','a'.repeat(801)])
    assert.equal(input(value,'act'),undefined)
  assert.equal(input('勾选 A','allow'),undefined)
  assert.deepEqual(input('  勾选 A  ','act'),{mode:'act',goal:'勾选 A'})
  for(const goal of ['在密码中输入“1”','Type "code" into API key','勾选 显示验证码'])
    assert.ok(privateGoal(goal))
})

test('the whole named target and polarity must match, including labels with spaces',()=>{
  const a=lease(),signal=new AbortController().signal
  const p=(goal,mode='act')=>desktopPolicy(a,input(goal,mode),signal,()=>{})
  const allowed=(goal,label,checked=true)=>p(goal).allow({op:'ensure',checked},{role:'AXCheckBox',label},a.target)
  for(const goal of ['请勾选 Notes','帮我把 Notes 勾上','勾选 “Notes”','在当前窗口中勾选 Notes','选中 Garden 的 Notes','Check Notes in Garden']){
    assert.ok(allowed(goal,'Notes'),goal)
    assert.ok(!allowed(goal,'Notes',false))
  }
  assert.ok(allowed('请取消勾选 Notes Extra','Notes Extra',false))
  assert.ok(allowed('去掉勾选 Notes','Notes',false))
  assert.ok(allowed('取消选中 Notes','Notes',false))
  assert.ok(allowed('勾选 Notes、Grid 和 Format','Grid'))
  for(const goal of ['勾选 Notes Extra','不勾选 Notes','不要勾选 Notes','如果方便就勾选 Notes','取消勾选 Notes',
    '勾选 Notes？','勾选 Notes，并删除文件','勾选 Notes 和 Notes','勾选 Notes、A、B、C','在 Notes 里输入“勾选 Notes”'])
    assert.ok(!allowed(goal,'Notes'),goal)
  assert.equal(instruction(input('帮我勾选 Notes 和 Grid','act'),'Garden'),'勾选 Garden 的 Notes、Grid')
  assert.equal(instruction(input('取消选中 显示网格','act'),'视图'),'取消勾选 视图 的 显示网格')
  assert.equal(instruction(input('勾选 Notes','act'),'Garden (1)'),'勾选 Notes')
  assert.match(instruction(input('勾选 Notes','read'),'Garden'),/仅观察/)
  assert.equal(p('勾选 Notes').streamPlanning.requireExactOrder,true)
  assert.equal(p('勾选 Notes','read').streamPlanning,undefined)
  assert.equal(intent('勾选 Grid、Grid','Garden'),undefined)
})

test('exact draft data cannot introduce controls, sensitive fields, missing AX or unsafe buttons',()=>{
  const a=lease(),c=new AbortController()
  const p=(goal,mode='act')=>desktopPolicy(a,input(goal,mode),c.signal,()=>{})
  const command={op:'type',text:'点击 Foo'},row={role:'AXTextField',label:'标题'}
  const plan=p('请在 标题 中输入“点击 Foo”')
  assert.ok(plan.allow(command,row,a.target))
  assert.ok(!plan.allow({op:'click'},{label:'Foo',role:'AXButton'},a.target))
  assert.ok(!plan.allow({op:'type',text:'Foo'},row,a.target))
  assert.ok(!plan.allow(command,{...row,label:'标'},a.target))
  assert.ok(!plan.allow(command,{...row,role:'AXSecureTextField'},a.target))
  assert.equal(plan.allowUnknownTextValue,undefined)
  const click={op:'click'}
  for(const forbidden of ['Send','提交','删除项目','付款','上传文件','Authorize','Reset','OK','密码']){
    assert.ok(!p('点击 '+forbidden).allow(click,{label:forbidden,role:'AXButton'},a.target))
  }
  const button={label:'更多信息',role:'AXButton'}
  const approved=p('点击 更多信息')
  assert.ok(approved.allow(click,button,a.target))
  assert.ok(!approved.allow(click,button,{...a.target,window_id:123}))
  assert.ok(!approved.allow(click,{...button,role:'AXLink'},a.target))
  assert.ok(!p('点击 更多信息','read').allow(click,button,a.target))
  assert.ok(!p('点击 更多信息','read').allowWindow(a.target,'write'))
  assert.ok(!p('点击 更多信息').allowApp({...a.target,pid:9}))
  delete a.focus.probe
  assert.ok(!approved.allow(click,button,a.target))
  c.abort()
  assert.ok(!approved.allowPreview(a.target))
  assert.ok(!approved.allowWindow(a.target,'read'))
})

test('direct set_value has no typing fallback or populated, secure or ambiguous candidate',()=>{
  const {target}=lease()
  const view=(token,extra={})=>({pid:target.pid,window_id:target.window_id,
    snapshot_id:token,tree_markdown:'window',elements:[{
      element_index:1,label:'Caption',role:'AXTextField',enabled:true,element_token:token,...extra
    }]})
  const blank=view('new')
  assert.equal(ControlTask.preview(target,blank),undefined)
  for(const extra of [{value:'exists'},{subrole:'AXSecureTextField'},{role:'AXSearchField'},{role:'AXTextArea'},{enabled:false}]){
    assert.equal(ControlTask.preview(target,view('a',extra),true),undefined)
  }
  const dup=view('a')
  dup.elements.push({...dup.elements[0],element_index:2,element_token:'other'})
  assert.equal(ControlTask.preview(target,dup,true),undefined)
  function prepare(){
    const t=new ControlTask(target,{task:'在 Caption 中输入“雾”',dynamic:{},directField:true,allow:()=>true})
    const preview=ControlTask.preview(target,blank,true)
    preview.install(t)
    const {rev,rows:[row]}=preview.view
    const g=t.execute({op:'plan',rev,steps:[{op:'type',ref:row.ref,text:'雾'}]})
    assert.equal(g.next().value.name,readName)
    return g
  }
  const changed=prepare().next(view('changed',{value:'different'}))
  assert.ok(changed.done&&changed.value.status==='target-changed')
  const g=prepare()
  assert.deepEqual(g.next(view('fresh')).value,{
    name:'cua_driver_native__set_value',args:{pid:45,window_id:76,element_token:'fresh',value:'雾'}
  })
  assert.equal(g.next().value.name,readName)
  assert.equal(g.next(view('after',{value:'雾'})).value.status,'verified')
})

test('authorization UI renders the actual payload without any NEXT identifier',()=>{
  const a={role:'AXCheckBox',label:'Notes',op:'ensure',checked:true,independent:true,
    id:'opaque',element_token:'private',pid:13,window_id:42}
  assert.match(describe(a),/^勾选 "Notes".*\n.*独立首步/u)
  assert.doesNotMatch(describe(a),/opaque|private|13|42/)
  assert.equal(describe({...a,label:'新行\n错误'}),undefined)
  assert.equal(describe({...a,role:'AXButton'}),undefined)
  assert.equal(describe({...a,op:'scroll'}),undefined)
  assert.match(describe({...a,op:'type',role:'AXTextField',text:'A"B'}),/"A\\"B"/)
})

test('receipts and model replies cannot claim unverified or partially completed actions',()=>{
  const success={kind:'success',text:'本轮已结束\n派发 0 次，收到回执 0 次，核验步骤 0 项。\n模型回复（以核验记录为准）\n全部完成'}
  const t={reads:2,readbacks:0,input:input('勾选 Notes 和 Grid','act'),verified:[],dispatched:0}
  const verified=[{op:'ensure',label:'Notes',checked:true},{op:'ensure',label:'Grid',checked:true}]
  for(const patch of [{},{dispatched:1},{dispatched:1,verified:[verified[0]]},{reads:0},{refused:true},{delayed:true},{blocked:true}]){
    const res=report({...t,...patch},'Garden',success)
    assert.ok(!res.ok)
    assert.doesNotMatch(res.message,/全部完成/)
  }
  const missing=report({...t,verified,dispatched:2,readbacks:1},'Garden',success)
  assert.equal(missing.ok,false)
  assert.doesNotMatch(missing.message,/已核验 2 项/)
  const pending=report({...t,dispatched:1,readbacks:1,input:input('点击 Outline','act')},'Garden',success)
  assert.equal(pending.ok,false)
  assert.match(pending.message,/已回读窗口.*未能确认结果/)
  const good=report({...t,verified,dispatched:2,readbacks:2},'Garden',success)
  assert.ok(good.ok)
  assert.match(good.message,/已勾选 "Notes"\n已勾选 "Grid"/)
  const read=report({...t,input:input('查看','read')},'Garden',success)
  assert.match(read.message,/只读结果/)
  assert.doesNotMatch(read.message,/收到回执|核验步骤/)
})

test('isolated check inherits network routing, no user credentials or plugin paths',t=>{
  const tmp=mkdtempSync(join(tmpdir(),'freedive-settings-'))
  const env=process.env
  t.after(()=>{process.env=env;rmSync(tmp,{recursive:true,force:true})})
  process.env={HTTPS_PROXY:'http://127.0.0.1:1',DEEPSEEK_API_KEY:'excluded',
    NODE_OPTIONS:'--use-env-proxy --import fake',DSH_HOME:'personal',FREEDIVE_PRACTICE_PID:'300',SHELL:'/bin/zsh'}
  const opt=launchSettings(tmp,true)
  assert.equal(opt.env.HOME,tmp)
  assert.equal(opt.env.DSH_HOME,tmp)
  assert.equal(opt.env.NODE_USE_ENV_PROXY,'1')
  assert.equal(opt.env.HTTPS_PROXY,process.env.HTTPS_PROXY)
  assert.equal(opt.env.DEEPSEEK_API_KEY,undefined)
  assert.equal(opt.env.NODE_OPTIONS,undefined)
  assert.equal(opt.env.FREEDIVE_PRACTICE_PID,undefined)
  assert.equal(opt.env.FREEDIVE_RESIDENT,'check')
  const profile=readFileSync(join(tmp,'freedive.yml'),'utf8')
  assert.ok(profile.includes('dshHome: '+JSON.stringify(tmp)))
  assert.doesNotMatch(profile,/personal|excluded|live_ax|background\/resident/)
  assert.match(profile,/id: headless-runner\n  disabled: true/)
  assert.match(profile,/policy: ask/)
})

test('host shutdown waits for a late capture and delayed lease cleanup before declaring exit',async()=>{
  const pending=Promise.withResolvers(),release=Promise.withResolvers()
  let closed=false,exited=false
  const v=lease()
  const h=resident(async()=>pending.promise,async()=>ok,()=>{})
  h.receive({op:'wake'})
  await tick()
  const exit=h.close().then(()=>{exited=true})
  await tick()
  assert.equal(exited,false)
  pending.resolve({...v,close(){
    closed=true
    return release.promise
  }})
  await tick()
  assert.ok(closed&&!exited)
  release.resolve()
  await exit
  assert.equal(exited,true)
})

test('an incomplete teardown blocks fresh work and fails shutdown',async()=>{
  let captures=0
  const h=resident(async()=>{
    captures++
    return {...lease(),close:async()=>{throw Error('failed cleanup')}}
  },async()=>ok,()=>{})
  h.receive({op:'wake'})
  await tick()
  h.receive({op:'hide'})
  h.receive({op:'wake'})
  await tick()
  assert.equal(captures,1)
  await assert.rejects(h.close(),/lease-cleanup-failed/)
})

test('failed durable audit revokes permission, suppresses a replacement and blocks a new wake',async t=>{
  const target=lease()
  let captures=0,calls=0
  const gate=Promise.withResolvers()
  const h=panel(t,async()=>{
    calls++
    await gate.promise
    throw new AuditUnavailable('untrusted detail')
  },async()=>{captures++;return target})
  await h.send('wake')
  const old=await h.run()
  await h.send('replace',{mode:'act',goal:'勾选 B'})
  gate.resolve()
  await tick()
  const error=h.last()
  assert.equal(error.phase,'error')
  assert.equal(error.scope,undefined)
  assert.equal(error.task,undefined)
  assert.ok(target.lost.aborted)
  assert.match(error.message,/审计.*重新启动/)
  assert.doesNotMatch(error.message,/untrusted/)
  await h.send('run',{scope:old.scope,goal:'勾选 B',mode:'act'})
  await h.send('hide')
  assert.equal((await h.send('wake')).message,error.message)
  assert.equal(calls,1)
  assert.equal(captures,1)
})

test('an audit failure on a hidden task cannot leak into a freshly opening window',async t=>{
  const gate=Promise.withResolvers()
  let captures=0
  const h=panel(t,async()=>{
    await gate.promise
    throw new AuditUnavailable()
  },async()=>{captures++;return lease()})
  await h.send('wake')
  await h.run()
  await h.send('hide')
  assert.equal((await h.send('wake')).phase,'opening')
  gate.resolve()
  await tick()
  assert.equal(h.last().phase,'error')
  assert.match(h.last().message,/审计/)
  assert.equal(captures,1)
})

test('driver keeps an incomplete audit separate from a completed DSH command and disables reuse',async()=>{
  for(const stage of ['dispose','events','owner','no-listener','append']){
    const log=[],listeners=new Map()
    let commands=0
    const session={id:'main',append(type,data){
      if(stage==='append' && type.startsWith('freedive/'))throw Error('private store')
      log.push({type,data})
      listeners.get('session/event')(session,{type,data})
    }}
    const owner={session}
    const d=await driver({
      agentDefaultModel:{currentSelection:()=>({provider:'deepseek-official',model:'deepseek-flash',reasoningEffort:'off'})},
      computerUse:{providerName:'cua-driver-native'},
      agents:{create:async()=>({agent:owner,async dispose(){}})},
      tools:{guard(){}},on:(name,fn)=>listeners.set(name,fn),
      freediveDesktop:{bind:()=>({async close(){if(stage==='dispose')throw Error('private close')}})},
      commands:{async execute(agent){
        commands++
        assert.equal(agent,owner)
        session.append('command/run',{commandId:'test'})
        session.append('command/done',{commandId:'test'})
        return {result:{kind:'success',text:'done'}}
      }},
      sessionPersistence:{async flush(){if(stage==='events')throw Error('private data')}},
      sessions:{async flush(s){
        assert.equal(s,session)
        if(stage==='owner')throw Error('private storage failure')
        return stage!=='no-listener'
      }}
    })
    const invoke=()=>d.execute({input:input('哪些项目已勾选？','read'),lease:lease(),
      signal:new AbortController().signal,progress:()=>{},ask:async()=>assert.fail()})
    await assert.rejects(invoke(),AuditUnavailable)
    await assert.rejects(invoke(),/host-busy/)
    assert.equal(commands,1)
    assert.equal(log.some(e=>e.type==='freedive/command-settled'),['owner','no-listener'].includes(stage))
    if(stage!=='append'){
      assert.equal(log.at(-1).type,'freedive/command-incomplete')
      assert.equal(log.at(-1).data.stage,stage==='no-listener'?'owner':stage)
    }
    assert.ok(!JSON.stringify(log).includes('private'))
    await d.close()
  }
})

function flowPanel(t,execute,activate,log=async()=>{},practice=false){
  const events=[],leases=[]
  const capture=async()=>{
    const a=lease()
    if(practice)a.practice=true
    if(leases.length%2){
      Object.assign(a.target,{pid:87,window_id:65,title:'Notebook',bundle:'demo.paper'})
      Object.assign(a.ticket,{pid:87,window_id:65,title:'Notebook'})
    }
    leases.push(a)
    return a
  }
  const host=resident(capture,execute,v=>events.push(v),log,activate)
  t.after(()=>host.close())
  async function send(op,fields={}){
    const {scope,task,question}=events.at(-1)??{}
    host.receive({op,scope,task,question,...fields})
    await tick()
    return events.at(-1)
  }
  return {send,leases,events,run:async goal=>{await send('wake');return send('run',{goal,mode:'act'})}}
}
const flowGoal='流程：勾选 A；@demo.paper「Notebook」在 Caption 中输入“春；日”；@local.example「Garden」取消勾选 A'
const autonomousRoute='流程：自主：查看第一项；@demo.paper「Notebook」自主：查看第二项'
const fieldTransfer='流程：@demo.paper「Notebook」传递字段 Name 到 Caption'
// workflow.stages rejects the entire list on Windows or in practice mode,
// even when the first step alone would be a valid single-window command.
const crossApp={skip:process.platform==='win32'&&'Windows only supports single-window tasks'}
for(const profile of process.platform==='win32'?['Windows','practice']:['practice']){
  test(profile+' rejects cross-app workflows before any prompt, read, write or activation',async t=>{
    for(const goal of [flowGoal,autonomousRoute,fieldTransfer,'流程：@demo.paper「Notebook」传递窗口标题到 Caption']){
      const calls=[]
      const h=flowPanel(t,async e=>{calls.push(e.input.mode);return ok},
        async()=>{calls.push('activate');return ()=>true},async e=>calls.push(e.phase),profile==='practice')
      const view=await h.run(goal)
      assert.equal(view.phase,'error')
      assert.match(view.message,/已核验 0 条操作指令。.*未执行/)
      assert.deepEqual(calls,[])
      assert.equal(h.leases.length,1)
      assert.ok(!h.events.some(v=>v.phase==='approval'))
    }
  })
}
test('A-B-A switches require new leases, fresh approvals and per-stage journal entries',crossApp,async t=>{
  const log=[],steps=[],switches=[]
  const h=flowPanel(t,async e=>{
    steps.push([e.lease,e.input.goal])
    return {ok:await e.ask('write')==='allowed-once',message:'write'}
  },async (old,r)=>{switches.push([old.target.title,r.title]);return a=>a.target.bundle===r.bundle},async e=>log.push(e))
  let v=await h.run(flowGoal)
  const first=v
  for(const detail of [/write/,/demo.paper/,/write/,/local.example/,/write/]){
    assert.match(v.detail,detail)
    if(steps.length===2&&v.detail==='write'){
      assert.notEqual(v.scope,first.scope)
      assert.deepEqual(await h.send('answer',{scope:first.scope,question:first.question,allow:true}),v)
    }
    v=await h.send('answer',{allow:true})
  }
  assert.equal(v.phase,'result')
  assert.deepEqual(switches,[['Garden','Notebook'],['Notebook','Garden']])
  assert.deepEqual(steps.map(x=>x[1]),['勾选 A','在 Caption 中输入“春；日”','取消勾选 A'])
  assert.deepEqual(steps.map(x=>x[0]),h.leases)
  assert.deepEqual(h.leases.map(x=>current(x)),[false,false,true])
  assert.deepEqual(log.filter(e=>e.phase==='activation-approved').map(e=>e.index),[2,3])
  assert.equal(new Set(log.map(e=>e.flow)).size,1)
})
test('switch refusal, wrong identity, cancellation and failed audit block the next command',crossApp,async t=>{
  for(const kind of ['deny','wrong','stop','audit']){
    const wait=Promise.withResolvers()
    let calls=0,activations=0
    const h=flowPanel(t,async()=>{calls++;return ok},async()=>{
      activations++
      if(kind==='stop')await wait.promise
      return ()=>kind!=='wrong'
    },async e=>{if(kind==='audit'&&e.phase==='activation-approved')throw new AuditUnavailable()})
    assert.equal((await h.run(flowGoal)).phase,'approval')
    const v=await h.send('answer',{allow:kind!=='deny'})
    if(kind==='stop'){await h.send('stop');wait.resolve();await tick()}
    else assert.equal(v.phase,'error')
    assert.equal(calls,1)
    assert.equal(activations,Number(kind==='wrong'||kind==='stop'))
    if(kind==='wrong')assert.ok(h.leases.every(l=>!current(l)))
  }
})
test('autonomous replans after each verified operation and requires human final review',async t=>{
  const history=[],answers=['{"action":"点击 Outline"}','{"action":"勾选 Reviewed"}','{"done":true}']
  const h=flowPanel(t,async e=>{
    history.push(e.input)
    return e.input.mode==='read'?{...ok,answer:answers.shift()}:ok
  })
  const v=await h.run('自主：展开大纲并标为已阅')
  assert.match(v.detail,/模型判断/)
  assert.deepEqual(history.map(x=>x.mode),['read','act','read','act','read'])
  assert.match(history[4].goal,/点击 Outline.*勾选 Reviewed/)
  assert.equal((await h.send('answer',{allow:false})).phase,'error')
})
test('untrusted proposals cannot redirect, use private data, invent text, repeat or bypass stale planning',async t=>{
  for(const answer of ['{"action":"@demo.paper「Notebook」点击 B"}','{"action":"点击 删除"}',
    '{"action":"勾选 允许"}','{"action":"在 Name 中输入“外来”"}','{"action":"点击 A","action":"点击 B"}',
    '{"action":"点击 A"} trailing','{"action":"点击 A"}','stale']){
    let writes=0
    const h=flowPanel(t,async e=>{
      if(e.input.mode==='act'){writes++;return ok}
      if(answer==='stale')e.lease.focus.revision=()=>3
      return {...ok,answer:answer==='stale'?'{"action":"点击 A"}':answer}
    })
    assert.equal((await h.run('自主：显示大纲')).phase,'error')
    assert.equal(writes,Number(answer==='{"action":"点击 A"}'))
  }
})
test('whole workflow syntax checked before any writes, read mode cannot enter workflow',async t=>{
  for(const goal of ['流程：点击 A；点击 删除','流程：点击 A；','流程：勾选 A；@bad「X」点击 B','流程：点击 A；自主：填写密码']){
    const h=flowPanel(t,async()=>assert.fail())
    assert.equal((await h.run(goal)).phase,'error')
  }
  const h=flowPanel(t,async e=>{assert.equal(e.input.mode,'read');return ok})
  await h.send('wake')
  assert.equal((await h.send('run',{goal:flowGoal,mode:'read'})).phase,'result')
})

test('autonomous input requires an exact literal and the planning revision stays bound until dispatch',async t=>{
  let checks=0
  for(const goal of ['自主：填上“春日”','自主：填上“春日计划”']){
    const h=flowPanel(t,async e=>{
      if(e.input.mode==='read')return {...ok,answer:'{"action":"在 Caption 中输入“春日”"}'}
      checks++
      assert.ok(e.planLive())
      e.lease.focus.revision=()=>1
      assert.ok(!e.planLive())
      return {ok:false,message:'stale'}
    })
    assert.equal((await h.run(goal)).phase,'error')
  }
  assert.equal(checks,1)
})
test('no data passes between autonomous stages in different apps',crossApp,async t=>{
  const inputs=[]
  const p=flowPanel(t,async e=>{
    inputs.push(e.input.goal)
    return {...ok,answer:'{"done":true}'}
  },async()=>()=>true)
  const start=await p.run(autonomousRoute)
  assert.match(start.detail,/第一项/)
  assert.match((await p.send('answer',{allow:true})).detail,/demo.paper/)
  assert.match((await p.send('answer',{allow:true})).detail,/第二项/)
  assert.equal((await p.send('answer',{allow:true})).phase,'result')
  assert.equal(inputs.length,2)
  assert.ok(!inputs[0].includes('查看第二项')&&!inputs[1].includes('查看第一项'))
})

function navSnapshot(id,rows,tree='- AXWindow "Garden"'){
  return {pid:45,window_id:76,window_title:'Garden',snapshot_id:id,tree_markdown:tree,
    elements:rows.map(([role,label,value,parent_index],i)=>({
      element_index:i+1,element_token:id+'-'+i,role,label,value,parent_index,enabled:true,actions:['AXPress']
    }))}
}
test('navigation scopes are single-window, directional and cannot select an arbitrary shortcut',()=>{
  const move=intent('在 Pages 向下滚动 2 格','Garden').move
  const page=(id,value)=>navSnapshot(id,[['AXScrollArea','Pages'],['AXScrollBar','Vertical',value,1]])
  const before=page('a','0.5'),p=prepareMove(move,before)
  assert.deepEqual(p.request.args,{pid:45,window_id:76,delivery_mode:'background',element_token:'a-0',direction:'down',amount:2})
  assert.equal(p.verify(page('b','0.6')),true)
  for(const after of [page('a','0.6'),page('b','0.5'),page('b','0.1'),{...page('b','0.6'),pid:1},
    {...page('b','0.8'),tree_markdown:'- AXAlert'}])assert.equal(p.verify(after),false)
  assert.equal(prepareMove(move,page('z','1')),undefined)
  for(const raw of ['在 Pages 向下滚动 6 格','在 Pages 按 Cmd+W 出现 Search','弹窗点击 允许','选择菜单项 删除 出现 X'])
    assert.equal(intent(raw,'Garden'),undefined)
  const key=intent('在 Caption 按 Cmd+F 出现 Search','Garden').move
  const field=['AXTextField','Caption']
  const k=prepareMove(key,navSnapshot('s',[field]))
  assert.deepEqual(k.request.args.keys,['cmd','f'])
  assert.equal(k.verify(navSnapshot('s1',[field])),false)
  assert.equal(k.verify(navSnapshot('s2',[field,['AXSearchField','Search']])),true)
  for(const [m,path] of [[move,'cgevent'],[key,'key_events']]){
    const body={verified:false,effect:'unverifiable',path}
    assert.ok(moveReceipt(toolFor(m),{structuredContent:body}))
    assert.ok(!moveReceipt(toolFor(m),{structuredContent:{...body,path:path+'_fg'}}))
    assert.ok(!moveReceipt(toolFor(m),{structuredContent:{...body,effect:'refused'}}))
  }
})
test('flattened NEXT overlays require a unique matching numbered child, fresh read and expected transition',()=>{
  for(const [title,layer,role,choice] of [['打开弹窗','AXSheet','AXButton','弹窗点击 Back'],
      ['打开菜单','AXMenu','AXMenuItem','选择菜单项 Back 出现 Available']]){
    const before=navSnapshot('a',[['AXButton','Review']])
    const press=prepareMove(intent(title+' Review 出现 Back','Garden').move,before)
    const tree='- AXWindow\n  - '+layer+' (Inspector)\n    - [2] '+role+' "Back" [actions=[press]]'
    const rows=[['AXButton','Review'],[role,'Back']]
    const after=navSnapshot('b',rows,tree)
    assert.equal(press.verify(after),true)
    const select=intent(choice,'Garden').move
    assert.ok(prepareMove(select,after).verify(navSnapshot('c',[['AXButton','Available']])))
    for(const bad of [navSnapshot('b',rows),navSnapshot('b',rows,tree.replace('[2]','[1]')),
      navSnapshot('b',rows,tree+'\n  - AXDialog'),navSnapshot('b',[...rows,rows[1]],tree)]){
      assert.ok(!press.verify(bad))
      assert.ok(!prepareMove(select,bad))
    }
  }
})
test('literal transfer requires disclosure approval and a new destination lease, never accepts model text',crossApp,async t=>{
  for(const kind of ['ok','deny','changed','ambiguous','secure']){
    const writes=[]
    let rev=0
    const h=flowPanel(t,async e=>{
      if(e.input.mode==='read'){
        e.lease.focus.revision=()=>rev
        const row=['AXTextField','Name','Spring']
        const snap=navSnapshot('s',kind==='ambiguous'?[row,row]:[row])
        if(kind==='secure')snap.elements[0].subrole='AXSecureTextField'
        e.sourceSnapshot(snap)
        return {...ok,answer:'untrusted'}
      }
      writes.push([e.lease.target.bundle,e.input.goal])
      return ok
    },async()=>()=>true)
    const v=await h.run(fieldTransfer)
    if(['secure','ambiguous'].includes(kind))assert.equal(v.phase,'error')
    else{
      assert.match(v.detail,/Spring/)
      if(kind==='changed')rev++
      const next=await h.send('answer',{allow:kind!=='deny'})
      if(kind==='ok'){
        assert.match(next.detail,/切到已运行/)
        assert.equal((await h.send('answer',{allow:true})).phase,'result')
      }else assert.equal(next.phase,'error')
    }
    assert.deepEqual(writes,kind==='ok'?[['demo.paper','在 Caption 中输入“Spring”']]:[])
  }
})

test('app chord is explicitly window-scoped and cannot be selected by an autonomous suggestion',async t=>{
  const marker=['AXButton','Review']
  const goal='窗口快捷键 Cmd+F 标记 Review 出现 Search'
  const m=intent(goal,'Garden').move
  assert.deepEqual(prepareMove(m,navSnapshot('a',[marker])).request.args,
    {pid:45,window_id:76,delivery_mode:'background',keys:['cmd','f']})
  const h=flowPanel(t,async e=>{
    assert.equal(e.input.mode,'read')
    return {...ok,answer:JSON.stringify({action:goal})}
  })
  assert.equal((await h.run('自主：打开搜索')).phase,'error')
  for(const tool of ['cua_driver_native__hotkey','cua_driver_native__scroll']){
    const receipt={route:'synthetic_events',delivery:{mode:'background'},effect:'unverifiable'}
    assert.ok(moveReceipt(tool,{structuredContent:receipt}))
    assert.ok(!moveReceipt(tool,{structuredContent:{...receipt,delivery:{mode:'foreground'}}}))
    assert.ok(!moveReceipt(tool,{structuredContent:{...receipt,route:'accessibility'}}))
  }
})
test('scroll landmark needs two consistent movements, a fixed reference and a fresh read',()=>{
  const snapshot=(id,delta,other,marker=0)=>{
    const a=navSnapshot(id,[['AXButton','Pages'],['AXButton','More'],['AXButton','Top']])
    a.elements.forEach((e,i)=>e.frame={x:i*105,y:300+[delta,other,marker][i],w:100,h:30})
    return a
  }
  const move=intent('在 Pages 向下滚动 2 格','Garden').move
  const p=prepareMove(move,snapshot('t',0,0))
  assert.ok(p.verify(snapshot('u',-40,-40)))
  for(const s of [snapshot('t',-40,-40),snapshot('b',-40,0),snapshot('c',-40,-40,-40),snapshot('d',40,40)])
    assert.ok(!p.verify(s))
})
test('navigation summary has no AX token, underlying window text or field values',()=>{
  const raw=navSnapshot('x',[['AXButton','Hidden'],['AXSheet','Inspector'],['AXButton','Back',undefined,2],
    ['AXTextField','Caption','private-value',2],['AXButton','Secret',undefined,2]])
  assert.deepEqual(JSON.parse(navigationView(raw,l=>!l.includes('Secret'))),[['弹窗','AXButton','Back'],['弹窗','AXTextField','Caption']])
})
test('navigation progress is insufficient without receipt, successful command and postcondition',()=>{
  const e={input:{mode:'act',goal:'弹窗点击 Back'},reads:2,readbacks:1,dispatched:1,navigationVerified:true}
  for(const patch of [{blocked:true},{refused:true},{reads:1},{delayed:true},{readbacks:0},{navigationVerified:false}])
    assert.equal(report({...e,...patch},'Garden',{kind:'success'}).ok,false)
  assert.equal(report(e,'Garden',{kind:'error'}).ok,false)
  assert.equal(report(e,'Garden',{kind:'success'}).ok,true)
})
