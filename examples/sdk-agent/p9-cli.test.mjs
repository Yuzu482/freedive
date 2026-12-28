// Use only the installed CLI and its in-memory practice transport.
import assert from 'node:assert/strict'
import {test} from 'node:test'
import {createDesktopHost,openDesktop} from '@freedive/core/desktop'

const url=new URL('../bin/freedive-desktop.mjs',import.meta.resolve('@freedive/core'))
const skip=import.meta.main===undefined
const nonce=prompt=>prompt.match(/\b\d{4}\b/)[0]

test('terminal corrections reject hinted actions only, and only the fresh code approves',{skip},async t=>{
  const {terminalDecision}=await import(url)
  t.mock.method(console,'log',()=>{})
  const q={id:'q',kind:'action',detail:'Check Grid',step:1}
  const hinted={...q,orderHint:{index:1,support:2,confidence:1}}
  const denied={id:'q',outcome:'rejected'}
  const decide=(question,answer,abort=false)=>{
    const controller=new AbortController()
    return terminalDecision(question,controller.signal,prompt=>{
      assert.equal(prompt.includes(':correct'),question===hinted)
      if (abort) controller.abort()
      return typeof answer==='function'?answer(prompt):answer
    })
  }
  assert.deepEqual(await decide(hinted,nonce),{id:'q',outcome:'allowed-once'})
  assert.deepEqual(await decide(hinted,':correct'),{...denied,correction:'order'})
  for(const answer of ['',true,'true','allowed-once',':correct ',prompt=>nonce(prompt)+' '])
    assert.deepEqual(await decide(hinted,answer),denied)
  for(const answer of [nonce,':correct']) assert.deepEqual(await decide(hinted,answer,true),denied)
  assert.deepEqual(await decide(q,':correct'),denied)
  assert.deepEqual(await decide({...hinted,kind:'done',history:[]},':correct'),denied)
})

test('local memory commands are exact, opt-in and unavailable to workflow stages',{skip},async t=>{
  const {terminalMemory,collect}=await import(url)
  t.mock.method(console,'log',()=>{})
  const a=terminalMemory(),b=terminalMemory()
  for(const command of [':memory on extra',':memory ON',':correct',':forget me']){
    assert.equal(a.command(command),true)
    assert.equal(a.options.experience,undefined)
  }
  assert.equal(a.command('Check Grid'),false)
  assert.equal(a.command(':memory on'),true)
  const grant=a.options.experience
  assert.ok(grant)
  a.command(':memory on')
  assert.equal(a.options.experience,grant)
  assert.equal(b.options.experience,undefined)
  b.command(':memory on')
  assert.notEqual(a.options.experience.memory,b.options.experience.memory)
  a.command(':memory off')
  assert.equal(a.options.experience,undefined)
  for(const command of [':memory on',':forget',':correct']){
    const lines=['42',command,'']
    assert.deepEqual(await collect(async()=>lines.shift()),[])
  }
})

test('practice terminal retains hints across goals, withdrawal and forgetting require explicit input',{skip},async t=>{
  const {terminalMemory,terminalDecision}=await import(url)
  const {practice}=await import(new URL('./practice.mjs',url))
  t.mock.method(console,'log',()=>{})
  const memory=terminalMemory()
  const session=await openDesktop(practice())
  t.after(()=>session.close())
  async function run(goal,answer=nonce){
    const questions=[]
    const host=createDesktopHost({
      ...memory.options,session,window:'1',authorize:target=>target.pid===42&&target.window==='1',
      approvalLanguage:'zh',audit(){},
      approve(q,signal){
        questions.push(q)
        return terminalDecision(q,signal,prompt=>answer(prompt))
      },
    })
    try {
      const result=await host.submit(goal)
      assert.equal(result.status,answer===nonce?'done':'denied')
      assert.equal(result.dispatched,answer===nonce?2:0)
      return questions[0]?.orderHint?.index
    } finally { await host.close() }
  }
  async function teach(){
    for(let n=0;n<2;n++){
      await run('Check 标尺 then Check 网格')
      await run('Uncheck 标尺 then Uncheck 网格')
    }
  }
  const probe=(answer='')=>run('目标：网格已勾选；标尺已勾选',()=>answer)
  await teach()
  memory.command(':memory on')
  assert.equal(await probe(),undefined)
  for(const command of [':correct',':forget',':forget-all',':memory off']){
    await teach()
    assert.equal(await probe(),1)
    if(command===':correct') assert.equal(await probe(command),1)
    else memory.command(command)
    if(command===':memory off') memory.command(':memory on')
    assert.ok(memory.options.experience)
    assert.equal(await probe(),undefined)
  }
})
