import {test} from 'node:test'
import assert from 'node:assert/strict'
import {recordActions,suggestAction,validActionKey,validActionStat} from '../src/core/action-memory.ts'

const key=(intent=1,action=1)=>({intent,action})
const row=(action=1,successes=2,lastMs=100)=>({...key(1,action),successes,lastMs})
const ttl=14*24*60*60*1000

test('a task contributes only once per pair, even if the same operation repeats',()=>{
  const batch=Object.freeze([Object.freeze(key()),key(2,1),key(),key(2,2),key(2,1)])
  const once=recordActions([],batch,100)
  assert.equal(once.length,3)
  assert.ok(once.every(r=>r.successes===1))
  assert.equal(suggestAction(once,1,[1],100),undefined)
  const twice=recordActions(once,[key(),key()],101)
  assert.equal(suggestAction(twice,1,[1,2],101),0)
  assert.equal(suggestAction(twice,1,[undefined,2,1],101),2)
  assert.equal(suggestAction(twice,2,[1,2],101),undefined)
  assert.equal(suggestAction(twice,1,[2],101),undefined)
  assert.ok(once.every(r=>r.successes===1&&r.lastMs===100))
  for(const record of twice)assert.ok(!once.includes(record))
})

test('duplicate categories, ties, invalid candidates and uncertain history all abstain',()=>{
  const history=[row(9,4),row(3,4,99),row(5,7)]
  assert.equal(suggestAction(history,1,[3,9],100),undefined)
  assert.equal(suggestAction(history,1,[9,3,5],100),2)
  assert.equal(suggestAction(history,1,[5,3,9],100),0)
  assert.equal(suggestAction(history,1,[9,3,5,5],100),undefined)
  assert.equal(suggestAction(history,1,[5,3,3],100),undefined)
  for(const candidates of [[],null,[5,null],[5,0],[5,65536],[5,'3'],[5,1,2,3,4,6,7,8,9,10]])
    assert.equal(suggestAction(history,1,candidates,100),undefined)
  for(const invalid of [undefined,null,[row(),row(1,3)],[row(),row(2,0)],[row(),row(2,2,101)],
    Array.from({length:49},(_,i)=>row(i+1))]){
    assert.equal(suggestAction(invalid,1,[1],100),undefined)
    assert.throws(()=>recordActions(invalid,[key()],100),RangeError)
  }
})

test('fourteen-day expiry is exact and a new verification starts over',()=>{
  const rows=[row(),row(2,1,101)]
  assert.equal(suggestAction(rows,1,[1],100+ttl-1),0)
  assert.equal(suggestAction(rows,1,[1],100+ttl),undefined)
  assert.deepEqual(recordActions(rows,[],100+ttl),[rows[1]])
  assert.deepEqual(recordActions(rows,[key()],100+ttl),[row(1,1,100+ttl),rows[1]])
  for(const now of [99,NaN,Infinity,101.5,Number.MAX_SAFE_INTEGER+1,'101']){
    assert.equal(suggestAction(rows,1,[1],now),undefined)
    assert.throws(()=>recordActions(rows,[],now),RangeError)
  }
})

test('capacity and count caps apply even to one large batch or saturated histories',()=>{
  const batch=Array.from({length:60},(_,i)=>key(1,i+1))
  const rows=recordActions([],batch,123)
  assert.equal(rows.length,48)
  assert.ok(rows.every(r=>r.action>12&&r.successes===1))
  const updated=recordActions(rows,[key(1,13),key(65535,65535)],124)
  assert.equal(updated.length,48)
  assert.ok(!updated.some(r=>r.action===14))
  assert.ok(updated.some(r=>r.action===65535&&r.intent===65535))
  assert.equal(suggestAction(updated,1,[13],124),0)
  assert.deepEqual(recordActions([row(1,255)],[key()],200),[row(1,255,200)])
})

test('only exact plain numeric records survive schema validation',()=>{
  assert.ok(validActionKey(Object.freeze(key(65535,65535))))
  assert.ok(validActionStat(row(1,255,0)))
  assert.ok(validActionStat(Object.assign(Object.create(null),row())))
  assert.ok(!validActionKey(row())&&!validActionStat(key()))
  for(const n of [0,-1,1.5,65536,NaN,Infinity,'1',false,null]){
    assert.ok(!validActionKey(key(1,n))&&!validActionKey(key(n,1)))
    assert.ok(!validActionStat(row(n))&&!validActionStat(row(1,n)))
    assert.equal(suggestAction([row()],n,[1],100),undefined)
  }
  assert.ok(!validActionStat(row(1,256)))
  assert.ok(!validActionStat(row(1,1,-1)))
  for(const invalid of [null,[],{...key(),token:'hidden'},Object.create(key()),
    Object.defineProperty(key(),'private',{value:1}),{...key(),[Symbol()]:true},
    {get action(){assert.fail('getter invoked')},intent:1}]){
    assert.equal(validActionKey(invalid),false)
    assert.throws(()=>recordActions([],[invalid,key()],100),RangeError)
  }
  assert.equal(validActionStat({...row(),label:'hidden'}),false)
})
