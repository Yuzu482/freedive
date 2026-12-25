import {isMainThread,type MessagePort} from 'node:worker_threads'
import {performance} from 'node:perf_hooks'
import {marker} from '../visual-evidence/evidence.ts'
import {identity,type Capture,type Domain} from '../visual-evidence/inbox.ts'
import type {Lane,Request,Stamp} from '../visual-channels/observation.ts'
import {Ingress} from './window.ts'
import {Grid,Links,MotionFeed,park} from './capture.ts'

type Token=ReturnType<Ingress['inspect']>
type Current=NonNullable<ReturnType<Ingress['read']>>
type Receipt=ReturnType<Ingress['acknowledge']>
type Due=Token&{due:number}
type Options={
  signal:Int32Array;origin:number;domain:Domain;slots:number;endMs:number
  ports:{history:MessagePort;urgent:MessagePort;motion?:MessagePort}
  sample:(slot:number,capturedMs:number)=>Capture
  // These hooks are for the local offline instrument only. No model,
  // application, permission prompt or desktop action runs on this worker.
  pause?:(slot:number)=>boolean
  floorMs?:(lane:Lane)=>number
  onCapture?:(stamp:Stamp,completed:number,paused:boolean,motion?:boolean)=>void
  onPicture?:(slot:number,deliveredMs:number,pixels:Uint8Array)=>void
  onSubmit?:(job:Request,posted:number)=>void
  onLocal?:(ticket:Token,now:number,entered:number,view:Current|undefined)=>void
  onReceipt?:(ticket:Token,r:Receipt,view:Current|undefined,events:ReturnType<Ingress['since']>)=>void
  onLoss?:(r:ReturnType<Ingress['losses']>)=>void
  onShed?:(at:number,slots:number[])=>void
}

// All monotone timestamps use performance.now() from this process. Drawing,
// ordered receipt and provisional read are separate observation points.
// The only waits are at the outer scheduling boundary, with atomic wakeup.
// Each turn checks acquisition before taking at most one reply or deadline.
export async function produce(options:Options){
  if(isMainThread)throw Error('Capture needs a dedicated worker')
  const {origin,signal,ports,domain,slots,endMs}=options
  const d=identity(domain,domain.epoch),clock=()=>performance.now()-origin
  const grid=new Grid(slots,endMs)
  const links=new Links(ports,origin)
  const motion=ports.motion?new MotionFeed(d,ports.motion):undefined
  const surface=new Uint8Array(d.width*d.height*4)
  const pipeline=new Ingress(d)
  const due:Record<Lane,Due[]>={history:[],urgent:[]}
  let head:Stamp|undefined,paused=false,cursor=0,through=-1,cpu=0,waits=0
  let settled:number|undefined
  function pump(){
    if(paused)return
    const {picture,jobs,shed}=pipeline.dispatch(clock,surface)
    if(shed.length)options.onShed?.(clock(),shed)
    if(picture){
      const view=pipeline.read(head!,picture.deliveredMs)
      if(!view||view.slot!==picture.slot)throw Error('Latest publication failed')
      options.onPicture?.(picture.slot,picture.deliveredMs,surface)
    }
    for(const job of jobs){
      const sent=clock()
      links.submit(job)
      options.onSubmit?.(job,sent)
    }
    const loss=pipeline.losses(through,clock())
    through=loss.through
    options.onLoss?.(loss)
  }
  function release(lane:Lane){
    const t=due[lane].shift()!
    const now=clock()
    const result=pipeline.acknowledge(lane,t.token,now)
    const events=pipeline.since(cursor,now)
    cursor=events.cursor
    options.onReceipt?.(t,result,pipeline.read(head!,now),events)
    pump()
  }
  function receive(lane:Lane){
    const packet=links.take(lane)
    if(!packet)return false
    const {job,reply,entered}=packet
    cpu+=packet.cpu
    const floor=options.floorMs?.(lane)??0
    if(!Number.isFinite(floor)||floor<0||floor>1000)throw Error('Invalid receipt floor')
    const now=clock()
    const ticket=pipeline.inspect(job,reply,now)
    const local=clock()
    const view=pipeline.read(head!,local)
    options.onLocal?.(ticket,local,entered,view)
    const list=due[lane]
    // Real local delivery releases one raster. The downstream completion
    // clock starts with the original worker start, never a later frame.
    list.push({...ticket,due:Math.max(list.at(-1)?.due??0,reply.start+floor)})
    if(list[0].due<=clock())release(lane)
    else pump()
    return true
  }
  const start=process.threadCpuUsage()
  try{
    for(;;){
      const version=Atomics.load(signal,0)
      if(Atomics.load(signal,1))throw Error('Capture cancelled')
      const now=clock()
      if(now>grid.deadline+5000||now>endMs+15000)throw Error('Capture failed to drain')
      if(now>=grid.deadline){
        const slot=grid.due(now)
        if(slot===undefined){
          paused=false
          pump()
        }else{
          const frame=options.sample(slot,now)
          if(frame.slot!==slot||frame.capturedMs!==now)throw Error('Incorrect source clock')
          paused=!!options.pause?.(slot)
          pipeline.offer(frame)
          head=marker(frame)
          pump()
          const sent=motion?.offer(frame,origin)
          options.onCapture?.(head,clock(),paused,sent)
        }
        continue
      }
      if(receive('urgent')||receive('history'))continue
      const h=due.history[0]?.due??Infinity,u=due.urgent[0]?.due??Infinity
      if(Math.min(h,u)<=now){release(h<=u?'history':'urgent');continue}
      if(grid.closed&&pipeline.drained){
        settled??=clock()
        motion?.reclaim()
        if(!motion||motion.state.sent===motion.state.returned)break
      }
      const next=Math.min(grid.deadline,h,u,endMs+15001)
      const wait=next-clock()
      if(wait>0){waits++;await park(signal,version,wait)}
    }
    const used=process.threadCpuUsage(start)
    return {cpu:used.user+used.system,inspectorMs:cpu,waits,lost:grid.lost,through,
      settled:settled!,state:pipeline.state,motion:motion?.state}
  }finally{
    links.stop()
    motion?.stop()
    pipeline.stop()
    surface.fill(0)
  }
}
