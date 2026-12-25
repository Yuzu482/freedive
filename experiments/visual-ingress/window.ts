import {Channels} from '../visual-channels/scheduler.ts'
import {Journal} from '../visual-channels/journal.ts'
import {equal,type Lane,type Reply,type Request,type Stamp,type Observation} from '../visual-channels/observation.ts'
import {marker} from '../visual-evidence/evidence.ts'
import {lateConfirmation,tooOld,type Capture,type Domain} from '../visual-evidence/inbox.ts'

type Clock=()=>number
export const RECEIPT_DEPTH=2
type Local=ReturnType<Channels['complete']>
type Pending={token:number;mark:Stamp;local:Local;before?:Stamp}
type LaneState={pending:Pending[];held?:Request;last?:Stamp;failed:number;peak:number;blocked:number}
const empty=():LaneState=>({pending:[],failed:-1,peak:0,blocked:0})

// No raster, transport object or mutable worker-owned metadata crosses
// the second boundary. A late receipt can invalidate a once-usable result.
// Never carry a pending confirmation across a previously rejected edge.
export function recheck(mark:Stamp,r:Observation,now:number,failed=-1,before?:Stamp):Observation {
  if(!Number.isFinite(now)||now<r.deliveredMs)throw Error('Invalid final receipt time')
  const stale=tooOld(mark,now)
  const cut=r.from!==undefined&&r.from<=failed
  const safe=r.cues.filter(c=>c.from>failed&&!tooOld(c,now)&&
    (c.slot===mark.slot||!lateConfirmation(c.sourceMs,now)))
  const vanished=!!r.cues.length&&!safe.length
  const drop=stale||cut||vanished
  const cause=stale?'expired':cut||vanished&&r.cues.every(c=>c.from<=failed)?'suspended':vanished?'late':r.cause
  return Object.freeze({...r,deliveredMs:now,cause,kind:drop?'gap':r.kind,
    withdraw:r.withdraw||drop,from:drop?undefined:r.from,pending:!drop&&r.pending,
    review:!drop&&before&&before.slot>failed&&!tooOld(before,now)?r.review:undefined,
    cues:Object.freeze(drop?[]:safe)})
}

// Single producer owner. The original scheduler remains responsible for
// transfer ownership, local temporal state, overload and expiry. Its local
// history is private. Only acknowledge() can append to the public journal.
export class Ingress {
  readonly #core:Channels
  readonly #final=new Journal()
  readonly #lanes={history:empty(),urgent:empty()}
  #head?:Stamp
  #clock=-1
  #closed=false
  #withdrawals=0
  constructor(domain:Domain){this.#core=new Channels(domain,'dual')}
  get state(){
    const lane=(s:LaneState)=>({waiting:s.pending.length,held:!!s.held,peak:s.peak,blocked:s.blocked})
    return {...this.#core.state,receipts:{history:lane(this.#lanes.history),urgent:lane(this.#lanes.urgent),
      withdrawals:this.#withdrawals}}
  }
  get drained(){
    const q=this.#core.state
    return !q.active&&!q.queue.busy&&!q.queue.waiting&&
      !this.#lanes.urgent.pending.length&&!this.#lanes.history.pending.length
  }
  #advance(now:number){
    if(this.#closed||!Number.isFinite(now)||now<0||now<this.#clock){
      this.stop()
      throw Error('Invalid ingress clock')
    }
    this.#clock=now
    return now
  }
  offer(f:Capture,source?:import('./spool.ts').Reader){
    try{
      this.#advance(f.capturedMs)
      this.#core.offer(f,source)
      this.#head=marker(f)
      this.#final.offer(this.#head)
    }catch(e){this.stop();throw e}
  }
  dispatch(clock:Clock,destination:Uint8Array){
    try{
      const v=this.#core.dispatch(()=>this.#advance(clock()),destination)
      if(v.picture&&!this.#final.present(this.#head!,v.picture.deliveredMs))
        throw Error('Raster publication disagrees')
      const jobs:Request[]=[]
      for(const lane of ['urgent','history'] as const){
        const ch=this.#lanes[lane],job=v.jobs.find(j=>j.lane===lane)
        if(ch.held&&job)throw Error('Duplicate inspector credit')
        if(job){
          ch.held=job
          if(ch.pending.length>=RECEIPT_DEPTH)ch.blocked++
        }
        // At most one pixel loan per lane, even during an ack outage.
        if(ch.held&&ch.pending.length<RECEIPT_DEPTH){
          jobs.push(ch.held)
          ch.held=undefined
        }
      }
      return {...v,jobs}
    }catch(e){this.stop();throw e}
  }
  inspect(job:Request,reply:Reply,now:number){
    try{
      this.#advance(now)
      const ch=this.#lanes[job.lane]
      if(ch.held||ch.pending.length>=RECEIPT_DEPTH)throw Error('No receipt credit')
      // complete verifies the originating request, transferred buffers,
      // task scope, temporal edge, bounds and TTL before freeing pixels.
      const local=Object.freeze(this.#core.complete(job,reply,now))
      const mark=marker(job.frame)
      if(!equal(mark,reply.mark))throw Error('Changed inspection stamp')
      const before=job.seed?marker(job.seed):job.reset?undefined:ch.last
      ch.pending.push({token:job.token,mark,local,before})
      ch.last=mark
      ch.peak=Math.max(ch.peak,ch.pending.length)
      // Expose a ticket, not a desktop action, or an ordered evidence entry.
      return Object.freeze({lane:job.lane,token:job.token,slot:mark.slot})
    }catch(e){this.stop();throw e}
  }
  acknowledge(lane:Lane,token:number,now:number){
    try{
      this.#advance(now)
      const ch=this.#lanes[lane],item=ch.pending[0]
      if(!item||item.token!==token)throw Error('Invalid or reordered final receipt')
      const {mark,local,before}=item
      ch.pending.shift()
      const result=recheck(mark,local.result,now,ch.failed,before)
      if(result.kind==='gap'&&local.result.kind!=='gap'){
        this.#withdrawals++
        if(result.cause!=='suspended')ch.failed=mark.slot
      }
      const disposition=this.#final.commit(lane,mark,result)
      const observation=Object.freeze({kind:local.result.kind,from:local.result.from,
        deliveredMs:local.result.deliveredMs})
      return Object.freeze({...local,head:this.#head!.slot,result,disposition,
        local:Object.freeze({head:local.head,disposition:local.disposition,result:observation})})
    }catch(e){this.stop();throw e}
  }
  // Pending metadata has a separate read surface. A caller must still
  // supply the precise current stamp. Even an ordered local confirmation
  // may be withdrawn. It never advances the public history cursor.
  read(head:Stamp,now:number){
    this.#advance(now)
    const settled=this.#final.read(head,now)
    if(!settled)return
    const ordered=this.#lanes.history
    if(ordered.pending.some(p=>equal(p.mark,head)&&
      recheck(head,p.local.result,now,ordered.failed,p.before).kind==='gap'))
      return Object.freeze({...settled,finding:undefined,pendingReceipt:true})
    const live=this.#core.read(head,now)?.finding
    if(live){
      const channel=this.#lanes[live.lane]
      const p=channel.pending.find(item=>equal(item.mark,head))
      if(p){
        const current=recheck(head,p.local.result,now,channel.failed,p.before)
        if(current.kind!=='gap'){
          const cues=live.lane==='history'?current.cues:Object.freeze(current.cues.filter(c=>c.slot===head.slot))
          if(!live.cues.length||cues.length)
            return Object.freeze({...settled,pendingReceipt:true,finding:Object.freeze({...live,cues,provisional:true})})
        }
      }
    }
    return Object.freeze({...settled,pendingReceipt:false})
  }
  since(after:number,now:number){return this.#final.since(after,this.#advance(now))}
  losses(after:number,now:number){return this.#core.losses(after,this.#advance(now))}
  stop(){
    if(this.#closed)return
    this.#closed=true
    this.#core.stop()
    this.#final.stop()
    this.#head=undefined
    for(const ch of Object.values(this.#lanes)){
      if(ch.held){
        ch.held.frame.raw.pixels.fill(0)
        ch.held.seed?.raw.pixels.fill(0)
      }
      ch.held=ch.last=undefined
      ch.pending.length=0
    }
  }
}
