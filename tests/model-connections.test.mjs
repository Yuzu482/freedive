import assert from 'node:assert/strict'
import { test } from 'node:test'
import { registerHooks } from 'node:module'
import { spawnSync } from 'node:child_process'
import { Agent, getGlobalDispatcher, setGlobalDispatcher } from 'undici'

const root=new URL('../src/',import.meta.url).href
const hooks=registerHooks({resolve(spec,ctx,next){
  return next(ctx.parentURL?.startsWith(root)&&spec.startsWith('.')&&spec.endsWith('.js')?spec.slice(0,-3)+'.ts':spec,ctx)
}})
const {prepareDedicatedHost,takeModelConnections}=await import('../src/host/model-connections.ts')
const {installDesktop}=await import('../src/desktop.ts')
hooks.deregister()

// Only the test runner's disposable process is affected. No fetch or socket.
function isolated(t){
  const prior=getGlobalDispatcher(), argv=process.argv, env=process.env
  const direct=new Agent(), other=new Agent()
  const targets=[]
  process.env={FREEDIVE_DEDICATED_HOST:'1'}
  process.argv=[process.execPath,'dsh','headless']
  setGlobalDispatcher(direct)
  t.mock.method(Agent.prototype,'dispatch',function(options,handler){
    targets.push({target:this,options,handler})
    return false
  })
  const message={origin:'https://api.deepseek.com',method:'POST',path:'/anthropic/v1/messages'}
  function send(patch={},route=getGlobalDispatcher()){
    const opts={...message,...patch},handler={}
    assert.equal(route.dispatch(opts,handler),false)
    const last=targets.at(-1)
    assert.equal(last.options,opts)
    assert.equal(last.handler,handler)
    return last.target
  }
  t.after(async()=>{
    process.argv=argv
    process.env=env
    setGlobalDispatcher(prior)
    await Promise.all([direct,other].filter(a=>!a.closed).map(a=>a.close()))
  })
  return {direct,other,send,targets}
}

test('ordinary desktop cannot activate a pool by mounting or setting an environment flag alone',async t=>{
  const {direct,other}=isolated(t)
  assert.equal(takeModelConnections(),undefined)
  assert.equal(await prepareDedicatedHost(other),false)
  delete process.env.FREEDIVE_DEDICATED_HOST
  assert.equal(await prepareDedicatedHost(direct),false)
  process.env.FREEDIVE_DEDICATED_HOST='1'
  process.argv[2]='desktop'
  assert.equal(await prepareDedicatedHost(direct),false)
  assert.equal(takeModelConnections(),undefined)
  assert.equal(getGlobalDispatcher(),direct)
})

test('proxy, ownership change before mount and a closed direct agent all fail closed',async t=>{
  const {direct,other}=isolated(t)
  for(const key of ['HTTP_PROXY','https_proxy','All_Proxy','NODE_USE_ENV_PROXY','NODE_OPTIONS']){
    process.env[key]=key==='NODE_OPTIONS'?'--use-env-proxy':'1'
    assert.equal(await prepareDedicatedHost(direct),false)
    delete process.env[key]
  }
  assert.equal(await prepareDedicatedHost(direct),true)
  setGlobalDispatcher(other)
  assert.equal(takeModelConnections(),undefined)
  assert.equal(getGlobalDispatcher(),other)
  await other.close()
  assert.equal(await prepareDedicatedHost(other),false)
})

test('two concurrent model streams share the same pool, unrelated calls retain their dispatcher',async t=>{
  const {direct,other,send,targets}=isolated(t)
  assert.equal(await prepareDedicatedHost(direct),true)
  assert.equal(await prepareDedicatedHost(direct),false)
  const lease=takeModelConnections(), route=getGlobalDispatcher()
  assert.ok(lease)
  assert.equal(takeModelConnections(),undefined)
  assert.equal(targets.length,0)
  const pool=send({method:'GET',path:'/models'})
  assert.notEqual(pool,direct)
  assert.equal(send(),pool)
  assert.equal(send({origin:new URL('https://api.deepseek.com')}),pool)
  for(const opts of [{method:'GET'},{method:'POST',path:'/models'},{path:'/anthropic/v1/messages?x=1'},
    {origin:'http://api.deepseek.com'},{origin:'https://api.deepseek.com.example.com'},
    {origin:'https://api.deepseek.com:123'},{path:'/files'}, {origin:undefined}]){
    assert.equal(send(opts),direct)
  }
  process.env.HTTPS_PROXY='http://localhost:9'
  assert.equal(send(),direct)
  delete process.env.HTTPS_PROXY
  setGlobalDispatcher(other)
  assert.equal(await prepareDedicatedHost(other),false)
  assert.equal(send({},route),direct)
  await Promise.all([lease.close(),lease.close()])
  assert.equal(getGlobalDispatcher(),other)
  assert.equal(pool.closed,true)
  assert.ok(!other.closed&&!direct.closed)
  assert.equal(send({},route),direct)
})

test('desktop owns the lease across unbinds, restores once, does not grant any desktop access',async t=>{
  const {direct,send}=isolated(t)
  assert.equal(await prepareDedicatedHost(direct),true)
  let command,shutdown,removed=false
  const svc=installDesktop({
    commands:{register(c){command=c;return ()=>{removed=true}}},
    on(){},effect(fn){shutdown=fn()},freedivePtc:{bound:()=>false}
  })
  const pool=send()
  assert.notEqual(pool,direct)
  for(let i=0;i<2;i++){
    const owner={}
    const status=()=>command.handler({agent:owner,rawInput:'status',signal:new AbortController().signal})
    assert.equal((await status()).kind,'error')
    const h=svc.bind(owner,{},{},'/',{preload:false})
    assert.equal((await status()).kind,'success')
    await h.close()
    assert.equal((await status()).kind,'error')
    assert.equal(send(),pool)
  }
  await shutdown()
  assert.ok(removed&&pool.closed&&!direct.closed)
  assert.equal(getGlobalDispatcher(),direct)
  assert.equal(takeModelConnections(),undefined)
  assert.throws(()=>svc.bind({},{},{},'/'))
})

test('a real headless preload opts in only in a fresh direct Node process',()=>{
  const resolver="data:text/javascript,"+encodeURIComponent(`
    import {registerHooks} from 'node:module'
    registerHooks({resolve(spec,ctx,next){
      return next(ctx.parentURL?.startsWith(${JSON.stringify(root)})&&spec.startsWith('.')&&spec.endsWith('.js')?spec.slice(0,-3)+'.ts':spec,ctx)
    }})
  `)
  const preload=new URL('../src/dedicated-host.ts',import.meta.url).href
  for(const [expected,env,prior] of [[true,{},false],[false,{HTTPS_PROXY:'http://localhost:9'},false],
    [false,{FREEDIVE_DEDICATED_HOST:''},false],[false,{},true]]){
    const result=spawnSync(process.execPath,['--import',resolver,...(prior?['--import','undici']:[]),
      '--import',preload,'--input-type=module','-e',`
        import {takeModelConnections} from '${root}host/model-connections.ts'
        const lease=takeModelConnections()
        if(Boolean(lease)!==${expected})throw Error('wrong host')
        await lease?.close()
      `,'dsh','headless'],{encoding:'utf8',env:{FREEDIVE_DEDICATED_HOST:'1',...env},timeout:5000})
    assert.equal(result.status,0,result.stderr)
  }
})

test('shutdown revokes immediately and drains active desktop work before closing the pool',{timeout:3000},async t=>{
  const {direct,send}=isolated(t)
  assert.equal(await prepareDedicatedHost(direct),true)
  const started=Promise.withResolvers(), drain=Promise.withResolvers(),owner={}
  let command,shutdown,signal,scoped,disposed=false
  t.after(()=>drain.resolve())
  const desktop=installDesktop({
    commands:{register(c){command=c;return ()=>{}}},
    on(){},effect(fn){shutdown=fn()},
    freedivePtc:{bound:a=>!!a.authorize,bindDesktop(a,policy,authorize){scoped=policy;a.authorize=authorize},stop(a){delete a.authorize}},
    agents:{async create(opts){
      signal=opts.signal
      opts.setup({on(){},tools:{restrict(){}}})
      const agent={session:{id:opts.sessionId,seq:0,readEvents:async()=>[]},
        followup(message){
          assert.ok(agent.authorize(message.content[0].text))
          started.resolve()
        },whenIdle:()=>drain.promise}
      return {agent,async dispose(){await drain.promise;disposed=true}}
    }}
  })
  desktop.bind(owner,{allow:()=>true,allowApp:()=>true,allowWindow:()=>true},{},'/',{preload:false})
  const pool=send()
  const task=command.handler({agent:owner,rawInput:'勾选页面中的声音',signal:new AbortController().signal})
  await started.promise
  const closing=shutdown()
  try{
    assert.ok(signal.aborted&&!scoped.allow())
    assert.ok(!pool.closed&&!disposed)
    assert.equal(send(),pool)
  }finally{
    drain.resolve()
    await closing
  }
  assert.equal((await task).kind,'error')
  assert.ok(pool.closed&&disposed&&!direct.closed)
  assert.equal(getGlobalDispatcher(),direct)
})

test('an active DSH proxy policy vetoes direct routing even before an explicit client sends anything',async t=>{
  const {direct,targets}=isolated(t)
  const {installProxyFromEnvironment,proxyRouteFor}=await import('@deepseek-ai/dsh-http-proxy')
  const restore=await installProxyFromEnvironment({
    get(name){return name==='HTTPS_PROXY'?{value:'http://127.0.0.1:9'}:undefined}
  },()=>assert.fail('Invalid test proxy'))
  try{
    const proxy=getGlobalDispatcher()
    // Only this test's mock environment is changed. Policy is still active.
    process.env={FREEDIVE_DEDICATED_HOST:'1'}
    assert.notEqual(proxy,direct)
    assert.equal(proxyRouteFor(new URL('https://api.deepseek.com')).proxied,true)
    assert.equal(await prepareDedicatedHost(proxy),false)
    assert.equal(takeModelConnections(),undefined)
    assert.equal(getGlobalDispatcher(),proxy)
    assert.deepEqual(targets,[])
  }finally{await restore()}
  assert.equal(getGlobalDispatcher(),direct)
})
