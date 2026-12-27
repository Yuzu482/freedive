import {test} from 'node:test'
import assert from 'node:assert/strict'
import {runLoop} from '../src/core/loop.ts'

const action=(key='first')=>({
  kind:'action',key,action:{handle:'local-'+key},summary:'verified '+key,current:()=>true
})
const done={kind:'done',current:()=>true}
const unexpected=async()=>assert.fail('unexpected callback')
function run(options){
  return runLoop({signal:new AbortController().signal,limit:2,propose:unexpected,
    execute:unexpected,confirmDone:unexpected,...options})
}

test('only verified summaries reach the next observation and step checks expire',async()=>{
  const snapshots=[],checks=[],{signal}=new AbortController()
  const result=await run({signal,
    async propose(history,s){
      assert.equal(s,signal)
      assert.ok(Object.isFrozen(history))
      snapshots.push(history)
      assert.ok(checks.every(check=>!check()))
      return history.length===2?done:action(String(history.length))
    },
    async execute(value,current,s){
      assert.equal(s,signal)
      assert.equal(value.handle,'local-'+checks.length)
      assert.ok(current())
      checks.push(current)
      return {verified:true}
    },
    async confirmDone(current,s){
      assert.equal(s,signal)
      assert.ok(current())
      checks.push(current)
      return true
    }
  })
  assert.deepEqual(snapshots,[[],['verified 0'],['verified 0','verified 1']])
  assert.deepEqual(result,{ok:true,reason:'done',history:snapshots[2]})
  assert.ok(checks.every(check=>!check()))
})

test('budgets restrict writes while permitting final confirmation at zero',async()=>{
  for(const limit of [-1,1.5,11,Infinity,NaN])await assert.rejects(run({limit}),/invalid-loop-limit/)
  assert.equal((await run({limit:0,propose:async()=>done,confirmDone:async()=>true})).ok,true)
  for(const limit of [0,1,10]){
    let writes=0
    const result=await run({limit,propose:async history=>action(String(history.length)),
      async execute(){writes++;return {verified:true}}})
    assert.equal(result.reason,'limit')
    assert.equal(writes,limit)
    assert.equal(result.history.length,limit)
  }
})

test('a new handle for the same effect cannot repeat a verified step',async()=>{
  let writes=0
  const result=await run({
    propose:async history=>({...action(),action:{handle:'token-'+history.length}}),
    async execute(){writes++;return {verified:true}}
  })
  assert.deepEqual(result,{ok:false,reason:'duplicate',history:['verified first']})
  assert.equal(writes,1)
})

test('missing authority, stale views and malformed decisions fail closed',async()=>{
  for(const proposal of [null,{kind:'other'},{kind:'blocked'},action(' '),
    {...action(),summary:''},{...action(),action:undefined}]){
    assert.equal((await run({propose:async()=>proposal})).reason,'blocked')
  }
  for(const step of [action(),done]){
    for(const current of [undefined,()=>false,()=>1]){
      assert.equal((await run({propose:async()=>({...step,current})})).reason,'stale')
    }
  }
  for(const answer of [false,'yes']){
    assert.equal((await run({propose:async()=>done,confirmDone:async()=>answer})).reason,'unconfirmed')
  }
})

test('a revoked revision cannot regain authority during approval or final review',async()=>{
  for(const step of [action(),done]){
    let valid=true
    const revoke=current=>{
      valid=false
      assert.equal(current(),false)
      valid=true
      assert.equal(current(),false)
    }
    const result=await run({propose:async()=>({...step,current:()=>valid}),
      async execute(_,current){revoke(current);return {verified:false}},
      async confirmDone(current){revoke(current);return true}})
    assert.equal(result.ok,false)
    assert.deepEqual(result.history,[])
  }
})

test('an explicit action ends at its own readback and never retries an uncertain result',async()=>{
  for(const verified of [true,false,'yes']){
    let calls=0
    const result=await run({single:true,propose:async()=>action(),
      async execute(){calls++;return {verified,message:'checked'}}})
    assert.equal(calls,1)
    assert.equal(result.reason,verified===true?'done':'unverified')
    assert.deepEqual(result.history,verified===true?['verified first']:[])
  }
})

test('stop revokes the step immediately and drains a verified in-flight write once',async()=>{
  const stop=new AbortController(),started=Promise.withResolvers(),receipt=Promise.withResolvers()
  let observations=0
  const result=run({signal:stop.signal,async propose(){observations++;return action()},
    async execute(_,current){started.resolve(current);return receipt.promise}})
  const current=await started.promise
  stop.abort()
  assert.equal(current(),false)
  receipt.resolve({verified:true})
  assert.deepEqual(await result,{ok:false,reason:'cancelled',history:['verified first']})
  assert.equal(observations,1)
})

test('stop during observation or final confirmation never becomes success',async()=>{
  for(const phase of ['before','propose','done']){
    const stop=new AbortController()
    if(phase==='before')stop.abort()
    const result=await run({signal:stop.signal,
      async propose(){
        assert.notEqual(phase,'before')
        if(phase==='propose')stop.abort()
        return phase==='done'?done:action()
      },
      async confirmDone(){stop.abort();return true}})
    assert.deepEqual(result,{ok:false,reason:'cancelled',history:[]})
  }
})

test('an audit failure propagates and revokes the pending check',async()=>{
  const failure=Error('audit failed')
  let check
  await assert.rejects(run({propose:async()=>action(),
    async execute(_,current){check=current;throw failure}}),err=>err===failure)
  assert.equal(check(),false)
})
