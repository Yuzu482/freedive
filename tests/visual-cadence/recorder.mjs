// Test-only unbounded arrays. The experiment exposes bounded cursors only.
import assert from 'node:assert/strict'
import {areas,codes,roles,us} from './keys.mjs'

const describe=c=>[c.from,c.slot,c.through??c.slot,...areas(c.bounds)]
export function record(clip){
  const ledger={mode:'dual',pictures:[],history:[],urgent:[],events:[],hints:[],accepted:[],
    gaps:[],traces:[],skipped:[],missing:0,unavailable:0}
  const quick={history:[],urgent:[],events:[],hints:[]}
  const source=[],rejected=[],issued={history:new Map(),urgent:new Map()}
  let seq=0
  const hooks={
    onCapture(m,end,gate,sent){
      source.push([m.slot,us(m.capturedMs),us(end),Number(gate)])
      if(sent===false)rejected.push(m.slot)
    },
    onPicture(slot,when,pixels){
      assert.equal(Buffer.compare(pixels,clip.frame(slot)),0)
      ledger.pictures.push([slot,us(when)])
    },
    onSubmit({lane,token,seed},t){
      const queue=issued[lane]
      assert.ok(!queue.has(token)&&queue.size<2)
      queue.set(token,{t,seed:seed?.slot??-1})
    },
    onLocal({lane,token,slot},at,entered,view){
      const job=issued[lane].get(token)
      assert.ok(job&&job.t<=entered&&entered<=at&&job.at===undefined)
      const shown=!!(view?.pendingReceipt&&view.slot===slot&&view.finding?.lane===lane)
      if(shown){
        assert.ok(view.finding.provisional)
        for(const cue of view.finding.cues)quick[lane==='history'?'events':'hints'].push([slot,...describe(cue)])
      }
      Object.assign(job,{at,entered,shown})
    },
    onReceipt({lane,token,slot},report,view,log){
      const {start,finished,sent,disposition,result:r,head,local,waiting}=report
      const job=issued[lane].get(token)
      issued[lane].delete(token)
      const {at,t,entered,shown,seed}=job,h=lane==='history'
      assert.ok(sent<=t&&entered<=start&&start<=finished&&finished<=local.result.deliveredMs&&
        local.result.deliveredMs<=at&&at<=r.deliveredMs)
      const index=codes.indexOf(r.kind),role=roles.indexOf(disposition)
      assert.ok(index>=0&&role>=0)
      ledger[lane].push([slot,us(sent),us(start),us(finished),us(r.deliveredMs),head,index,
        r.from??-1,role,h?waiting:seed])
      const early=roles.indexOf(local.disposition)
      if(shown)assert.equal(early,h?0:3)
      quick[lane].push([slot,us(t),us(entered),us(at),local.head,codes.indexOf(local.result.kind),
        local.result.from??-1,early,Number(shown)])
      assert.equal(log.lost,0)
      assert.equal(log.events.length,h?r.cues.length+Number(r.kind==='gap'):0)
      for(const e of log.events){
        assert.equal(e.slot,slot)
        assert.equal(e.id,++seq)
        assert.equal(e.end.sample,slot+1)
        assert.equal(e.end.sourceMs,clip.samples[slot].pts)
        if(e.kind==='gap')ledger.gaps.push([slot,e.cause,e.previous??-1,...(e.review?[areas(e.review)]:[])])
        else ledger.events.push([slot,...describe(e.cue)])
      }
      if(!h){
        if(disposition==='provisional')for(const c of r.cues)
          if(c.slot===slot)ledger.hints.push([slot,...describe(c)])
        for(const c of r.cues)ledger.accepted.push([slot,...describe(c)])
      }
      if(disposition==='current'){
        assert.equal(view?.slot,slot)
        assert.equal(view?.pendingReceipt,false)
        assert.equal(view?.finding?.lane,lane)
      }
    },
    onLoss(r){
      ledger.missing+=r.missing
      ledger.unavailable+=r.unavailable
      for(const e of r.records)ledger.traces.push([e.end.slot,e.reason==='undelivered'?0:1,e.kind,
        ...(e.kind==='activity'?[e.sites,areas(e.area),e.concentrated?areas(e.concentrated):null]:[])])
    },
    onShed(now,array){ledger.skipped.push([us(now),...array])}
  }
  return {
    hooks,
    finish({cpu,inspectorMs,waits,lost,through,settled,state,motion}){
      assert.equal(issued.history.size+issued.urgent.size,0)
      assert.equal(source.length+lost,clip.until)
      assert.equal(through,source.at(-1)?.[0]??-1)
      return {source,cpu,waits,settled:us(settled),trials:[{...ledger,through,state,cpu:us(inspectorMs)}],quick,
        ...(motion?{feed:{...motion,rejected}}:{})}
    }
  }
}
