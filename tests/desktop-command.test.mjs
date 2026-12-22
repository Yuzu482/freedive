import {test} from 'node:test'
import assert from 'node:assert/strict'
import {registerHooks} from 'node:module'
const root=new URL('../src/',import.meta.url).href
const hooks=registerHooks({resolve(spec,ctx,next){
  return next(ctx.parentURL?.startsWith(root)&&spec.startsWith('.')&&spec.endsWith('.js')?spec.slice(0,-3)+'.ts':spec,ctx)
}})
const {installDesktop}=await import('../src/desktop.ts')
hooks.deregister()

test('command permissions belong only to the bound live principal',async()=>{
  let command,dispose,shutdown,removed=false
  const owner={id:'a'}
  const service=installDesktop({
    commands:{register(c){command=c;return ()=>{removed=true}}},
    on(event,fn){assert.equal(event,'agent/disposed');dispose=fn},
    effect(fn){shutdown=fn()},
    freedivePtc:{bound:a=>a.executor}
  })
  const status=agent=>command.handler({agent,rawInput:'status',signal:new AbortController().signal})
  assert.equal(command.recordInput,false)
  assert.throws(()=>service.bind({executor:true},{},{},'/'))
  const binding=service.bind(owner,{},{},'/')
  assert.throws(()=>service.bind(owner,{},{},'/'))
  assert.equal((await status(owner)).kind,'success')
  assert.equal((await status({...owner})).kind,'error')
  const retiring=dispose({agent:owner})
  assert.ok(retiring instanceof Promise)
  await Promise.all([retiring,binding.close()])
  assert.equal((await status(owner)).kind,'error')
  await shutdown()
  assert.ok(removed)
  assert.throws(()=>service.bind(owner,{},{},'/'))
})

test('stop acknowledges immediately while cleanup blocks another task and ignores a late observation',{timeout:3000},async()=>{
  const owner={}
  const started=Promise.withResolvers(),drain=Promise.withResolvers()
  let command,scoped,signal,disposed=0
  const ctx={
    commands:{register(c){command=c;return ()=>{}}},
    on(){},effect(){},
    freedivePtc:{
      bound:a=>a.bound===true,
      bindDesktop(agent,policy,authorize){
        Object.assign(agent,{bound:true,authorize})
        scoped=policy
      },
      stop(agent){agent.bound=false}
    },
    agents:{async create(options){
      signal=options.signal
      const agent={
        session:{id:options.sessionId,seq:0,readEvents:async()=>[]},
        followup(message){
          assert.ok(agent.authorize(message.content[0].text))
          scoped.onDispatch('dispatch')
          scoped.onReceipt({phase:'waiting',index:1,elapsedMs:0})
          started.resolve()
        },
        whenIdle:async()=>drain.promise
      }
      options.setup({on(){},tools:{restrict(){}}})
      return {agent,async dispose(){disposed++;await drain.promise}}
    }}
  }
  const api=installDesktop(ctx)
  const policy={allowApp:()=>true,allowWindow:()=>true,allow:()=>true,
    streamPlanning:{mode:'independent',allow:()=>true}}
  const binding=api.bind(owner,policy,{},'/',{preload:false})
  const invoke=rawInput=>command.handler({agent:owner,rawInput,signal:new AbortController().signal})
  const running=invoke('勾选页面中的声音')
  try{
    await started.promise
    assert.match((await invoke('status')).text,/等待 NEXT 回执/)
    scoped.streamPlanning.onEvent({phase:'thinking'})
    assert.match((await invoke('status')).text,/等待 NEXT 回执.*正在推理/)
    scoped.streamPlanning.onEvent({phase:'ready'})
    assert.doesNotMatch((await invoke('status')).text,/正在推理/)
    const stop=await invoke('stop')
    assert.match(stop.text,/可能已经生效/)
    assert.ok(signal.aborted)
    assert.equal(scoped.allow(),false)
    assert.equal(scoped.streamPlanning.allow(),false)
    scoped.onReceipt({phase:'verified',index:1,elapsedMs:150})
    assert.match((await invoke('status')).text,/正在停止/)
    assert.equal((await invoke('another')).kind,'error')
  }finally{
    drain.resolve()
    const previous=await running
    assert.equal(previous.kind,'error')
    assert.match(previous.text,/已有操作可能生效/)
    assert.equal((await invoke('status')).text,'空闲')
    await binding.close()
    assert.equal(disposed,1)
  }
})
