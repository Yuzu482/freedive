import {EvidenceReader,marker} from '../visual-evidence/evidence.ts'
import {lateConfirmation,tooOld,type Capture} from '../visual-evidence/inbox.ts'
import type {Focus,Box} from '../visual-local/task.ts'
import type {Cue} from '../visual-local/observer.ts'

export type Stamp=ReturnType<typeof marker>
export type Lane='history'|'urgent'
export type Reading=ReturnType<EvidenceReader['observe']>
export type Request=Readonly<{
  lane:Lane; token:number; frame:Capture; seed?:Capture; reset:boolean
}>
export interface Reply {
  readonly lane:Lane
  readonly token:number
  readonly mark:Stamp
  readonly start:number
  readonly result:Reading
  readonly pixels:ArrayBuffer
  readonly seed?:ArrayBuffer
}
export const equal=(a:Stamp,b:Stamp)=>
  a.scope===b.scope&&a.revision===b.revision&&a.epoch===b.epoch&&a.width===b.width&&a.height===b.height&&
  a.slot===b.slot&&a.sample===b.sample&&a.breaks===b.breaks&&a.coalesced===b.coalesced&&
  a.displayUs===b.displayUs&&a.sourceMs===b.sourceMs&&a.capturedMs===b.capturedMs

// Only real adjacent callbacks may seed a short, provisional inspection.
// In particular a repeat of one source PTS cannot confirm a change.
export function adjacent(a:Stamp,b:Stamp){
  const delta=b.capturedMs-a.capturedMs
  return a.slot+1===b.slot&&a.sample+1===b.sample&&a.coalesced===b.coalesced&&a.breaks===b.breaks&&
    a.scope===b.scope&&a.epoch===b.epoch&&a.revision===b.revision&&a.width===b.width&&a.height===b.height&&
    a.displayUs!==undefined&&b.displayUs!==undefined&&b.displayUs>a.displayUs&&
    delta>0&&delta<=200/3&&Math.abs((b.displayUs-a.displayUs)/1000-delta)<=100/3&&
    b.sourceMs>=a.sourceMs&&!tooOld(a,b.sourceMs)
}

export class Inspector {
  private readonly reader:EvidenceReader
  private readonly lane:Lane
  private last=0
  constructor(lens:Focus,epoch:string,lane:Lane){
    this.reader=new EvidenceReader(lens,epoch)
    this.lane=lane
  }
  inspect(job:Request,clock:()=>number):Reply {
    const {frame,seed,lane,token,reset}=job
    if(lane!==this.lane||token!==this.last+1||seed&&(lane!=='urgent'||!reset||
       !adjacent(marker(seed),marker(frame))))throw Error('Misrouted inspection')
    this.last=token
    const start=clock()
    if(reset)this.reader.suspend(start)
    if(seed&&!tooOld(seed,start))this.reader.observe(seed,clock)
    const result=this.reader.observe(frame,clock)
    return {lane,token,mark:marker(frame),start,result,pixels:frame.raw.pixels.buffer as ArrayBuffer,
      ...(seed?{seed:seed.raw.pixels.buffer as ArrayBuffer}:{})}
  }
  stop(){this.reader.stop()}
}

function box(b:Box,m:Stamp):Box {
  const {x,y,w,h}=b
  if(![x,y,w,h].every(Number.isSafeInteger)||x<0||y<0||w<=0||h<=0||x+w>m.width||y+h>m.height)
    throw Error('Invalid observation bounds')
  return Object.freeze({x,y,w,h})
}
function copy(c:Cue,m:Stamp):Cue{
  if(!Number.isSafeInteger(c.from)||!Number.isSafeInteger(c.slot)||c.from<0||c.slot<=c.from||
     c.slot>m.slot||!Number.isFinite(c.sourceMs)||c.sourceMs<0||c.sourceMs>m.sourceMs||
     c.through!==undefined&&c.through!==m.slot||typeof c.confirmed!=='boolean'||
     !['text','icon','panel','surface'].includes(c.shape))throw Error('Invalid observation')
  const {from,slot,sourceMs,shape,confirmed}=c
  return Object.freeze({from,slot,sourceMs,shape,confirmed,bounds:box(c.bounds,m),
    ...(c.through===undefined?{}:{through:c.through})})
}

// Recheck on the receiving side: a worker can finish on time and wait
// too long for the recipient. An old pending cue cannot discard a newer one.
export function received(m:Stamp,r:Reading,now:number,prior?:Stamp){
  if(!['baseline','quiet','gap','review','held','change'].includes(r.kind)||
    typeof r.pending!=='boolean'||r.kind==='gap'&&r.cues.length||
    r.from!==undefined&&(!prior||prior.slot!==r.from||!adjacent(prior,m))||
    (r.review&&r.kind!=='gap'))throw Error('Invalid observation envelope')
  const expired=tooOld(m,now)
  const cues=r.cues.map(c=>copy(c,m)).filter(c=>!tooOld(c,now)&&
    (c.slot===m.slot||!lateConfirmation(c.sourceMs,now)))
  const late=r.cues.length!==0&&!cues.length
  const gap=expired||late||r.kind==='gap'
  const cause=expired?'expired':late?'late':r.cause
  const review=r.review&&!expired&&prior&&!tooOld(prior,now)?box(r.review,m):undefined
  return Object.freeze({
    kind:gap?'gap' as const:r.kind,from:gap?undefined:r.from,pending:!gap&&r.pending,
    cues:Object.freeze(gap?[]:cues),cause,review,deliveredMs:now,withdraw:gap&&r.kind!=='gap'
  })
}
export type Observation=ReturnType<typeof received>
