import {FrameInbox,MAX_FRAMES,identity,reached,tooOld,type Capture,type Domain} from '../inbox.ts'
import type {Box} from '../../visual-local/task.ts'

// Optional producer-side diagnostics. Only these sampled differences
// can survive an expired or overwritten loan. No Cue or current-state API.
export const TRAIL_SLOTS=64
export const TRAIL_MS=2000
const clamp=(n:number)=>Math.max(0,Math.min(255,n))
type Stamp=Readonly<{
  slot:number;sample:number;coalesced:number;breaks:number;displayUs?:number
  capturedMs:number;sourceMs:number
}>
type Delta={kind:'activity';sites:number;area:Box;concentrated?:Box}|{kind:'baseline'|'below'|'held'|'cut'|'expired'}
type Trace=Readonly<{end:Stamp;from?:Stamp}&Delta>
type Entry={trace:Trace;status:'queued'|'seen'|'unconfirmed'}

// Trim isolated islands only when a single band dominates on each axis.
// Two empty sample cells separate bands. The inclusion/exclusion lower
// bound below avoids counting two unrelated strips as a dense rectangle.
function heaviest(projection:Uint16Array) {
  let start=0,end=-3,count=0,lo=0,hi=0,peak=0
  for(let i=0;i<projection.length;i++){
    if(!projection[i])continue
    if(i-end>2){start=i;count=0}
    end=i
    count+=projection[i]
    if(count>peak){peak=count;lo=start;hi=end+1}
  }
  return {lo,hi,peak}
}

function changes(a:Uint32Array,b:Uint32Array,w:number,h:number,sx:number,sy:number):Delta {
  const cols=Math.ceil(w/sx),rows=Math.ceil(h/sy)
  // Estimate a uniform grey offset from fixed grid locations. A change
  // of hue or alpha is still observable. This is not motion compensation.
  const offsets=[]
  for(let y=0;y<7;y++)for(let x=0;x<9;x++) {
    const i=Math.floor((y+.5)*rows/7)*cols+Math.floor((x+.5)*cols/9)
    offsets.push(((b[i]>>>8)&255)-((a[i]>>>8)&255))
  }
  offsets.sort((x,y)=>x-y)
  const shift=offsets[47]-offsets[15]<=3?offsets[31]:0
  const xs=new Uint16Array(cols),ys=new Uint16Array(rows)
  let l=w,r=0,t=h,d=0,sites=0
  for(let i=0;i<a.length;i++) {
    const u=a[i],v=b[i]
    if(u===v||Math.abs((v&255)-clamp((u&255)+shift))<24&&
      Math.abs(((v>>>8)&255)-clamp(((u>>>8)&255)+shift))<24&&
      Math.abs(((v>>>16)&255)-clamp(((u>>>16)&255)+shift))<24&&(v>>>24)===(u>>>24))continue
    const u1=i%cols,v1=Math.floor(i/cols)
    xs[u1]++
    ys[v1]++
    const x=u1*sx,y=v1*sy
    l=Math.min(l,x);r=Math.max(r,x+sx);t=Math.min(t,y);d=Math.max(d,y+sy)
    sites++
  }
  if(sites<3)return {kind:'below'}
  const area=Object.freeze({x:l,y:t,w:Math.min(w,r)-l,h:Math.min(h,d)-t})
  if(sites>=64) {
    const horizontal=heaviest(xs),vertical=heaviest(ys)
    const common=horizontal.peak+vertical.peak-sites
    const x=horizontal.lo*sx,y=vertical.lo*sy
    const width=Math.min(w,horizontal.hi*sx)-x,height=Math.min(h,vertical.hi*sy)-y
    if(common>=64&&common*3>=sites*2&&Math.min(width,height)>=6&&
       Math.max(width,height)>=32&&width*height<.45*w*h)
      return {kind:'activity',sites,area,concentrated:Object.freeze({x,y,w:width,h:height})}
  }
  return {kind:'activity',sites,area}
}

// A separate recorder at the point of capture. It must never wait for
// downstream recognition to close a source interval. One reader per inbox.
// Only settled slots can be reconciled. Descriptors never contain pixels.
export class RetainingInbox extends FrameInbox {
  private readonly trail:Entry[]=[]
  private previous?:Stamp
  private grid:Uint32Array
  private next:Uint32Array
  private sx:number
  private sy:number
  private pendingSlot?:number
  private retired=-1
  private newest=-1
  private watermark=-1

  constructor(domain:Domain,depth=MAX_FRAMES){
    super(identity(domain,domain.epoch),depth)
    this.sx=Math.ceil(domain.width/160)
    this.sy=Math.ceil(domain.height/120)
    const count=Math.ceil(domain.width/this.sx)*Math.ceil(domain.height/this.sy)
    this.grid=new Uint32Array(count)
    this.next=new Uint32Array(count)
  }
  get sampleBytes(){return this.grid.byteLength+this.next.byteLength}
  private expire(now:number) {
    if(!Number.isFinite(now)||now<0||now<this.watermark||this.state.closed)throw Error('Invalid capture trail clock')
    this.watermark=now
    while(this.trail.length&&reached(this.trail[0].trace.end.capturedMs,now,TRAIL_MS))
      this.retired=this.trail.shift()!.trace.end.slot
    if(this.previous&&tooOld(this.previous,now))this.clearReference()
  }
  private clearReference(){
    this.previous=undefined
    this.grid.fill(0)
    this.next.fill(0)
  }
  private sample(f:Capture):Trace {
    const {slot,sourceMs,capturedMs,raw}=f
    const {width,height,pixels,displayUs,sample,breaks,coalesced}=raw
    const end=Object.freeze({slot,sourceMs,capturedMs,displayUs,sample,breaks,coalesced})
    if(tooOld(f,capturedMs)||displayUs===undefined){
      this.clearReference()
      return Object.freeze({end,kind:displayUs===undefined?'cut':'expired'})
    }
    const from=this.previous
    let k=0
    for(let y=0;y<height;y+=this.sy)for(let x=0,i=y*width*4;x<width;x+=this.sx,i+=this.sx*4)
      this.next[k++]=pixels[i]|pixels[i+1]<<8|pixels[i+2]<<16|pixels[i+3]<<24
    const a=this.grid,b=this.next
    this.grid=b;this.next=a;this.previous=end
    if(!from)return Object.freeze({end,kind:'baseline'})
    const dt=capturedMs-from.capturedMs
    if(slot!==from.slot+1||sample!==from.sample+1||breaks!==from.breaks||coalesced!==from.coalesced||
      from.displayUs===undefined||displayUs<=from.displayUs||dt<=0||dt>67||
      Math.abs((displayUs-from.displayUs)/1000-dt)>34||sourceMs<from.sourceMs)
      return Object.freeze({end,kind:'cut'})
    if(sourceMs===from.sourceMs){
      if(a.some((v,i)=>v!==b[i])){
        this.clearReference()
        return Object.freeze({end,kind:'cut'})
      }
      return Object.freeze({end,kind:'held'})
    }
    return Object.freeze({from,end,...changes(a,b,width,height,this.sx,this.sy)})
  }
  override offer(frame:Capture){
    try{
      super.offer(frame)
      this.expire(frame.capturedMs)
      const trace=this.sample(frame)
      if(this.trail.length>=TRAIL_SLOTS)this.retired=this.trail.shift()!.trace.end.slot
      this.newest=frame.slot
      this.trail.push({trace,status:'queued'})
    }catch(e){this.stop();throw e}
  }
  override take(now:number,expectedSlot?:number){
    try{
      const loan=super.take(now,expectedSlot)
      this.expire(now)
      if(loan)this.pendingSlot=loan.frame.slot
      return loan
    }catch(e){this.stop();throw e}
  }
  // "observed" acknowledges only the presence of a usable local
  // observation, never the outcome of a desktop operation.
  override release(token:number,buffer:ArrayBuffer,observed=false){
    super.release(token,buffer)
    const row=this.trail.find(e=>e.trace.end.slot===this.pendingSlot)
    if(row)row.status=observed===true?'seen':'unconfirmed'
    this.pendingSlot=undefined
  }
  // after is the last settled display slot, initially one less than
  // the starting display slot. A truncated prefix is always unknown.
  losses(after:number,now:number) {
    this.expire(now)
    const next=this.pendingSlot??this.state.firstSlot
    const through=next===undefined?this.newest:next-1
    if(!Number.isSafeInteger(after)||after< -1||after>through)throw RangeError('Invalid trail cursor')
    const cutoff=Math.max(after,Math.min(through,this.retired))
    const entries=this.trail.filter(r=>r.trace.end.slot>cutoff&&r.trace.end.slot<=through)
    const records=entries.filter(r=>r.status!=='seen').map(r=>Object.freeze({
      reason:r.status==='queued'?'undelivered' as const:'unconfirmed' as const,...r.trace}))
    return Object.freeze({through,unavailable:cutoff-after,missing:through-cutoff-entries.length,
      records:Object.freeze(records)})
  }
  override stop(){
    super.stop()
    this.clearReference()
    this.trail.length=0
    this.pendingSlot=undefined
  }
}
