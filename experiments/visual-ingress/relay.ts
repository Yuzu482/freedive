import {performance} from 'node:perf_hooks'
import {isMainThread} from 'node:worker_threads'
import {marker} from '../visual-evidence/evidence.ts'
import type {Stamp,Lane} from '../visual-channels/observation.ts'
import {Ingress} from './window.ts'
import {Links,MotionFeed,park} from './capture.ts'
import type {produce} from './producer.ts'
import {Reader,type Spool} from './spool.ts'
import {Reserve} from './reserve.ts'
import type {MessagePort} from 'node:worker_threads'

type Ticket=ReturnType<Ingress['inspect']>&{due:number}
type Options=Omit<Parameters<typeof produce>[0],'slots'|'domain'|'sample'> & {
  spool:Spool
  skipped?:(slot:number,reason:'clock'|'raster')=>void
  received?:(slot:number,serial:number,arrivedMs:number)=>void
  applied?:(lane:Lane,time:number)=>void
  reserve?:MessagePort
  onReserve?:(reading:NonNullable<ReturnType<Reserve['take']>>)=>void
}

// A capture owns its timestamp from the instant Writer.acquire starts.
// Sample the clock BEFORE checking both the callback and the publication
// counter. If either is ahead, admit the capture before applying a reply.
// No mutex, pipeline timestamp substitution or waiting on the writer.
type Watermark=Pick<Reader,'position'|'published'|'writing'>
export class Handoff {
  readonly #source:Watermark
  readonly #clock:()=>number
  #through=-1
  #deferred=0
  #cancelled=0
  constructor(source:Watermark,clock:()=>number){this.#source=source;this.#clock=clock}
  get through(){return this.#through}
  get state(){return {deferred:this.#deferred,cancelled:this.#cancelled}}
  advance(time:number){
    if(!Number.isFinite(time)||time<this.#through||time<0)throw Error('Invalid handoff order')
    return this.#through=time
  }
  claim(){
    const sampled=this.#clock()
    const s=this.#source
    if(s.writing||s.position!==s.published){
      this.#deferred++
      return
    }
    return this.advance(sampled)
  }
  draw(){
    const start=this.claim()
    if(start===undefined)return
    let entered=false,cancelled=false
    return {
      clock:()=>{
        if(!entered){entered=true;return start}
        const done=this.claim()
        if(done!==undefined)return done
        // The private scratch copy raced a newer source callback. Abort
        // publication and keep the internal clock at transaction entry.
        // Neither the pixel buffer nor that timestamp may be delivered.
        cancelled=true
        this.#cancelled++
        return start
      },
      get cancelled(){return cancelled}
    }
  }
}

// Consumer of a real single-writer handoff. All slow work, even the
// scheduler and full-raster publication, is outside the collector. If a
// capture races a later-committed consumer operation, do not retime it or
// move the clock backwards. Report the boundary and wait for a fresh pair.
export async function relay(o:Options){
  if(isMainThread)throw Error('Relay needs a dedicated worker')
  const {origin,signal,ports,endMs,spool}=o
  const domain=spool.domain,clock=()=>performance.now()-origin
  const source=new Reader(spool)
  const order=new Handoff(source,clock)
  const held:Partial<Record<Lane,NonNullable<ReturnType<Links['take']>>>>={}
  const reserve=o.reserve?new Reserve(o.reserve,origin,source):undefined
  const q=new Ingress(domain)
  const links=new Links(ports,origin)
  const motion=ports.motion?new MotionFeed(domain,ports.motion):undefined
  const pixels=new Uint8Array(domain.width*domain.height*4)
  const ack:Record<Lane,Ticket[]>={history:[],urgent:[]}
  let head:Stamp|undefined,paused=false,seen=0,shown=0
  let waits=0,cpu=0,through=-1,cursor=0,settled:number|undefined
  let missed=0,rejected=0,ended=false
  const isLive=()=>seen===shown&&source.current(seen)
  function dispatch(){
    if(paused)return
    const draw=order.draw()
    if(!draw)return
    const {jobs,picture,shed}=q.dispatch(draw.clock,pixels)
    if(picture){
      if(!draw.cancelled&&source.current(seen)&&q.read(head!,picture.deliveredMs)){
        shown=seen
        o.onPicture?.(picture.slot,picture.deliveredMs,pixels)
        reserve?.present(head!,seen,clock())
      }else{
        rejected++
        o.skipped?.(picture.slot,'raster')
      }
    }
    if(shed.length)o.onShed?.(clock(),shed)
    for(const job of jobs){
      const sent=clock()
      links.submit(job)
      o.onSubmit?.(job,sent)
    }
    const losses=q.losses(through,order.through)
    through=losses.through
    o.onLoss?.(losses)
  }
  function release(lane:Lane){
    const now=order.claim()
    if(now===undefined)return
    const t=ack[lane].shift()!
    const r=q.acknowledge(lane,t.token,now)
    const events=q.since(cursor,now)
    cursor=events.cursor
    const view=isLive()?q.read(head!,now):undefined
    const disposition=!view&&r.disposition==='current'?'past':
      !view&&r.disposition==='provisional'?'superseded':r.disposition
    o.onReceipt?.(t,{...r,disposition},view,events)
    dispatch()
  }
  function receive(lane:Lane){
    const response=held[lane]??links.take(lane)
    if(!response)return false
    const applied=order.claim()
    if(applied===undefined){
      // One existing pixel credit stays outstanding until the new source
      // has been admitted. No duplicate worker request or unbounded queue.
      held[lane]=response
      return true
    }
    delete held[lane]
    const {job,reply,entered}=response
    cpu+=response.cpu
    const floor=o.floorMs?.(lane)??0
    if(!Number.isFinite(floor)||floor<0||floor>1000)throw Error('Invalid relay receipt delay')
    const token=q.inspect(job,reply,applied)
    o.applied?.(lane,applied)
    reserve?.observed(token.slot)
    const available=clock()
    const view=isLive()?q.read(head!,order.advance(available)):undefined
    o.onLocal?.(token,available,entered,view)
    const list=ack[lane]
    list.push({...token,due:Math.max(list.at(-1)?.due??0,reply.start+floor)})
    if(list[0].due<=clock())release(lane)
    else dispatch()
    return true
  }
  const start=process.threadCpuUsage()
  try{
    for(;;){
      const version=Atomics.load(signal,0)
      if(Atomics.load(signal,1))throw Error('Relay cancelled')
      const now=clock()
      if(now>endMs+15000)throw Error('Relay failed to drain')
      // A backlog is admitted chronologically. Copy and inspect the newest
      // picture first, once per batch. Never publish each old raster in turn.
      if(source.position<source.published){
        const upper=source.published
        while(source.position<upper){
          const sample=source.take()
          if(!sample)break
          const {frame,serial}=sample
          o.received?.(frame.slot,serial,clock())
          if(frame.capturedMs<order.through){
            missed++
            o.skipped?.(frame.slot,'clock')
            continue
          }
          order.advance(frame.capturedMs)
          paused=!!o.pause?.(frame.slot)
          head=marker(frame)
          seen=serial
          q.offer(frame,source)
          const routed=motion?.offer(frame,origin)
          o.onCapture?.(head,clock(),paused,routed)
        }
        if(source.current(seen))dispatch()
        if(source.position<source.published&&!source.writing)continue
      }
      if(!ended&&source.finished){
        ended=true
        paused=false
        dispatch()
        continue
      }
      if(!source.writing){
        if(receive('urgent')||receive('history'))continue
        const fallback=reserve?.take(clock)
        if(fallback){o.onReserve?.(fallback);continue}
        const h=ack.history[0]?.due??Infinity,u=ack.urgent[0]?.due??Infinity
        if(Math.min(h,u)<=clock()){release(h<=u?'history':'urgent');continue}
        if(ended&&q.drained&&!reserve?.state.busy){
          settled??=clock()
          motion?.reclaim()
          if(!motion||motion.state.sent===motion.state.returned)break
        }
      }
      // Publication always signals the consumer, even when all frames in
      // the previous batch raced a receipt. No callback or image is polled.
      const wake=source.writing?endMs+15001:
        Math.min(ack.history[0]?.due??Infinity,ack.urgent[0]?.due??Infinity,endMs+15001)
      const wait=wake-clock()
      if(wait>0){waits++;await park(signal,version,wait)}
    }
    const thread=process.threadCpuUsage(start)
    return {cpu:thread.user+thread.system,inspectorMs:cpu,waits,through,settled:settled!,
      state:q.state,motion:motion?.state,barrier:order.state,missed,rejected,overwritten:source.overwritten,reserve:reserve?.state}
  }finally{
    links.stop()
    motion?.stop()
    reserve?.stop()
    source.stop()
    q.stop()
    pixels.fill(0)
  }
}
