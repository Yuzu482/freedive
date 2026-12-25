import assert from 'node:assert/strict'
import test from 'node:test'
import {at} from '../visual-recorded/clips.mjs'
import {playback} from './measure.mjs'
import {outages} from './plan.mjs'
import {fixture} from './fixture.mjs'
import {team} from './team.mjs'

async function measure(t,load,arm,clips=[fixture(34)]){
  const group=team({round:0,load,arm})
  t.after(()=>group.close())
  const results=[]
  for(const [i,input] of clips.entries()){
    const r=await playback(input,group,{last:i===clips.length-1})
    assert.equal(r.generation,i+1)
    assert.equal(r.relay.missed,0)
    assert.equal(r.relay.overwritten+r.relay.delivered.length,r.source.length)
    assert.equal(r.source.length+r.camera.lost,input.clip.until)
    assert.ok(r.recovery.enabled)
    if(arm==='both'){
      const h=r.camera.carrier
      assert.ok(h.sent>0&&h.subscriptions.length===2)
      assert.ok(h.subscriptions[0].read>0)
      assert.equal(h.subscriptions[0].received+h.pending[0],h.sent)
      assert.equal(h.subscriptions[1].received+h.pending[1],h.sent)
      assert.ok(r.camera.counts.every(x=>x.loans.privateCopies===0))
    }
    assert.equal(r.trials[0].history.length,r.quick.history.length)
    assert.equal(r.trials[0].state.queue.sent,r.trials[0].state.queue.released)
    assert.equal(new Set(r.source.map(v=>v[0])).size,r.source.length)
    results.push(r)
  }
  assert.ok(group.closed)
  return results
}

test('single clock misses a long run, alternate clock supplies current slots without catch-up',async t=>{
  const [a]=await measure(t,'heavy','base'),[b]=await measure(t,'heavy','both')
  const [begin,end]=outages('heavy',0,at(34))[0][0]
  const whole=Array.from({length:34},(_,i)=>i).filter(i=>at(i)>=begin&&at(i+1)<=end)
  const old=new Map(a.source),guard=new Map(b.source.map(([s],i)=>[s,b.camera.owners[i]]))
  assert.ok(whole.length>=14)
  assert.ok(whole.every(s=>!old.has(s)))
  assert.ok(whole.some(s=>guard.get(s)===1))
  assert.ok(whole.every(s=>!guard.has(s)||guard.get(s)===1))
  for(const [s,t] of b.source)assert.ok(t>=Math.round(1000*at(s))&&t<=Math.round(1000*at(s+1)))
})
test('when both clocks stop there is no access to missed frames',async t=>{
  const [r]=await measure(t,'shared','both')
  const stops=outages('shared',0,at(34))
  const [start,end]=stops[1][0]
  assert.ok(end<=stops[0][0][1])
  for(const [s] of r.source)assert.ok(at(s)<start||at(s+1)>end)
  assert.ok(r.camera.lost>=2)
})
test('the same five workers release the old pool between two geometries',async t=>{
  const runs=await measure(t,'normal','both',[fixture(14),fixture(17,'orbit',192,128)])
  for(const r of runs){
    assert.equal(r.camera.extraBytes,r.camera.bytes/4)
    assert.equal(r.trials[0].history[0][7],-1)
    assert.equal(r.camera.counts.length,2)
  }
})
test('a bad frame aborts the crew and the next group can start',async t=>{
  const input=fixture(14)
  input.clip.frames.fill(new Uint8Array(1))
  await assert.rejects(measure(t,'normal','both',[input]),/capture|pixel/i)
  await measure(t,'normal','base',[fixture(14)])
})
