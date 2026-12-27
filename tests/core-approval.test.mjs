import assert from 'node:assert/strict'
import {test} from 'node:test'
import {setImmediate as tick} from 'node:timers/promises'
import {createReview} from '../src/core/approval.ts'

function fixture(overrides={}){
  const task=new AbortController(),answer=new AbortController(),events=[]
  const review=createReview({
    signal:task.signal,
    current:()=>true,
    settle:async()=>{events.push('plan');return true},
    revalidate:async()=>{events.push('check');return true},
    record:()=>{events.push('record')},
    cleanup:()=>{events.push('detach')},
    onDiscard:()=>{events.push('discard')},
    ...overrides
  })
  return {task,answer,events,review,confirm:()=>review.confirm(answer.signal)}
}

test('one answer joins the plan, revalidation and synchronous audit exactly once',async()=>{
  const plan=Promise.withResolvers()
  const {review,events,confirm,task}=fixture({
    settle:()=>{events.push('plan');return plan.promise},
    record(){
      events.push('record')
      assert.equal(review.confirmed,false)
    }
  })
  const granted=confirm()
  assert.equal(await review.confirm(AbortSignal.abort()),false)
  assert.deepEqual(events,['plan'])
  assert.equal(review.confirmed,false)
  plan.resolve(true)
  assert.equal(await granted,true)
  assert.equal(await confirm(),false)
  assert.equal(review.confirmed,true)
  assert.deepEqual(events,['plan','check','record','detach'])
  task.abort()
  assert.equal(review.confirmed,false)
  assert.deepEqual(events,['plan','check','record','detach'])
})

test('an expired or unanswered question releases subscriptions exactly once',async()=>{
  for(const cause of ['expired','pending','cancelled']){
    const {review,events,confirm,task,answer}=fixture(cause==='expired'?{signal:AbortSignal.abort()}:{})
    if(cause==='pending')task.abort()
    if(cause==='cancelled')answer.abort()
    assert.equal(await confirm(),false)
    assert.equal(await confirm(),false)
    task.abort()
    assert.equal(review.signal.aborted,true)
    assert.deepEqual(events,['detach','discard'])
  }
})

test('cancellation interrupts a stalled provider and late completion cannot resume the review',async()=>{
  for(const step of ['settle','revalidate'])for(const source of ['task','answer']){
    const entered=Promise.withResolvers(),held=Promise.withResolvers()
    const f=fixture({[step]:signal=>{entered.resolve(signal);return held.promise}})
    const result=f.confirm()
    const signal=await entered.promise
    f[source].abort()
    assert.equal(signal.aborted,true)
    assert.equal(await Promise.race([result,tick('still pending')]),false)
    held.resolve(true)
    await tick()
    assert.equal(f.review.confirmed,false)
    assert.deepEqual(f.events,[...step==='settle'?[]:['plan'],'detach','discard'])
  }
})

test('an exception, ambiguous result or uncommitted audit cannot release an action',async()=>{
  for(const override of [
    {current:()=>false},
    {current:()=>{throw Error('unavailable')}},
    {settle:async()=>false},
    {settle:async()=>'true'},
    {revalidate:async()=>undefined},
    {revalidate:async()=>{throw Error('changed')}},
    {record:()=>false},
    {record:()=>{throw Error('offline')}},
    {record:async()=>{}},
    {record:async()=>{throw Error('late failure')}}
  ]){
    const f=fixture(override)
    assert.equal(await f.confirm(),false)
    assert.equal(f.review.confirmed,false)
    assert.equal(f.review.signal.aborted,true)
    assert.equal(await f.confirm(),false)
    assert.ok(!f.events.includes('record'))
    assert.deepEqual(f.events.slice(-2),['detach','discard'])
  }
})

test('failed cleanup cannot release or run twice, even when discarding also fails',async()=>{
  const f=fixture({
    cleanup(){f.events.push('detach');throw Error('lost subscription')},
    async onDiscard(){f.events.push('discard');throw Error('late failure')}
  })
  assert.equal(await f.confirm(),false)
  f.task.abort()
  assert.equal(f.review.confirmed,false)
  assert.deepEqual(f.events,['plan','check','record','detach','discard'])
})

test('a target changed by any callback is rechecked before progressing',async()=>{
  for(const step of ['settle','revalidate','record','cleanup']){
    let current=true
    const f=fixture({current:()=>current,[step]:()=>{
      f.events.push(step)
      current=false
      if(step==='settle'||step==='revalidate')return Promise.resolve(true)
    }})
    assert.equal(await f.confirm(),false)
    assert.equal(f.review.confirmed,false)
    assert.equal(f.events.filter(x=>x===step).length,1)
    if(step==='settle')assert.ok(!f.events.includes('check'))
    if(step==='settle'||step==='revalidate')assert.ok(!f.events.includes('record'))
    assert.equal(f.events.at(-1),'discard')
  }
})
