import assert from 'node:assert/strict'
import {test} from 'node:test'
import {createActivityLearner} from '../src/core/learning.ts'

test('scoring never trains on its own predictions or suppresses an isolated flash and return',()=>{
  const learner=createActivityLearner(2)
  for(let i=0;i<100;i++)assert.equal(learner.score(0,0.58),0.58)
  for(let i=0;i<2;i++){
    learner.observe(0,0.58)
    assert.equal(learner.score(0,0.58),0.58)
  }
  for(let i=0;i<10;i++)learner.observe(0,0.58)
  assert.ok(learner.score(0,0.58)<0.12)
  assert.equal(learner.score(1,0.58),0.58)
  assert.equal(learner.score(0,0.8),0.8)
})

test('a jittering animation loses rank to a smaller flash in a quiet cell, then ages out',()=>{
  const learner=createActivityLearner(2)
  for(let i=0;i<64;i++){
    learner.observe(0,i%4===0?0.5+(i%8?0.01:-0.01):0)
    learner.observe(1,0)
  }
  assert.ok(learner.score(0,0.501)<learner.score(1,0.16))
  assert.equal(learner.score(0,0.68),0.68)
  for(let i=0;i<96;i++)learner.observe(0,0)
  assert.equal(learner.score(0,0.501),0.501)
})

test('feedback changes future rank only in its cell and cannot fabricate or silence activity',()=>{
  const learner=createActivityLearner(3)
  for(let i=0;i<32;i++){
    for(let j=0;j<3;j++)learner.observe(j,0.5)
    learner.feedback(0,'important')
    learner.feedback(1,'noise')
  }
  const positive=learner.score(0,0.5),negative=learner.score(1,0.5)
  assert.ok(positive>learner.score(2,0.5))
  assert.ok(negative<learner.score(2,0.5))
  assert.ok(positive<=0.75&&negative>=0.04)
  assert.equal(learner.score(0,0),0)
  assert.equal(learner.score(0,1),1)
  for(let i=0;i<180;i++)learner.observe(0,0.5)
  assert.ok(Math.abs(learner.score(0,0.5)-(positive+learner.score(2,0.5))/2)<1e-5)
  assert.equal(learner.score(1,0.5),negative)
  learner.reset()
  for(let j=0;j<3;j++)assert.equal(learner.score(j,0.5),0.5)
})

test('scores stay normalized and monotone throughout quantization boundaries',()=>{
  const learner=createActivityLearner(1)
  for(let i=0;i<500;i++)learner.observe(0,((i*17)%41)/64)
  for(const verdict of ['noise','important']){
    learner.feedback(0,verdict)
    let previous=0
    for(let i=0;i<=1024;i++){
      const value=i/1024
      const score=learner.score(0,value)
      assert.ok(score>=previous&&score<=1&&score>=0.08*value)
      previous=score
    }
  }
})

test('invalid inputs cannot allocate an oversized learner or corrupt future ranks',()=>{
  for(const cells of [-1,0,1.5,4097,NaN,Infinity,'2'])assert.throws(()=>createActivityLearner(cells),RangeError)
  const learner=createActivityLearner(4096)
  for(const bad of [-1,4096,1.5,NaN,Infinity,'1']){
    assert.throws(()=>learner.score(bad,0.4),RangeError)
    assert.throws(()=>learner.observe(bad,0.4),RangeError)
    assert.throws(()=>learner.feedback(bad,'noise'),RangeError)
  }
  for(const bad of [-0.1,1.01,NaN,Infinity,'0',null]){
    assert.throws(()=>learner.score(4095,bad),RangeError)
    assert.throws(()=>learner.observe(4095,bad),RangeError)
  }
  assert.throws(()=>learner.feedback(4095,'unknown'),RangeError)
  assert.equal(learner.score(4095,1),1)
})
