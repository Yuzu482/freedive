import {test} from 'node:test'
import assert from 'node:assert/strict'
import {Context} from '@deepseek-ai/cordis'
import {createScope} from '@deepseek-ai/dsh-scope'
import {ToolStep} from '@deepseek-ai/dsh-tools/pipeline'
import {compactDescription,compactGuidance,localView,requestContext} from '../src/host/request-context.ts'

const bash={name:'tool:bash',text:'Check the [exit code: N] marker on every bash result; investigate failures before moving on.'}
const policy={name:'host:policy',text:'Ask before changes.'}
const identity='You are the root agent. Your name is "lead".'
const full=identity+'\n\nTo message other agents, use send_message({ agent: "<agent-name>", message: "..." }).'+
  '\nUse list_agents({}) to find your collaborator agents and their names.'
const prompt={sections:[bash,policy],contexts:[{name:'subagent:identity',interpolate:false,text:full}],variables:{}}

test('remove only known tool advice and preserve host changes and section transitions',()=>{
  for(const role of ['planner','executor']){
    for(const change of [{name:'other'},{text:bash.text+' New permission required.'},{retire:true},{replacement:'policy'}]){
      const other={...bash,...change}
      const input={...prompt,sections:[policy,other]}
      assert.deepEqual(compactGuidance(input,role),input)
    }
    const complete={...prompt,sections:[{...policy,complete:true},bash]}
    assert.equal(compactGuidance(complete,role),complete)
    const duplicate={...prompt,sections:[bash,{...bash,text:'An additional host rule.'}]}
    assert.equal(compactGuidance(duplicate,role),duplicate)
    const compact=compactGuidance(prompt,role)
    assert.deepEqual(compact.sections,[policy])
    assert.deepEqual(prompt.sections,[bash,policy])
    assert.equal(compact.contexts,prompt.contexts)
    assert.deepEqual(compactGuidance(compact,role),compact)
  }
  const changed='Unknown program. Direct filesystem access follows the new policy.'
  assert.equal(compactDescription(changed),changed)
})

test('a scoped view neither reimplements execution nor admits new roots into an existing step',()=>{
  const agent={},other={}
  let local=true,parameters={required:['code']},description='Unfamiliar root'
  const original={name:'run_code',get parameters(){return parameters},get description(){return description},
    execute(){throw Error('unexpected invocation')},output:{}}
  const foreign={name:'run_code',description:'another agent'}
  let entry=original,extra=[]
  const source={get:(name,a)=>name==='run_code'?(a===agent?entry:foreign):undefined,
    getAll:a=>a===agent?(entry?[entry,...extra]:[]):[foreign]}
  const registry=localView(agent,original,()=>local)
  assert.throws(()=>registry.register(original),/read-only/)
  assert.throws(()=>registry.include({get:()=>foreign,getAll:()=>[foreign]}),/unexpected-ptc-root/)
  const clear=registry.include(source)
  assert.throws(()=>registry.include(source),/unexpected-ptc-root/)
  const step=ToolStep.capture(registry,agent)
  const [projected]=step.declarations
  assert.equal(projected.origin,original)
  assert.equal(projected.execute,original.execute)
  assert.equal(projected.output,original.output)
  assert.equal(projected.parameters,parameters)
  parameters={required:['code','description']}
  description='Changed policy'
  assert.equal(projected.parameters,parameters)
  assert.equal(projected.description,description)
  assert.ok(Object.isFrozen(projected))
  assert.equal(registry.get('run_code',agent),projected)
  assert.equal(registry.get('bash',agent),undefined)
  assert.equal(registry.get('run_code',other),foreign)
  assert.deepEqual(registry.getAll(other),[foreign])
  assert.ok(step.declares(projected))
  assert.ok(!step.declares(original))
  for(const replacement of [undefined,{...original}]){
    entry=replacement
    assert.equal(registry.get('run_code',agent),undefined)
    assert.deepEqual(registry.getAll(agent),[])
  }
  entry=original
  extra=[{name:'unexpected'}]
  assert.deepEqual(registry.getAll(agent),[])
  assert.equal(registry.get('run_code',agent),undefined)
  extra=[]
  local=false
  assert.equal(registry.get('run_code',agent),undefined)
  assert.deepEqual(registry.getAll(agent),[])
  clear()
  local=true
  assert.deepEqual(registry.getAll(agent),[])
})

function fixture(t){
  const agent={session:{firstLiveSeq:0}}
  const scope=createScope(new Context(),agent)
  t.after(()=>scope.dispose())
  const runtime={names:{self:'lead'},active:[]}
  // Keep the real Cordis scope key. Only mock the optional host services.
  agent.ctx=scope.ctx.extend({
    get:key=>key==='subagents'?{namesOf:()=>runtime.names}:key==='execHosts'?runtime.hosts:undefined,
    systemPrompt:{getContextOrder:()=>1,context:provider=>{
      runtime.active.push(provider)
      return ()=>runtime.active.splice(runtime.active.indexOf(provider),1)
    }},
    tools:{getAll:()=>runtime.tools??[],setHosts:()=>assert.fail('unexpected host replacement')},
  })
  const context={agent,scope:agent,session:agent.session,toolStep:{agent,declarations:[{name:'run_code'}]}}
  return {agent,context,runtime}
}

test('filters cannot act on an unrelated session, tool step or scope',t=>{
  assert.throws(()=>requestContext({ctx:{}},'executor',{},()=>{}),/unscoped/)
  const {agent,context,runtime}=fixture(t)
  const view=requestContext(agent,'executor',{system:true,runtime:true},()=>{})
  for(const override of [{agent:{}},{session:{}},{scope:{}},{toolStep:{}},{toolStep:undefined}]){
    assert.equal(view.present(prompt,{...context,...override}),prompt)
  }
  assert.throws(()=>view.present(prompt,{...context,toolStep:{agent,declarations:[]}}),/expired-ptc-view/)
  assert.throws(()=>view.present(prompt,{...context,toolStep:{agent,declarations:[{name:'bash'}]}}),/expired-ptc-view/)
  assert.equal(runtime.active.length,0)
  assert.deepEqual(view.present(prompt,context).sections,[policy])
  assert.equal(runtime.active.length,1)
  view.present(prompt,context)
  assert.equal(runtime.active.length,1)
  const [provider]=runtime.active
  assert.equal(provider.required,true)
  assert.equal(provider.text(context),identity)
  assert.throws(()=>provider.text({agent:{}}),/unexpected-agent-identity/)
  runtime.names={parent:'lead',self:'worker'}
  assert.throws(()=>provider.text(context),/unexpected-agent-identity/)
  view.dispose()
  view.dispose()
  assert.equal(runtime.active.length,0)
})

test('unknown identity, a delegated identity and remote hosts retain their providers',t=>{
  const {agent,context,runtime}=fixture(t)
  runtime.hosts={}
  runtime.tools=[{name:'run_code',host:'bound',get description(){assert.fail('remote entry inspected')}}]
  const view=requestContext(agent,'executor',{tools:true,runtime:true},()=>{})
  for(const override of [{text:full+' Extra instruction.'},{interpolate:true},{name:'other'}]){
    const p={...prompt,contexts:[{...prompt.contexts[0],...override}]}
    assert.equal(view.present(p,context),p)
  }
  runtime.names={self:'worker',parent:'lead'}
  assert.equal(view.present(prompt,context),prompt)
  runtime.names=undefined
  assert.equal(view.present(prompt,context),prompt)
  assert.equal(runtime.active.length,0)
  view.dispose()
})

test('resumed sessions retain the original PTC entry and reset notices',t=>{
  const {agent,runtime}=fixture(t)
  agent.session.firstLiveSeq=1
  runtime.tools=[{name:'run_code',host:'bound',get description(){assert.fail('resumed entry inspected')}}]
  requestContext(agent,'executor',{tools:true},()=>{}).dispose()
})
