import {test} from 'node:test'
import assert from 'node:assert/strict'
import {registerHooks} from 'node:module'
const base=new URL('../src/host/',import.meta.url).href
const hooks=registerHooks({resolve(spec,ctx,next){
  return next(ctx.parentURL?.startsWith(base)&&spec.startsWith('./')&&spec.endsWith('.js')?spec.slice(0,-3)+'.ts':spec,ctx)
}})
const {earlyBinding,localPress,localControl}=await import('../src/host/early-binding.ts')
hooks.deregister()

// Use DSH's actual ToolExecutionPipeline. Only the event bus, registry views,
// approval responder and final device call are in memory. No desktop or model.
function environment(options={}){
  const log=[],results=[],writes=[],requests=[]
  let listener,admitted,revoked=false
  const abort=new AbortController()
  const session={append:(name,value)=>log.push([name,value])}
  const agent={session}
  const definition={name:'run_code'}
  const click={name:'cua_driver_native__click'}
  const set={name:'cua_driver_native__set_value'}
  const writer=options.fromText?set:click
  const required=options.fromText?click:set
  const toolStep={agent,declares:item=>item===definition}
  const root={agent,definition,name:definition.name,toolStep,token:{},callId:'owner'}
  const native={agent,toolStep,parent:{token:root.token},definition:writer,rootCallId:root.callId,callId:'native'}
  const action=Object.freeze({pid:101,window_id:9,ordinal:2,label:'Grid',...(options.mode?{mode:options.mode}:{checked:true}),revision:4,ref:'once'})
  const emit=(type,data,subject=session)=>listener(subject,{type,data})
  const approval={async request(req){
    requests.push(req)
    const id='this-approval'
    const ask=()=>emit('approval/asked',{id,callId:req.callId,toolName:req.toolName})
    const decide=(outcome='allowed-once',subject=session,key=id)=>emit('approval/decided',{id:key,outcome},subject)
    if(options.case!=='missing-request')ask()
    switch(options.case){
      case 'duplicate-request':ask();decide();break
      case 'duplicate-decision':decide();decide();break
      case 'wrong-session':decide('allowed-once',{});break
      case 'wrong-id':decide('allowed-once',session,'different');break
      case 'no-event':break
      case 'revoked':decide();revoked=true;break
      case 'cancel':decide();abort.abort();break
      case 'denied':decide('rejected');return 'rejected'
      default:decide()
    }
    // Deliberately report success even for malformed event histories.
    return 'allowed-once'
  }}
  const ctx={
    on:(name,cb)=>{assert.equal(name,'session/event');listener=cb},
    get:name=>name==='approval'&&options.case!=='unavailable'?approval:undefined,
    tools:{
      get:(name,a)=>name===definition.name&&a===agent?definition:undefined,
      checkGuards(exec){
        const reason=binding.guard(exec)
        if(reason)return {kind:'deny',reason}
      }
    },
    async waterfall(_,name,exec,...tail){
      if(name==='tools/pre-execute'){
        if(!binding.admit(exec))return {kind:'deny',reason:'invalid-owner'}
        admitted=exec
        return {kind:'ask'}
      }
      if(name==='tools/execute'&&options.case==='wrapper-forged-result')return {value:true}
      if(name==='tools/execute'&&options.case==='mutated'){
        exec.arguments={...exec.arguments,checked:false}
      }
      if(name==='tools/post-execute'&&options.case==='blocked-result')
        return {kind:'block',feedback:[{type:'text',text:'blocked'}]}
      return tail.at(-1)()
    },
    events:{dispatch:()=>[(_exec,result)=>results.push(result)]}
  }
  const binding=earlyBinding(ctx,options.mode?localControl:localPress)
  const registry={
    declaredBy:step=>step===toolStep,
    bindings:(a,step)=>{
      if(a!==agent || (step&&step!==toolStep))return []
      return [!revoked&&options.missing!==(step?'pinned-native':'live-native')&&writer,
              options.mode&&options.missing!==(step?'pinned-second':'live-second')&&
                (options.case==='changed-second'&&!step?{...required}:required),
              options.missing!==(step?'pinned-local':'live-local')&&binding.tool].filter(Boolean)
    }
  }
  const call={action,current:()=>true,async execute(signal,authorized){
    if(signal.aborted||!authorized())return false
    writes.push(action)
    return true
  }}
  return {native,root,agent,requests,writes,results,log,binding,exec:()=>admitted,
    invoke:()=>binding.invoke({registry},root,native,call,abort.signal)}
}

test('one local action is linked to the original Agent, ToolStep, parent and approval, then expires',async()=>{
  const f=environment()
  assert.equal(await f.invoke(),true)
  assert.equal(f.writes.length,1)
  assert.equal(f.requests.length,1)
  assert.equal(f.requests[0].agent,f.agent)
  assert.equal(f.requests[0].toolName,localPress)
  const id=f.requests[0].callId
  assert.deepEqual(f.log,[
    ['freedive/ax-start',{callId:id,rootCallId:'owner',ownerCallId:'native',ordinal:2}],
    ['freedive/ax-end',{rootCallId:'owner',callId:id,approved:true,entered:true,confirmed:true,ok:true}]
  ])
  const exec=f.exec()
  assert.equal(exec.toolStep,f.root.toolStep)
  assert.equal(f.binding.admit(exec),false)
  assert.equal(f.binding.guard(exec),'expired-or-unapproved-local-press')
  await assert.rejects(f.binding.tool.execute(exec.arguments,exec),/unapproved-local-press/)
  assert.equal(f.writes.length,1)
})

test('foreign Agent, parent, step, remote host or changed root cannot request approval',async()=>{
  for(const bad of [{agent:{}},{parent:{token:{}}},{toolStep:{}},{host:{}},{rootCallId:'other'}]){
    const f=environment()
    Object.assign(f.native,bad)
    assert.equal(await f.invoke(),false)
    assert.equal(f.requests.length+f.writes.length,0)
    assert.equal(f.log[0][1].reason,'scope')
  }
})

test('local and native definitions must both exist in captured and current bindings',async()=>{
  for(const missing of ['pinned-native','live-native','pinned-local','live-local']){
    const f=environment({missing})
    assert.equal(await f.invoke(),false,missing)
    assert.equal(f.requests.length+f.writes.length,0)
    assert.equal(f.log[0][1].reason,missing.endsWith('local')?'binding':'withdrawn')
  }
})

test('a returned grant alone, another session, duplicates, revocation or cancellation never authorize AX',async()=>{
  for(const scenario of ['no-event','wrong-session','wrong-id','duplicate-request','duplicate-decision',
    'missing-request','unavailable','revoked','cancel','denied','mutated','wrapper-forged-result']){
    const f=environment({case:scenario})
    assert.equal(await f.invoke(),false,scenario)
    assert.equal(f.writes.length,0,scenario)
    assert.equal(f.results.length,1,scenario)
    assert.equal(f.log.at(-1)[1].confirmed,false,scenario)
    assert.equal(f.log.at(-1)[1].ok,false,scenario)
  }
})

test('a blocked post-execution result keeps actual confirmation but cannot count as a success',async()=>{
  const f=environment({case:'blocked-result'})
  assert.equal(await f.invoke(),false)
  assert.equal(f.writes.length,1)
  assert.equal(f.log.at(-1)[1].confirmed,true)
  assert.equal(f.log.at(-1)[1].ok,false)
  assert.equal(f.results[0].isError,true)
})

test('AXValue and AXPress continuations require their own unchanged NEXT capabilities',async()=>{
  for(const mode of ['draft','open','close','button']){
    const options={mode,fromText:mode!=='draft'}
    const f=environment(options)
    assert.equal(await f.invoke(),true)
    assert.equal(f.requests[0].toolName,localControl)
    assert.equal(f.writes[0].mode,mode)
    assert.equal(Object.hasOwn(f.writes[0],'text'),false)
    for(const bad of [{missing:'live-second'},{missing:'pinned-second'},{case:'changed-second'}]){
      const g=environment({...options,...bad})
      assert.equal(await g.invoke(),false)
      assert.equal(g.writes.length+g.requests.length,0)
      assert.equal(g.log[0][1].reason,'withdrawn')
    }
    for(const bad of ['revoked','denied','no-event','mutated','wrong-session','cancel']){
      const g=environment({...options,case:bad})
      assert.equal(await g.invoke(),false)
      assert.equal(g.writes.length,0)
    }
  }
})
