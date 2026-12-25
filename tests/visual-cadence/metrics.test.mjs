import assert from 'node:assert/strict'
import test from 'node:test'
import {loss,intervals,severity,pairedBursts} from './metrics.mjs'
test('count leading, internal and trailing runs without double-counting held source timestamps',()=>{
  const pts=[0,0,10,20,20,20,40,60,80]
  assert.deepEqual(loss(9,pts,new Set([2,5,7])),{
    bursts:[[0,2],[3,2],[6,1],[8,1]],distinct:6,unseen:3})
  assert.deepEqual(loss(9,pts,new Set()),{bursts:[[0,9]],distinct:6,unseen:6})
  assert.deepEqual(loss(9,pts,new Set(pts.keys())),{bursts:[],distinct:6,unseen:0})
  assert.deepEqual(intervals([0,1,3,4,5,8]),[[0,2],[3,3],[8,1]])
})
test('long-run severity uses inclusive thresholds without ever joining recordings',()=>{
  assert.deepEqual(severity([1,2,3,8,15,30]),{
    2:{count:5,slots:58},3:{count:4,slots:56},8:{count:3,slots:53},
    15:{count:2,slots:45},30:{count:1,slots:30}})
  assert.deepEqual(severity([])[3],{count:0,slots:0})
})
test('compare each clip only to its counterpart in the same round',()=>{
  const sample=(round,id,arm,n)=>({round,id,arm,metrics:{loss:{consecutiveSlots:n}}})
  const matched=[
    sample(1,'a','both',3),sample(0,'b','base',0),sample(0,'a','base',3),
    sample(0,'a','both',9),sample(1,'a','base',9),sample(0,'b','both',0)]
  assert.deepEqual(pairedBursts(matched),{fewer:1,same:1,more:1})
  assert.throws(()=>pairedBursts(matched.slice(1)))
})
