import {createActivityLearner} from './learning.js'
import {attachPatterns,type ExperienceTask} from './experience.js'
import {measureMotion,type MotionSample} from './motion.js'
import {thumbnail,detailActivity,width,height,cols,rows,type ImagePlane} from './thumbnail.js'
import type {InteractionPort,Operation,TaskStep} from './interaction.js'

export type StreamKey=Readonly<{runId:string,scope:string,epoch:string}>
export type StreamFrame=StreamKey & ImagePlane & Readonly<{
  seq:number,atMs:number,discontinuity?:boolean
}>
export type VisualAlert=Readonly<{
  cell:number,seq:number,atMs:number,score:number,strength:number,protected:boolean
}>
export type VisualUpdate=Readonly<{
  seq:number,atMs:number,scene:number,kind:MotionSample['kind']|'baseline'|'gap',
  dx:number,dy:number,confidence:number,alerts:readonly VisualAlert[]
}>
export type VisualSnapshot=Readonly<{latest:VisualUpdate,recent:readonly VisualAlert[]}>
export type VisualOptions=StreamKey & Readonly<{
  learning?:boolean
  /** Opt in with a fresh task from the host's scoped memory. */
  experience?:ExperienceTask
  /** Source cadence, not a request to change the capture rate. */
  sourceFps?:number
  /** Zero-based row-major cells in the 10 by 6 screen grid. */
  protectedCells?:readonly number[]
}>
export interface VisualStream {
  push(frame:StreamFrame):VisualUpdate|undefined
  read(key:StreamKey,nowMs:number):VisualSnapshot|undefined
  feedback(alert:VisualAlert,verdict:'important'|'noise',nowMs:number):boolean
  invalidate():void
  close():void
}

const budget=4,threshold=.25,freshMs=120,historyMs=500
const validTime=(n:number)=>Number.isFinite(n)&&n>=0
const validKey=(s:string)=>typeof s==='string'&&s.length<=256&&!!s.trim()

/** One producer, one authorized task and one capture epoch. An update is a
 * hint for re-observation. It has no control reference or dispatch capability. */
export function createVisualStream(options:VisualOptions):VisualStream{
  const {runId,scope,epoch,protectedCells=[],learning=true,sourceFps=30}=options
  if(![runId,scope,epoch].every(validKey)||typeof learning!=='boolean'||
     !Number.isFinite(sourceFps)||sourceFps<3||sourceFps>480||
     !Array.isArray(protectedCells)||protectedCells.length>budget||
     Array.from(protectedCells).some(i=>!Number.isInteger(i)||i<0||i>=cols*rows))
    throw RangeError('invalid-visual-options')
  // Slow recordings can legitimately have more than 100 ms between two
  // source frames. Never extend the age allowed at model handoff.
  const maxGapMs=Math.max(100,1500/sourceFps)
  const protectedSet=new Set(protectedCells)
  const learner=learning?createActivityLearner(cols*rows):undefined
  const active=new Uint8Array(cols*rows)
  const matches=(key:StreamKey)=>key.runId===runId&&key.scope===scope&&key.epoch===epoch
  let prev=thumbnail(protectedSet),next=thumbnail(protectedSet)
  let latest:VisualUpdate|undefined,scene=0,closed=false
  let lastSeq=-1,lastAt=-1,readThrough=-1
  let w=0,h=0,format:ImagePlane['format']
  // Exact object identities are the single-use local feedback handles. A
  // high-rate source cannot grow this history or the feature table unbounded.
  const events=new Set<VisualAlert>()
  const voted=new WeakSet<VisualAlert>()
  const patterns=learning&&options.experience?
    attachPatterns(options.experience,{runId,scope},close):undefined
  function barrier(recoverable=false){
    // A gap discards priors and all pre-gap evidence. Only a new continuous
    // tail can contribute. A cut or identity change retires the collector.
    if(scene>0){
      if(recoverable)patterns?.resetSegment()
      else patterns?.disable()
    }
    events.clear()
    prev.clear()
    active.fill(0)
    learner?.reset()
    scene++
  }

  function rank(motion:MotionSample,seq:number,atMs:number,gray:boolean){
    const alerts:VisualAlert[]=[]
    // Break competition with continuing animation in favour of new onsets.
    // This affects the shortlist only, never the minimum evidence threshold.
    const priority=(a:VisualAlert)=>a.score+(!active[a.cell]?threshold:0)
    for(let cell=0;cell<cols*rows;cell++){
      const watched=protectedSet.has(cell)
      let strength=motion.local[cell]
      if(watched){
        const detail=detailActivity(prev.details.get(cell)!,next.details.get(cell)!,gray)
        strength=Math.max(strength,motion.raw[cell],detail)
      }
      // Score using the preceding observations only. A protected region
      // keeps its place even if it has been blinking since the first frame.
      const local=watched||!learner?strength:learner.score(cell,strength,motion.sites[cell])
      const score=watched||!patterns?local:patterns.calibrate(cell,strength,motion.sites[cell],local)
      if(!watched)learner?.observe(cell,strength,motion.sites[cell])
      if(score<threshold)continue
      const alert={cell,seq,atMs,score,strength,protected:watched}
      let position=0
      while(position<alerts.length){
        const old=alerts[position]
        if(old.protected!==watched?watched:priority(old)<priority(alert))break
        position++
      }
      if(position<budget){
        alerts.splice(position,0,alert)
        if(alerts.length>budget)alerts.pop()
      }
    }
    for(let i=0;i<active.length;i++)active[i]=Number(motion.local[i]>=threshold)
    return alerts
  }

  function push(frame:StreamFrame){
    const generation=scene
    if(closed||!matches(frame))return
    const {seq,atMs,width:w0,height:h0,format:fmt,pixels,discontinuity}=frame
    if(closed||generation!==scene)return
    if(!Number.isSafeInteger(seq)||seq<0||!validTime(atMs))throw RangeError('invalid-frame-clock')
    if(seq<=lastSeq||atMs<=lastAt)return
    next.sample({width:w0,height:h0,format:fmt,pixels})
    let kind:VisualUpdate['kind']='baseline',dx=0,dy=0,confidence=0
    let alerts:VisualAlert[]=[]
    if(!latest){
      if(scene===0)barrier()
      else kind='gap'
    }else if(seq!==lastSeq+1||atMs-lastAt>maxGapMs||discontinuity||
            w!==w0||h!==h0||format!==fmt){
      kind='gap'
      barrier(!discontinuity&&w===w0&&h===h0&&format===fmt)
    }else{
      const motion=measureMotion(prev.luma,next.luma,width,height,cols,rows)
      kind=motion.kind
      if(kind==='cut'||kind==='unknown')barrier(kind==='unknown')
      else{
        dx=motion.dx
        dy=motion.dy
        confidence=motion.confidence
        alerts=rank(motion,seq,atMs,fmt==='gray8')
      }
    }
    w=w0
    h=h0
    format=fmt
    lastSeq=seq
    lastAt=atMs
    const swap=prev
    prev=next
    next=swap
    for(const alert of alerts){
      patterns?.published(alert.cell)
      Object.freeze(alert)
      events.add(alert)
    }
    for(const event of events){
      if(events.size<=256&&atMs-event.atMs<=historyMs)break
      events.delete(event)
    }
    latest=Object.freeze({seq,atMs,scene,kind,dx,dy,confidence,alerts:Object.freeze(alerts)})
    return latest
  }

  function fresh(nowMs:number){
    if(closed||!latest||!validTime(nowMs)||nowMs<readThrough||nowMs<latest.atMs)return false
    readThrough=nowMs
    return nowMs-latest.atMs<=freshMs
  }
  function read(key:StreamKey,nowMs:number){
    if(!matches(key)||!latest||!fresh(nowMs))return
    const byCell=new Map<number,VisualAlert>()
    for(const event of events)if(nowMs-event.atMs<=historyMs)byCell.set(event.cell,event)
    for(const event of latest.alerts)byCell.delete(event.cell)
    const recent=Array.from(byCell.values()).sort((a,b)=>
      Number(b.protected)-Number(a.protected)||b.seq-a.seq||b.score-a.score).slice(0,8)
    return Object.freeze({latest,recent:Object.freeze(recent)})
  }
  function feedback(alert:VisualAlert,verdict:'important'|'noise',nowMs:number){
    if(!learner||!events.has(alert)||alert.protected||voted.has(alert)||
       (verdict!=='important'&&verdict!=='noise')||!fresh(nowMs)||nowMs-alert.atMs>historyMs)return false
    voted.add(alert)
    learner.feedback(alert.cell,verdict)
    patterns?.feedback(alert.cell,verdict)
    return true
  }
  function invalidate(){
    if(closed)return
    patterns?.disable()
    latest=undefined
    barrier()
    next.clear()
  }
  function close(){invalidate();closed=true}
  return Object.freeze({push,read,feedback,invalidate,close})
}

function hint({latest,recent}:VisualSnapshot,nowMs:number){
  const {kind,alerts,dx,dy,atMs}=latest
  if(kind==='gap'||kind==='baseline'||kind==='cut'||kind==='unknown')return
  if(!alerts.length&&!recent.length&&kind==='still')return
  const cells=alerts.map(a=>a.cell).join(',')||'-'
  const past=recent.slice(0,4).map(a=>a.cell+'@'+Math.round(nowMs-a.atMs)+'ms').join(',')||'-'
  return 'Visual hints only (10x6 cells, row-major from 0). '+kind+' '+dx+','+dy+
    ' in 160x90, age '+Math.round(nowMs-atMs)+'ms. Changed '+cells+'. Earlier '+past+'.'
}

/** Sample the current stream only when the host already needs a model turn.
 * Keep the host revision and cancellation signal independent of the video. */
export function withVisualContext<R>(
  port:InteractionPort<R>,
  source:(step:TaskStep,scope:string)=>{stream:VisualStream,epoch:string}|undefined,
  clock:()=>number=()=>performance.now()
):InteractionPort<R>{
  return {
    async observe(step,goal,signal){
      const view=await port.observe(step,goal,signal)
      if(signal.aborted||view.invalidated?.aborted)return view
      const {scope,context}=view
      const feed=source(step,scope)
      if(!feed)return view
      const now=clock()
      const snapshot=feed.stream.read({runId:step.runId,scope,epoch:feed.epoch},now)
      const extra=snapshot&&hint(snapshot,now)
      if(!extra||context!==undefined&&!context.trim())return view
      const combined=context?context+'\n'+extra:extra
      if(combined.length>2048)return view
      return {scope,context:combined,revision:view.revision,candidates:view.candidates,
        invalidated:view.invalidated,experience:view.experience,...(view.replanned ? {replanned:true} : {})}
    },
    current:view=>port.current(view),
    revalidate:(op,signal)=>port.revalidate(op,signal),
    ...(port.allowReplan ? {allowReplan:(op:Operation)=>port.allowReplan!(op)} : {}),
    dispatch:(op,signal,withdraw)=>port.dispatch(op,signal,withdraw),
    readback:(op,receipt,signal)=>port.readback(op,receipt,signal),
  }
}
