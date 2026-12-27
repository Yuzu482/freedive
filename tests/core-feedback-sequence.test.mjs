import {test} from 'node:test'
import assert from 'node:assert/strict'
import {sourceHooks} from './source-hooks.mjs'

const hooks=sourceHooks()
const {amendSequence,recordSequence,validSequences,sequenceIndex}=await import('../src/core/sequence-memory.ts')
hooks.deregister()

function learn(path,prior=[],intent=1,now=100){
  return recordSequence(recordSequence(prior,intent,path,now),intent,path,now)
}
function amend(prior,path,category,explicit=true,now=101){
  const saved=recordSequence(prior,1,path,now)
  const rows=amendSequence(prior,saved,1,path,now,category?{category,explicit}:undefined)
  assert.ok(validSequences(rows))
  return rows
}
function next(rows,prefix,intent=1,now=110){
  const ids=[1,2,3,4,5]
  return ids[sequenceIndex(rows)(intent,prefix,ids,now)]
}

test('a manual choice updates only the exact decision and never invents an end marker',()=>{
  const old=learn([1,2,3],learn([4,2,3],learn([1,2,3],[],2)))
  const first=amend(old,[1,2,3],4)
  const final=amend(first,[1,2,3],4)
  assert.equal(next(first,[1,2]),undefined)
  assert.equal(next(final,[1,2]),4)
  assert.equal(next(final,[4,2]),3)
  assert.equal(next(final,[1,2],2),3)
  assert.equal(next(old,[1,2]),3)
  const markers=rows=>new Set(rows.filter(row=>row.next===0))
  assert.deepEqual(markers(final),markers(old))
  assert.equal(final.find(row=>row.intent===1&&row.prefix.length===1&&row.prefix[0]===1).lastMs,101)
})

test('undo cancels the rejected decision, preserving an unrelated choice and longer verified paths',()=>{
  const other=recordSequence(learn([1,3,4],learn([1,2,5])),1,[1,3,4],100)
  assert.equal(next(other,[1]),3)
  const undo=amend(other,[1,2])
  assert.equal(next(undo,[1]),3)
  assert.equal(next(undo,[1,2]),5)
  assert.equal(next(undo,[1,3]),4)
  const negative=amend(learn([1,2,5]),[1,2])
  assert.equal(next(negative,[1]),undefined)
  assert.equal(next(negative,[1,2]),5)
  assert.equal(next(negative,[]),1)
})

test('single-step weak evidence requires three matches and disagreement resets support',()=>{
  let rows=[]
  for(const [chosen,want] of [[2,undefined],[2,undefined],[3,undefined],[3,undefined],[3,3]]){
    rows=amend(rows,[1],chosen,false)
    assert.equal(next(rows,[]),want)
    assert.equal(rows.length,1)
  }
  assert.equal(next(amend(rows,[3]),[]),undefined)
})

test('old evidence cannot be reinstated after expiry or exceed the bounded history',()=>{
  const old=learn([1,2,4])
  const now=100+14*24*60*60*1000
  const expired=amend(old,[1,2],undefined,false,now)
  assert.equal(next(expired,[1,2],1,now),undefined)
  let rows=[]
  for(let intent=1;intent<=40;intent++)rows=learn([1],rows,intent)
  assert.equal(rows.length,64)
  const changed=amend(rows,[1],3)
  assert.ok(changed.length<=64)
  assert.equal(next(changed,[],40),1)
})

test('an automatic success cannot confirm a stale pending vote, but confirmed history remains usable',()=>{
  const day=86400000
  const pending=amend(learn([1]),[1],2,true,110)
  assert.equal(pending[0].support,1)
  const follow=(rows,now)=>recordSequence(rows,1,[2],now,undefined,day)
  for(const elapsed of [day-1,day,day+1]){
    const now=110+elapsed
    const rows=follow(pending,now)
    assert.equal(next(rows,[],1,now),elapsed<day?2:undefined)
    assert.equal(next(follow(learn([2]),now),[],1,now),2)
  }
})
