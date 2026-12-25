import assert from 'node:assert/strict'
import test from 'node:test'
import {checkHeldRepeat} from './freshness.mjs'

const times=Array(39).fill(820000)
const capture=()=>({
  source:[[31,1035510],[32,1069906],[33,1112683]],
  relay:{taken:[[32,2,1070118]],delivered:[[32,1069906,1082402]]},
  trials:[{history:[],pictures:[[31,1038093]]}]
})
const check=(r,pts=times)=>checkHeldRepeat(r,pts,31,32,38,false)
test('one undrawn repeat expires at the handoff despite arriving just before 250 ms',()=>{
  const r=capture()
  check(r)
  r.relay.taken[0][2]=1069950
  r.relay.delivered[0][2]=1070000
  check(r)
  r.relay.delivered[0][2]--
  assert.throws(()=>check(r))
})
test('cannot bridge a missing, changed, drawn, ambiguous or reordered fresh repeat',()=>{
  for(const mutate of [
    r=>r.source.shift(),
    r=>r.source[2][0]++,
    r=>r.source[2][1]=1069998,
    r=>r.relay.taken[0][1]++,
    r=>r.relay.taken[0][2]=1069800,
    r=>r.relay.delivered[0][1]++,
    r=>r.relay.delivered.length=0,
    r=>r.trials[0].history.push([32]),
    r=>r.trials[0].pictures.push([32,1069990]),
    r=>r.trials[0].pictures.length=0
  ]){
    const r=capture()
    mutate(r)
    assert.throws(()=>check(r))
  }
  assert.throws(()=>check(capture(),times.with(32,820001)))
  assert.throws(()=>checkHeldRepeat(capture(),times,30,32,38,false))
  assert.throws(()=>checkHeldRepeat(capture(),times,31,32,32,false))
  assert.throws(()=>checkHeldRepeat(capture(),times,31,32,38,true))
})
