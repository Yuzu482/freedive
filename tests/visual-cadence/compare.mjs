import assert from 'node:assert/strict'
import {loss,severity} from './metrics.mjs'
import {outages} from './plan.mjs'
import {playback} from './measure.mjs'
import {team} from './team.mjs'

// Count from the original display clock. A skipped, undrawn or late slot
// cannot be recovered by relabeling a later frame.
export function summarize(clip,run,load,arm,round){
  const {until,samples,finishAt}=clip
  const {source,camera,relay,cost}=run
  const pauses=outages(load,round,finishAt)
  const seen=new Map()
  const marks=Array(until).fill('-')
  for(const [i,[slot,when]] of source.entries()){
    const lane=camera.owners?.[i]??0
    assert.ok(!seen.has(slot)&&slot>=0&&slot<until)
    assert.ok(slot>(source[i-1]?.[0]??-1))
    assert.ok(lane===0||lane===1&&arm==='both')
    const staged=camera.staged?.[i]??when
    // At a boundary the microsecond trace can round to either endpoint.
    for(const [start,end] of pauses[lane])
      assert.ok(staged<=Math.round(start*1000)||staged>=Math.round(end*1000))
    seen.set(slot,when)
    marks[slot]=lane?'R':'.'
  }
  assert.equal(until-seen.size,camera.lost)
  assert.equal(relay.delivered.length+relay.overwritten,seen.size)
  const {bursts,unseen}=loss(until,samples.map(s=>s.pts),seen)
  const lengths=bursts.map(([,n])=>n)
  const waits=run.trials[0].pictures.map(([slot,shown])=>{
    assert.ok(seen.has(slot)&&shown>=seen.get(slot))
    return (shown-seen.get(slot))/1000
  }).sort((a,b)=>a-b)
  const {ended,ready}=cost
  const wall=ended[0]-ready[0],cpu=ended[1]+ended[2]-ready[1]-ready[2]
  assert.ok(wall>0&&cpu>=0)
  return {arm,load,slots:until,missed:camera.lost,burstSlots:severity(lengths)[2].slots,
    longest:Math.max(0,...lengths),unseen,rescued:marks.filter(c=>c==='R').length,
    drawn:waits.length,drawP95:waits.length?waits[Math.ceil(.95*waits.length)-1]:null,
    cpu:100*cpu/wall,marks:marks.join('')}
}

export async function compare(input,loads=['normal','heavy'],round=0){
  const rows=[]
  for(const [i,load] of loads.entries()){
    // Alternate the order. Each arm owns the same five roles, one at a time.
    const arms=(i+round)%2?['both','base']:['base','both']
    const pair=[]
    for(const arm of arms){
      const workers=team({round,load,arm})
      try{
        const run=await playback(input,workers)
        pair.push(summarize(input.clip,run,load,arm,round))
      }finally{await workers.close()}
    }
    if(arms[0]==='both')pair.reverse()
    rows.push(...pair)
  }
  return rows
}
