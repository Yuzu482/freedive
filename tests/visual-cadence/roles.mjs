import {rawFrame} from '../visual-recorded/clips.mjs'
import {collect} from '../../experiments/visual-cadence/clock.ts'

const us=t=>Math.round(t*1000)
export function calendar(periods,ledger){
  let n=0
  return now=>{
    while(n<periods.length&&periods[n][1]<=now)n++
    const p=periods[n]
    if(!p||now<p[0])return now
    const last=ledger.at(-1)
    if(!last||last[0]!==n)ledger.push([n,us(now)])
    return p[1]
  }
}

// No labels, clip id, learned model, or future-frame access by the clocks.
// The harness supplies an immutable frame for the current slot on demand.
export function bind(data,lane,offer){
  const {spool,stopSignal,consumerSignal,samples,frames,until,finishAt,periods}=data
  const {scope,revision}=spool.domain
  const clip={info:spool.domain,samples,frame:i=>frames[i]}
  const trace=[],pauses=[]
  return async origin=>{
    const stats=await collect({origin,spool,stopSignal,consumerSignal,slots:until,endMs:finishAt,lane,offer,
      unavailableUntil:calendar(periods[lane],pauses),
      sample:(slot,capturedMs)=>({slot,scope,revision,capturedMs,sourceMs:samples[slot].pts,raw:rawFrame(clip,slot)}),
      measured:({serial,slot,staged,at,end,cpu})=>trace.push([serial,slot,us(staged),us(at),us(end),cpu])})
    return {trace,pauses,...stats}
  }
}
