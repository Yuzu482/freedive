import assert from 'node:assert/strict'
import {Crew} from '../../experiments/visual-dispatch/crew.ts'
import {attach,releaseExtras} from '../../experiments/visual-cadence/exchange.ts'
import {connect} from './transfers.mjs'
import {outages} from './plan.mjs'

export function merge(primary,secondary,until,bytes){
  const both=[primary,secondary]
  const counts=both.map(({trace,...stats},lane)=>{
    assert.equal(trace.length,stats.published)
    assert.equal(stats.copies,stats.published+stats.superseded+stats.expired+stats.busy)
    return {...stats,lane}
  })
  const sorted=both.flatMap(({trace},lane)=>trace.map(x=>[...x,lane])).sort((a,b)=>a[0]-b[0])
  const times=[],staged=[],owners=[]
  for(const [i,[serial,slot,first,at,end,cpu,lane]] of sorted.entries()){
    assert.equal(serial,i+1)
    assert.ok(slot>(times.at(-1)?.[0]??-1)&&slot<until)
    assert.ok(first<=at&&at<=end&&(times.at(-1)?.[2]??0)<=at)
    times.push([slot,at,end,cpu])
    staged.push(first)
    owners.push(lane)
  }
  return {waits:primary.waits+secondary.waits,captured:times.length,lost:until-times.length,
    cpu:primary.cpu+secondary.cpu,times,staged,owners,counts,extraBytes:bytes}
}

class Team extends Crew {
  #guard
  #plan
  #lend
  constructor(block){
    super(new URL('./role.mjs',import.meta.url),{dual:block.arm==='both'})
    this.#guard=block.arm==='both'
    this.#plan=block
    this.#lend=this.#guard&&!block.copy
  }
  async run(jobs,...args){
    const camera=jobs.collector.data
    const relay=jobs.relay.data
    relay.lens=jobs.history.data.lens
    camera.periods=outages(this.#plan.load,this.#plan.round,camera.finishAt)
    if(!this.#guard)return super.run(jobs,...args)
    const pool=attach(camera.spool,this.#lend)
    relay.spool=camera.spool=jobs.reserve.data.spool=pool
    const session=this.#lend?connect(jobs,pool):undefined
    if(!session)jobs.reserve.data.camera=camera
    try{
      const r=await super.run(jobs,...args)
      assert.equal(Atomics.load(pool.control,1),1)
      r.collector=merge(r.collector,r.reserve,camera.until,pool.exchange.spares.byteLength)
      if(session)r.collector.carrier={...session.totals(),subscriptions:[r.relay.handles,r.reserve.handles]}
      return r
    }finally{
      session?.close()
      // All five participants have completed the generation or stopped.
      // The parent harness erases the original spool in playback.finally.
      releaseExtras(pool)
    }
  }
}

export function team(block){
  assert.ok(['base','both'].includes(block.arm))
  return new Team(block)
}
