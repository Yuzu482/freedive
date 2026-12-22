import { test } from 'node:test'
import assert from 'node:assert/strict'
import { registerHooks } from 'node:module'
const base = new URL('../src/host/',import.meta.url).href
const hooks = registerHooks({
  resolve(spec,ctx,next){
    if(ctx.parentURL?.startsWith(base) && spec.startsWith('./') && spec.endsWith('.js'))
      return next(spec.slice(0,-3)+'.ts',ctx)
    return next(spec,ctx)
  },
})
const { executorHost,streamPrompt } = await import('../src/host/executor-session.ts')
const { desktopBindings,lightInstructions }=await import('../src/host/light-ptc.ts')
const { renderToolsSdk }=await import('@deepseek-ai/dsh-tool-registry-ptc')
hooks.deregister()

const target = {pid:2,window_id:8}
const selection = {provider:'deepseek-official',model:'deepseek-flash'}
function fixture(listModels){
  const sessions = []
  const ctx = {
    llm:{listModels},
    freedivePtc:{
      bind(agent,window,auth){
        if(sessions.some(a=>a.bound && a.window.window_id===window.window_id)) throw Error('locked')
        Object.assign(agent,{bound:true,window,auth})
      },
      bound:a=>a.bound, stop(a){a.stops++},
    },
    agents:{
      async create({sessionId,setup}){
        const events=[]
        const a={
          stops:0, disposed:0,
          session:{id:sessionId,get seq(){return events.length},readEvents:async from=>events.slice(from)},
          followup(message){
            const text=message.content[0].text
            a.grant=a.auth(text)
            events.push({type:'assistant/message',data:{message:{content:[{type:'text',text}]}}},
              {type:'turn/end',data:{reason:{kind:a.reason??'completed'}}})
          },
          whenIdle:async()=>a.wait,
        }
        setup({on(key,fn){if(key==='system-prompt/assemble')a.assemble=fn},tools:{restrict({allow}){a.allow=allow}}})
        sessions.push(a)
        return {agent:a,async dispose(){a.disposed++;a.bound=false}}
      },
    },
  }
  return {sessions,ctx,host:executorHost(ctx,selection,'/isolated')}
}

test('preflight coalesces only inflight discovery and never blocks a turn',async()=>{
  const gate=Promise.withResolvers()
  let calls=0
  const {host,ctx}=fixture(async route=>{
    assert.equal(route,selection.provider)
    if(++calls===1)return gate.promise
    throw Error('offline')
  })
  const p=host.prewarm()
  assert.equal(host.prewarm(),p)
  const a=await host.open(target)
  assert.equal(await a.submit('test',{}),'test')
  gate.resolve([{id:selection.model}])
  assert.equal(await p,true)
  assert.equal(await host.prewarm(),false)
  assert.equal(await executorHost(ctx,{...selection,provider:'other'},'/').prewarm(),false)
  assert.equal(calls,2)
  await a.close()
})

test('live turns have distinct grants, incremental results and isolated owners',async()=>{
  const {host,sessions}=fixture()
  const a=await host.open(target)
  const b=await host.open({...target,window_id:9})
  assert.notEqual(a.sessionId,b.sessionId)
  const [left,right]=sessions
  assert.ok(left.allow.includes('freedive_step'))
  assert.ok(!left.allow.includes('bash'))
  const gate=Promise.withResolvers()
  left.wait=gate.promise
  const first=a.submit('A',{task:'one'})
  await assert.rejects(a.submit('B',{}),/busy-session/)
  assert.equal(left.auth('A'),undefined)
  assert.equal(await b.submit('B',{task:'two'}),'B')
  assert.equal(right.grant.task,'two')
  assert.equal(left.grant.task,'one')
  gate.resolve()
  assert.equal(await first,'A')
  assert.equal(await a.submit('A2',{task:'new'}),'A2')
  assert.equal(left.grant.task,'new')
  assert.equal(left.stops,2)
  await assert.rejects(host.open(target),/locked/)
  assert.equal(sessions[2].disposed,1)
  await Promise.all([a.close(),a.close()])
  assert.equal(left.disposed,1)
  await assert.rejects(a.submit('again',{}),/closed-session/)
  assert.ok(right.bound)
  await b.close()
})

test('cancellation, mismatched instructions and incomplete turns fail closed',async()=>{
  const {host,sessions}=fixture()
  await assert.rejects(host.open({...target,pid:0}),/invalid-window/)
  const controller=new AbortController()
  const a=await host.open(target,controller.signal)
  const gate=Promise.withResolvers()
  sessions[0].wait=gate.promise
  const p=a.submit('A',{})
  controller.abort()
  gate.resolve()
  await assert.rejects(p,/incomplete-turn/)
  await a.close()
  assert.equal(sessions[0].disposed,1)
  const b=await host.open(target)
  sessions[1].reason='max-tokens'
  await assert.rejects(b.submit('B',{}),/incomplete-turn/)
  assert.equal(sessions[1].disposed,1)
  const c=await host.open(target)
  sessions[2].followup=()=>{
    assert.equal(sessions[2].auth('other'),undefined)
    assert.equal(sessions[2].auth('C'),undefined)
  }
  await assert.rejects(c.submit('C',{}),/incomplete-turn/)
})

test('submitTask keeps the user goal separate from protocol and defaults to restricted candidates',async()=>{
  const {host,sessions}=fixture()
  const a=await host.open(target)
  const allow=()=>false
  const goal='只勾选尚未打开的选项'
  await assert.rejects(a.submitTask(' ',{allow}),/empty-instruction/)
  const sent=await a.submitTask(goal,{allow})
  assert.ok(sent.endsWith(goal))
  assert.match(sent,/"op":"plan"/)
  const grant=sessions[0].grant
  assert.equal(grant.task,goal)
  assert.equal(grant.allow,allow)
  assert.equal(grant.dynamic.allowUnknownTextValue,false)
  assert.equal(grant.dynamic.allowSheetButtons,false)
  assert.equal(grant.planning,undefined)
  await a.close()
})

test('partial rejection returns host evidence even if the model repeats the old observation',async()=>{
  const {host,sessions}=fixture()
  const a=await host.open(target)
  const agent=sessions[0]
  const send=agent.followup
  agent.followup=message=>{
    send(message)
    agent.grant.dynamic.onState({phase:'rejected',progress:[{op:'ensure',label:'Travel',checked:true,status:'verified'}]})
  }
  const reply=await a.submitTask('old observation',{allow:()=>true,onState(s){s.progress.length=0}})
  assert.match(reply,/审批未通过.*Travel.*已勾选/)
  assert.doesNotMatch(reply,/old observation/)
  await a.close()
})

test('desktop requires an explicit policy and exposes only dynamic submission',async()=>{
  const {host,ctx,sessions}=fixture()
  await assert.rejects(host.openDesktop({}),/missing-desktop-policy/)
  assert.equal(sessions.length,0)
  ctx.freedivePtc.bindDesktop=(a,policy,auth)=>Object.assign(a,{bound:true,policy,auth})
  const s=await host.openDesktop({allowApp:()=>true,allowWindow:()=>false,allow:()=>false})
  assert.equal(s.submit,undefined)
  const text=await s.submitTask('打开音乐')
  assert.match(text,/多窗口模式/)
  assert.ok(sessions[0].allow.includes('cua_driver_native__list_apps'))
  assert.ok(sessions[0].allow.includes('cua_driver_native__list_windows'))
  assert.ok(!sessions[0].allow.includes('cua_driver_native__press_key'))
  await s.close()
})

function wakeFixture() {
  const f=fixture()
  let allowed=true
  f.ctx.freedivePtc.bindDesktop=(a,policy,auth)=>Object.assign(a,{bound:true,policy,auth})
  const policy={allowApp:()=>allowed,allowWindow:()=>true,allow:()=>false}
  const dir=()=>({started:performance.now(),entries:[{
    key:'w0123456789',target:{pid:71,window_id:7,title:'Screen',name:'App',bundle:'private'}
  }]})
  return {...f,policy,dir,revoke:()=>{allowed=false}}
}

function presentation(){
  const section=(name,text)=>({name,text,interpolate:false,order:0})
  const sdk=renderToolsSdk(desktopBindings.map(name=>({name,description:'test',parameters:{type:'object'},output:{type:'string'}})))
  return {contexts:[{name:'required'}],variables:{name:'test'},sections:[
    section('tools:sdk',sdk),section('freedive:light-ptc',lightInstructions),
    section('tools:ptc-only','run_code only'),section('host:policy','policy')]}
}

test('prompt projection preserves DSH policy, runtime context, custom SDK suffixes and complete prompts',()=>{
  const p=presentation(), original=structuredClone(p)
  const compact={compactContext:true,compactCommand:true}
  const slim=streamPrompt(p,compact)
  assert.deepEqual(p,original)
  assert.equal(streamPrompt(p,{}),p)
  assert.equal(slim.contexts,p.contexts)
  assert.equal(slim.variables,p.variables)
  assert.deepEqual(slim.sections.slice(2),p.sections.slice(2))
  assert.doesNotMatch(slim.sections[0].text,/ToolArgsMap|cua_driver_native__|freedive_step/)
  assert.match(slim.sections[0].text,/lossless JSON/)
  assert.match(slim.sections[1].text,/Never retry/)
  const pair=streamPrompt(p,{compactCommand:true})
  assert.equal(pair.sections[0],p.sections[0])
  assert.match(pair.sections[1].text,/fd\(rev,id\)/)
  assert.doesNotMatch(pair.sections[1].text,/strict JSON object/)
  for(const patch of [{retire:true},{interpolate:true},{replacement:'custom'},{text:'owned by host'}]){
    const q=presentation()
    Object.assign(q.sections[1],patch)
    assert.equal(streamPrompt(q,compact),q)
  }
  p.sections[0].text+='\nAdditional instructions'
  assert.equal(streamPrompt(p,compact).sections[0],p.sections[0])
  p.sections[3].complete=true
  assert.equal(streamPrompt(p,compact),p)
})

test('only the submitting Agent with an admitted preview can trim its own assembly',async()=>{
  const {host,ctx,sessions,policy,dir}=wakeFixture()
  const ticket={}
  const scoped={...policy,allowPreview:()=>true,focus:{current:()=>ticket,revision:()=>1,confirm:async()=>true,probe:async()=>true},
    streamPlanning:{mode:'independent',allow:()=>true,firstRequest:{compactContext:true,compactCommand:true}}}
  ctx.freedivePtc.preload=async()=>{
    const d=dir()
    const rows=['Jan','Feb'].map((label,i)=>({op:'ensure',role:'AXCheckBox',label,checked:false,ref:'private'+i}))
    d.prediction={ticket,at:performance.now(),revision:1,entry:d.entries[0],controls:{view:{rev:1,rows}}}
    return d
  }
  const a=await host.openDesktop(scoped), b=await host.openDesktop(scoped)
  const [first,second]=sessions
  const p=presentation()
  const args={scope:first,agent:first,session:first.session,toolStep:{agent:first}}
  const present=(patch={},owner=first)=>owner.assemble(p,{...args,...patch},async()=>p)
  assert.equal(await present(),p)
  await a.preload()
  const gate=Promise.withResolvers()
  first.wait=gate.promise
  const result=a.submitTask('勾选 Screen 的 Feb、Jan')
  await new Promise(resolve=>setImmediate(resolve))
  assert.notEqual(await present(),p)
  for(const patch of [{scope:second},{agent:second},{session:second.session},{toolStep:{agent:second}},{toolStep:undefined}])
    assert.equal(await present(patch),p)
  assert.equal(await present({},second),p)
  gate.resolve()
  const prompt=await result
  assert.match(prompt,/await fd\(1,N\)/)
  assert.deepEqual(JSON.parse(prompt.split('\n').at(-1)).rows,[[2,'Feb',true],[1,'Jan',true]])
  assert.equal(await present(),p)
  assert.doesNotMatch(await a.submitTask('勾选 Screen 的 Jan'),/await fd\(1,N\)/)
  await Promise.all([a.close(),b.close()])
})

test('wake coalesces, prompt and authority are one-use and isolated per agent',async()=>{
  const {host,ctx,sessions,policy,dir}=wakeFixture()
  const a=await host.openDesktop(policy), b=await host.openDesktop(policy)
  const gate=Promise.withResolvers()
  let calls=0
  ctx.freedivePtc.preload=agent=>{
    assert.equal(agent,sessions[0])
    calls++
    return gate.promise
  }
  const first=a.preload()
  assert.equal(first,a.preload())
  const task=a.submitTask('My task')
  await assert.rejects(a.submitTask('Other'),/busy-session/)
  assert.doesNotMatch(await b.submitTask('Unrelated'),/w0123456789/)
  gate.resolve(dir())
  assert.equal(await first,true)
  const prompt=await task
  assert.match(prompt,/w0123456789/)
  assert.doesNotMatch(prompt,/private|window_id|pid|先用 await fd/)
  assert.equal(sessions[0].grant.directory.entries.length,1)
  assert.equal(await a.preload(),false)
  assert.doesNotMatch(await a.submitTask('More'),/w0123456789/)
  assert.equal(sessions[0].grant.directory,undefined)
  assert.equal(calls,1)
  await Promise.all([a.close(),b.close()])
})

test('expired, revoked and failed preloads fall back to discovery without leaking titles',async()=>{
  for(const variant of ['expired','revoked','failed']){
    const {host,ctx,sessions,policy,dir,revoke}=wakeFixture()
    ctx.freedivePtc.preload=async()=>{
      if(variant==='failed')throw Error('offline')
      const d=dir()
      if(variant==='expired')d.started-=3100
      return d
    }
    const a=await host.openDesktop(policy)
    await a.preload()
    if(variant==='revoked')revoke()
    const prompt=await a.submitTask('Try')
    assert.match(prompt,/先用 await fd/)
    assert.doesNotMatch(prompt,/Screen|w0123456789/)
    assert.equal(sessions[0].grant.directory,undefined)
    await a.close()
  }
})

test('closing during wake aborts and drains the directory call without submitting',async()=>{
  const {host,ctx,sessions,policy}=wakeFixture()
  ctx.freedivePtc.preload=(_,signal)=>new Promise(resolve=>{
    signal.addEventListener('abort',()=>resolve(undefined),{once:true})
  })
  const a=await host.openDesktop(policy)
  const ready=a.preload()
  const task=a.submitTask('Try')
  await a.close()
  assert.equal(await ready,false)
  await assert.rejects(task,/closed-session/)
  assert.equal(sessions[0].disposed,1)
  assert.equal(sessions[0].grant,undefined)
})
