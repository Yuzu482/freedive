import {capturePlane,viewing} from './transfers.mjs'
import {bind,calendar} from './roles.mjs'
import {workerData} from 'node:worker_threads'
import {serve} from '../../experiments/visual-dispatch/station.ts'

// Only the clocks and the display sink see the source pixels. The relay
// records output for offline scoring. No labels or future-frame hints.
const {role,configuration:{dual}}=workerData
if(role==='collector'&&dual){
  serve((_,data)=>capturePlane(data,0,bind))
}else if(role==='collector'){
  const {collect}=await import('../../experiments/visual-ingress/collector.ts')
  const {rawFrame}=await import('../visual-recorded/clips.mjs')
  serve((_,data)=>{
    const {spool,stopSignal,consumerSignal,samples,frames,until,finishAt}=data
    const {scope,revision}=spool.domain
    const clip={info:spool.domain,samples,frame:i=>frames[i]}
    const times=[],pauses=[]
    return async origin=>{
      const meta=await collect({origin,unavailableUntil:calendar(data.periods[0],pauses),spool,stopSignal,consumerSignal,slots:until,endMs:finishAt,
        sample:(slot,capturedMs)=>({slot,scope,revision,capturedMs,sourceMs:samples[slot].pts,raw:rawFrame(clip,slot)}),
        measured:(slot,b,e,c)=>times.push([slot,Math.round(b*1000),Math.round(e*1000),c])})
      return {...meta,times,pauses}
    }
  })
}else if(role==='relay'){
  const {monitor}=await import('./observer.mjs')
  const {relay}=await import('../../experiments/visual-ingress/relay.ts')
  const {us,codes,areas}=await import('./keys.mjs')
  const {record}=await import('./recorder.mjs')
  serve((_,data)=>viewing(data,0,()=>{
    const {spool,signal,ports,samples,frames,until,finishAt,floor=0}=data
    const logger=record({info:spool.domain,samples,until,frame:i=>frames[i]})
    const skipped=[],taken=[],replies=[],hints=[],applied={history:[],urgent:[]}
    const before=logger.hooks.onCapture
    let count=0
    return async origin=>{
      const observer=monitor(spool,data.lens,()=>performance.now()-origin,true)
      try{
        const info=await relay({origin,ports,signal,endMs:finishAt,spool,reserve:ports.reserve,
          pause:()=>false,floorMs:()=>floor,...observer.wire(logger.hooks),
          onCapture(...args){before(...args);observer.admit(args[0],taken.at(-1)[1]);count++},
          applied:(lane,ms)=>applied[lane].push(us(ms)),
          onReserve:r=>{
            const ok=r.status==='provisional'
            replies.push([r.slot,r.serial,us(r.sent),us(r.start),us(r.finished),us(r.now),r.cpu,r.copies,
              r.status,ok?codes.indexOf(r.kind):-1,ok?r.from:-1])
            if(ok)for(const c of r.cues)hints.push([r.slot,c.from,c.slot,c.through??c.slot,...areas(c.bounds)])
          },
          skipped:(slot,reason)=>skipped.push([slot,reason]),
          received:(slot,serial,now)=>taken.push([slot,serial,us(now)])})
        return {recovery:observer.finish(),...logger.finish({...info,lost:until-count}),reserve:{...info.reserve,replies,hints},
          relay:{skipped,taken,applied,barrier:info.barrier,missed:info.missed,
            overwritten:info.overwritten,rejected:info.rejected}}
      }finally{observer.stop()}
    }
  }))
}else{
  const {bindReserve,bindReader}=await import('../../experiments/visual-dispatch/observers.ts')
  if(role==='reserve'){
    const {Standby}=await import('../../experiments/visual-ingress/reserve.ts')
    if(!dual)serve((_,data)=>bindReserve(data,Standby))
    else serve((_,data)=>viewing(data,1,()=>{
      const idle=bindReserve(data,Standby),clock=capturePlane(data.camera,1,bind)
      return async origin=>(await Promise.all([clock(origin),idle()]))[0]
    }))
  }else{
    const {Inspector}=await import('../../experiments/visual-channels/observation.ts')
    serve((lane,data)=>bindReader(lane,data,Inspector))
  }
}
