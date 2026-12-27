import {test} from 'node:test'
import assert from 'node:assert/strict'
import {sourceHooks} from './source-hooks.mjs'

const hooks=sourceHooks()
const {recordSequence,sequenceIndex,validSequences}=await import('../src/core/sequence-memory.ts')
hooks.deregister()

const ttl=14*24*60*60*1000
const train=(path,previous=[],intent=1,now=100)=>recordSequence(
  recordSequence(previous,intent,path,now),intent,path,now)
const hint=(rows,prefix,choices=[1,2,3],intent=1,now=100)=>
  sequenceIndex(rows)(intent,prefix,choices,now)

test('a lookup retains only its generation, tests age on every call and remaps fresh choices',()=>{
  const rows=train([2,3])
  const predict=sequenceIndex(rows)
  rows[1].prefix[0]=4
  rows[1].next=1
  assert.equal(predict(1,[2],[1,3],100),1)
  assert.equal(predict(1,[2],[3,1],100+ttl-1),0)
  assert.equal(predict(1,[4],[3,1],100),undefined)
  assert.equal(predict(1,[2],[3,1],100+ttl),undefined)
})

test('one audited task votes once per exact prefix, even when a category repeats',()=>{
  const path=Object.freeze([2,2,1,2,3])
  const once=recordSequence([],1,path,99)
  assert.equal(once.length,path.length+1)
  assert.ok(once.every(row=>row.support===1))
  const twice=recordSequence(once,1,path,100)
  for(let i=0;i<path.length;i++){
    const prefix=path.slice(0,i)
    assert.equal(hint(once,prefix),undefined)
    assert.equal(hint(twice,prefix),path[i]-1)
  }
  assert.equal(hint(twice,[2,2],[undefined,3,1]),2)
  assert.equal(hint(twice,path),undefined)
  assert.equal(twice.at(-1).next,0)
  assert.equal(hint(twice,[3,2]),undefined)
  assert.equal(hint(twice,[2,2],[1],2),undefined)
  assert.ok(twice.every(row=>row.support===2))
  assert.ok(once.every(row=>row.support===1))
})

test('a fork silences only its prefix until three consecutive observations agree',()=>{
  let rows=train([1,2,3])
  for(const next of [3,2,3,2,3,3]){
    rows=recordSequence(rows,1,[1,next],100)
    assert.equal(hint(rows,[]),0)
    assert.equal(hint(rows,[1]),undefined)
  }
  rows=recordSequence(rows,1,[1,3],100)
  assert.equal(hint(rows,[1]),2)
  assert.equal(hint(rows,[1],[2]),undefined)
  assert.equal(hint(rows,[1,3]),undefined)
})

test('a shorter workflow immediately blocks the old continuation, even if its target is present',()=>{
  let rows=train([3,1,2])
  rows=recordSequence(rows,1,[3,1],100)
  assert.equal(hint(rows,[3,1]),undefined)
  for(let n=1;n<=3;n++){
    rows=recordSequence(rows,1,[3,1,2],100)
    assert.equal(hint(rows,[3,1]),n===3?1:undefined)
  }
})

test('similar suffixes, shared last actions and other intents never cross-match',()=>{
  const a=train([1,2,3,1])
  const b=train([2,1,3,2],a)
  const c=train([1,2,3,3],b,2)
  assert.equal(hint(c,[1,2,3]),0)
  assert.equal(hint(c,[2,1,3]),1)
  assert.equal(hint(c,[1,2,3],[1,2,3],2),2)
  assert.equal(hint(c,[3]),undefined)
  assert.equal(hint(c,[1,1,2,3]),undefined)
  assert.equal(hint(c,[1,23]),undefined)
})

test('absent, malformed or ambiguous observations do not yield a hint',()=>{
  const rows=train([2,3])
  for(const ids of [[],[2],[2,3,3],[2,3,2],[3,null],[3,'2'],[0,3],[3,65536],
    Array(2),null,[1,2,3,4,5,6,7,8,9,10],Object.assign([3],{label:'private'})])
    assert.equal(hint(rows,[2],ids),undefined)
  for(const n of [0,-1,1.5,65536,NaN,Infinity,'1',false,null]){
    assert.equal(hint(rows,[n]),undefined)
    assert.equal(hint(rows,[2],[3],n),undefined)
    assert.throws(()=>recordSequence(rows,1,[1,n],100),RangeError)
    assert.throws(()=>recordSequence(rows,n,[1],100),RangeError)
  }
})

test('the retention boundary is exact and an expired rule starts from one vote',()=>{
  const rows=train([1,2])
  assert.equal(hint(rows,[1],[2],1,100+ttl-1),0)
  assert.equal(hint(rows,[1],[2],1,100+ttl),undefined)
  const fresh=recordSequence(rows,1,[1,3],100+ttl)
  assert.equal(fresh.length,3)
  assert.ok(fresh.every(r=>r.support===1))
  for(const now of [99,NaN,Infinity,100.5,Number.MAX_SAFE_INTEGER+1,'101']){
    assert.equal(hint(rows,[1],[2],1,now),undefined)
    assert.throws(()=>recordSequence(rows,1,[1,2],now),RangeError)
  }
})

test('ten steps fit, capacity keeps the most recently updated rows and copies old arrays',()=>{
  const path=Array.from({length:10},(_,i)=>i+1)
  let rows=train(path)
  assert.ok(validSequences(rows))
  assert.equal(hint(rows,path.slice(0,9),[10]),0)
  assert.equal(hint(rows,path,[10]),undefined)
  assert.throws(()=>recordSequence(rows,1,[...path,1],100),RangeError)
  assert.throws(()=>recordSequence(rows,1,[],100),RangeError)
  const source=rows
  for(let intent=2;intent<=6;intent++)rows=train(path,rows,intent,100+intent)
  assert.equal(rows.length,64)
  assert.equal(rows.filter(row=>row.intent===1).length,9)
  assert.ok(rows.filter(row=>row.intent===1).every(row=>!source.some(r=>r.prefix===row.prefix)))
  assert.ok(validSequences(rows))
  path[0]=999
  assert.equal(hint(rows,[1],[2],6,106),0)
  const refreshed=recordSequence(rows,1,[5],106)
  assert.equal(refreshed[0].intent,1)
  assert.ok(validSequences(refreshed))
})

test('only exact numeric rows and dense arrays are accepted without invoking getters',()=>{
  const row={intent:1,prefix:[1],next:3,support:2,lastMs:10}
  const getter={enumerable:true,get(){assert.fail('getter invoked')}}
  assert.ok(validSequences([]))
  assert.ok(validSequences([Object.freeze(Object.assign(Object.create(null),row))]))
  const invalidRows=[null,{...row,next:65536},{...row,prefix:[],next:0},{...row,support:3},
    {...row,support:-1},{...row,prefix:Array(10).fill(1)},{...row,extra:10},
    {...row,prefix:[1,'2']},{...row,prefix:Array(1)},{...row,lastMs:-1},{...row,intent:0},
    Object.create(row),{...row,[Symbol()]:1},Object.defineProperty({...row},'next',getter),
    {...row,prefix:Object.assign([1],{private:1})},{...row,prefix:Object.defineProperty([1],0,getter)}]
  const invalidTables=[null,undefined,Array(1),[row,{...row,next:1}],Object.assign([row],{extra:1}),
    Object.defineProperty([row],0,getter),Array.from({length:65},(_,i)=>({...row,intent:i+1})),
    ...invalidRows.map(r=>[r])]
  for(const table of invalidTables){
    assert.equal(validSequences(table),false)
    assert.equal(hint(table,[1]),undefined)
    assert.throws(()=>recordSequence(table,1,[1],100),RangeError)
  }
  const list=Object.defineProperty([1],0,getter)
  assert.equal(hint([row],list),undefined)
  assert.equal(hint([row],[1],list),undefined)
  assert.throws(()=>recordSequence([],1,list,100),RangeError)
})
