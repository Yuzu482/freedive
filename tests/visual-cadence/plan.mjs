import assert from 'node:assert/strict'
import {at,files} from '../visual-recorded/clips.mjs'

// Deterministic, label-free clock unavailability, not a CPU stressor.
// Durations are drawn from pauses in the preceding normal replay. The
// frequency, phase, and correlations are deliberately constructed here.
export const loads=['normal','intermittent','heavy','shared']
export function outages(load,round,end){
  assert.ok(loads.includes(load)&&Number.isInteger(round)&&round>=0&&round<4&&end>0)
  const primary=[],secondary=[]
  if(load==='normal')return [primary,secondary]
  const middle=load==='intermittent'
  const durations=middle?[76.1,163.4]:[515.6,76.1,238.1,163.4]
  const add=(list,t,span)=>{if(t<end)list.push([t,Math.min(end,t+span)])}
  for(let i=0;;i++){
    const start=at(10+7*round+i*(middle?55:34))-7
    if(start>=end)break
    const duration=durations[(i+round)%durations.length]
    add(primary,start,duration)
    // The second clock has independent stalls too. A common outage
    // overlaps the initial part of each long primary stall in shared.
    if(load==='shared'&&duration>200)add(secondary,start,105)
    add(secondary,start+650,middle?76.1:163.4)
  }
  return [primary,secondary]
}
export function plan(){
  const all=[...pairs()],out=[]
  for(let i=0;i<all.length;i+=2){
    const {round,group}=all[i]
    const shift=(round+group)%loads.length
    const levels=[...loads.slice(shift),...loads.slice(0,shift)]
    for(const load of levels){
      const order=all.slice(i,i+2)
      if(loads.indexOf(load)%2)order.reverse()
      for(const b of order)out.push({...b,load})
    }
  }
  return out
}



// Four-period balanced crossover. Every arm appears at each position
// once per four blocks and has every other arm as predecessor once.
// Never keep one arm's idle workers in another's CPU measurement.
export const arms=['base','pixels','crew','both']
const sequence=[[0,1,3,2],[1,2,0,3],[2,3,1,0],[3,0,2,1]]
const order=[0,4,8,1,5,9,2,6,10,3,7,11]
export function* blocks(){
  assert.equal(files.length,12)
  for(let round=0;round<4;round++){
    for(let n=0;n<3;n++){
      const group=(n+round)%3
      const items=Array.from({length:4},(_,position)=>{
        const i=4*group+(round+position)%4
        const index=order[i]
        return {round,group,position,id:files[index].id,index,level:'normal'}
      })
      const row=sequence[(group+round)%4]
      for(const arm of row)yield {round,group,arm:arms[arm],items}
    }
  }
}

export const selected=['base','both']
export function* pairs(){
  const all=[...blocks()]
  for(let i=0;i<all.length;i+=4){
    const {round,group,items}=all[i]
    const order=(round+group)%2?selected.toReversed():selected
    for(const arm of order)yield {round,group,arm,items}
  }
}
