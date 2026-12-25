import {check, type Capture} from '../visual-evidence/inbox.ts'
import {displayMs,Grid} from '../visual-ingress/capture.ts'
import {validate,type Spool} from '../visual-ingress/storage.ts'

// Keep the existing eight logical slots and the reader's two generation
// checks. Each capture clock also owns exactly one unpublished pixel page.
// Swap page numbers, never a whole image, inside the publication fence.
const PUBLISHED=0,CLOSED=1,WRITING=2,CELL=3,FIELDS=7
const HEAD=0,PRIMARY=1,SECONDARY=2,PREVIEW=3,MAP=5
const limit=0x7fffffff
export type Lane=0|1
export type Pool=Spool & {borrowed:boolean;exchange:{state:Int32Array;spares:Uint8Array}}
export type Offer=(page:number,bytes:Uint8Array)=>boolean
export type Window={slots:number;endMs:number}

export function attach(s:Spool,borrowed=false):Pool {
  validate(s) // reuse the original domain, bounds and SAB validation
  if(s.control.some(v=>v!==0)||'exchange' in s)throw Error('Need an unused spool')
  const state=new Int32Array(new SharedArrayBuffer(4*(MAP+s.depth)))
  for(let i=0;i<s.depth;i++)state[MAP+i]=i
  const spares=new Uint8Array(new SharedArrayBuffer(2*s.pixels.byteLength/s.depth))
  if(Atomics.compareExchange(s.control,WRITING,0,2)!==0)throw Error('Duplicate pool')
  return {...s,borrowed,exchange:{state,spares}}
}

export function pages(s:Pool){
  const {depth,pixels,exchange:{state,spares}}=s
  const bytes=pixels.byteLength/depth
  if(!(state instanceof Int32Array)||state.length!==MAP+depth||
     !(spares instanceof Uint8Array)||spares.length!==2*bytes||
     !(state.buffer instanceof SharedArrayBuffer&&spares.buffer instanceof SharedArrayBuffer)||
     new Set([state.buffer,spares.buffer,s.control.buffer,s.pixels.buffer,s.meta.buffer]).size!==5)
    throw Error('Invalid capture pool')
  return Array.from({length:depth+2},(_,i)=>i<depth?
    pixels.subarray(i*bytes,(i+1)*bytes):spares.subarray((i-depth)*bytes,(i-depth+1)*bytes))
}

// Used only between the two checks on the very same logical serial.
export function physical(s:Pool,index:number){
  const n=Atomics.load(s.exchange.state,MAP+index)
  if(n<0||n>=s.depth+2)throw Error('Invalid exchange page')
  return n
}
// A new image being prepared invalidates an old "current" answer. A
// suspended clock must no longer inhibit readers once its peer has
// published that slot or a newer one.
export function preparing(s:Pool){
  const {state}=s.exchange
  const head=Atomics.load(state,HEAD)
  return Atomics.load(state,PREVIEW)>head||Atomics.load(state,PREVIEW+1)>head
}
export function releaseExtras(s:Pool){
  Atomics.store(s.control,CLOSED,-1)
  s.exchange.spares.fill(0)
  s.exchange.state.fill(0)
}

export function current(t:number,w:Window){
  if(!Number.isFinite(t))throw Error('Invalid time')
  if(t<0||t>=w.endMs)return
  let slot=Math.min(w.slots-1,Math.floor(t*.03))
  if(t<displayMs(slot))slot--
  else if(slot+1<w.slots&&displayMs(slot+1)<=t)slot++
  return slot
}

type Commit={serial:number;slot:number;at:number;end:number}
type Attempt=Commit|'busy'|'superseded'|'expired'
export class Publisher {
  readonly #s:Pool
  readonly #w:Window
  readonly #id:number
  readonly #pages:Uint8Array[]
  #free:number
  readonly #offer?:Offer
  #pending?:Capture
  #active=true
  #last=-1

  constructor(s:Pool,lane:Lane,w:Window,offer?:Offer){
    this.#offer=offer
    new Grid(w.slots,w.endMs)
    if(w.slots>limit||!(lane===0||lane===1))throw Error('Invalid source')
    this.#pages=pages(s)
    this.#s=s
    this.#id=PRIMARY+lane
    this.#w={slots:w.slots,endMs:w.endMs}
    this.#free=s.depth+lane
    if(Atomics.load(s.control,CLOSED)||Atomics.load(s.control,WRITING)===0||
       Atomics.compareExchange(s.exchange.state,this.#id,0,1)!==0)throw Error('Duplicate or closed clock')
  }

  get next(){return Atomics.load(this.#s.exchange.state,HEAD)}

  #live(){
    if(!this.#active||Atomics.load(this.#s.control,CLOSED))throw Error('Inactive capture clock')
  }

  // A worker delayed anywhere here owns only its private staging page.
  // No acquisition timestamp or history credit has been issued yet.
  stage(f:Capture){
    this.#live()
    if(this.#pending)throw Error('Unresolved capture')
    check(f,this.#s.domain)
    if(f.capturedMs<this.#last||current(f.capturedMs,this.#w)!==f.slot)throw Error('Wrong display slot')
    if(f.slot<this.next)return false
    this.#last=f.capturedMs
    Atomics.store(this.#s.exchange.state,PREVIEW+this.#id-PRIMARY,f.slot+1)
    const leased=this.#offer?.(this.#free,f.raw.pixels)
    if(!leased)this.#pages[this.#free].set(f.raw.pixels)
    this.#pending={...f,raw:{...f.raw,pixels:leased?f.raw.pixels:this.#pages[this.#free]}}
    return true
  }

  commit(clock:()=>number):Attempt{
    this.#live()
    const f=this.#pending
    if(!f)throw Error('No staged page')
    this.#pending=undefined
    const {control,depth,meta,domain,exchange:{state}}=this.#s
    const ticket=PREVIEW+this.#id-PRIMARY
    if(Atomics.compareExchange(control,WRITING,2,1)!==2){
      Atomics.store(state,ticket,0)
      return 'busy'
    }
    try{
      this.#live()
      const at=clock()
      if(!Number.isFinite(at)||at<this.#last)throw Error('Backward capture clock')
      this.#last=at
      const {slot,sourceMs,raw}=f
      if(slot<this.next)return 'superseded'
      // Validate the actual acquisition against the display again. A
      // slow copy can never resurrect an older slot or refresh its PTS.
      if(current(at,this.#w)!==slot)return 'expired'
      const count=Atomics.load(control,PUBLISHED)
      if(count<0||count>=limit)throw Error('Invalid serial')
      const j=((count-1)%depth)*FIELDS
      const before=count?{slot:meta[j],capturedMs:meta[j+2],sample:meta[j+3],breaks:meta[j+4],
        coalesced:meta[j+5]}:undefined
      check({...f,capturedMs:at},domain,before)
      const index=count%depth,i=index*FIELDS,serial=count+1
      const recycled=physical(this.#s,index)
      if(recycled===this.#free)throw Error('Aliased capture page')
      Atomics.store(control,CELL+index,-serial)
      meta[i]=slot;meta[i+1]=sourceMs;meta[i+2]=at;meta[i+3]=raw.sample
      meta[i+4]=raw.breaks;meta[i+5]=raw.coalesced;meta[i+6]=raw.displayUs??-1
      Atomics.store(state,MAP+index,this.#free)
      this.#free=recycled
      Atomics.store(control,CELL+index,serial)
      Atomics.store(control,PUBLISHED,serial)
      Atomics.store(state,HEAD,slot+1)
      const end=clock()
      if(!Number.isFinite(end)||end<at)throw Error('Backward publication clock')
      this.#last=end
      return {serial,slot,at,end}
    }catch(e){this.abort();throw e}
    finally{
      Atomics.store(state,ticket,0)
      Atomics.store(control,WRITING,2)
    }
  }

  finish(){
    this.#live()
    if(this.#pending)throw Error('Unresolved capture')
    const {control,exchange:{state}}=this.#s
    this.#active=false
    Atomics.store(state,this.#id,2)
    if(Atomics.load(state,PRIMARY)===2&&Atomics.load(state,SECONDARY)===2)
      Atomics.compareExchange(control,CLOSED,0,1)
  }
  abort(){
    this.#active=false
    this.#pending=undefined
    Atomics.store(this.#s.control,CLOSED,-1)
  }
}
