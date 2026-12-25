// Instrumentation lives in the offline relay, never in the collector.
// No sample list, clip identifier, future frame or scoring labels here.
import {Continuity} from '../../experiments/visual-continuity/continuity.ts'

export function monitor(spool,lens,clock,enabled){
  const gate=enabled?new Continuity({spool,lens,clock}):undefined
  const hints=[],checks=[],retries=[]
  let head
  function record(list,d,start,results){
    const visible=results.length?gate.read(head):[]
    const end=clock()
    list.push([d,head.slot,Math.round(start*1000),Math.round(end*1000),visible.length])
    for(const h of visible){
      const {x,y,w,h:height}=h.bounds
      hints.push({kind:h.kind,from:h.from,onset:h.onset,support:h.support,decision:h.decision,
        head:h.head.slot,receiptHead:h.receiptHead,sourceMs:h.sourceMs,originalMs:h.origin.sourceMs,
        match:h.match,shape:h.shape,box:[x,y,w,height],event:h.event,generation:h.generation,
        eventSlot:h.eventSlot,receiptMs:h.receiptMs,publishedMs:h.deliveredMs,readMs:end})
    }
  }
  function wire(hooks){
    if(!gate)return hooks
    return {
      ...hooks,
      onPicture(slot,when,pixels){
        hooks.onPicture(slot,when,pixels)
        gate.picture(slot,when)
        const d=gate.pending
        if(d!==undefined)record(retries,d,clock(),gate.retry())
      },
      onLocal(token,at,entered,view){
        hooks.onLocal(token,at,entered,view)
        if(token.lane==='history')gate.preview(token.slot,view)
      },
      onReceipt(ticket,report,view,log){
        hooks.onReceipt(ticket,report,view,log)
        if(ticket.lane!=='history')return
        const observe=log.events.length>0||report.result.kind==='baseline'
        const start=observe?clock():0
        const results=gate.receipt(report,view,log)
        if(observe)record(checks,report.slot,start,results)
      }
    }
  }
  return {
    wire,
    admit(m,serial){head=m;gate?.capture(m,serial)},
    finish(){return {enabled,hints,checks,retries,stats:gate?.stats??null}},
    stop(){gate?.stop()}
  }
}
