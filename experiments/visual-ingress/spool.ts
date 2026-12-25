import {check,type Capture} from '../visual-evidence/inbox.ts'
import {validate,type Spool} from './storage.ts'
import {pages,physical,preparing,type Pool} from '../visual-cadence/exchange.ts'
import {surface} from '../visual-cadence/leases.ts'
export {spool,type Spool} from './storage.ts'

const FIELDS=7
const PUBLISHED=0,CLOSED=1,WRITING=2,FIRST_CELL=3
const LIMIT=0x7fffffff

export class Writer {
  readonly #ring:Spool
  #serial=0
  #last?:ReturnType<typeof check>
  constructor(s:Spool){
    this.#ring=validate(s)
    if(s.control.some(x=>x!==0)||Atomics.compareExchange(s.control,WRITING,0,2)!==0)
      throw Error('A new capture session needs a fresh store')
  }
  push(frame:Capture){return this.acquire(()=>frame)}
  // Reserve before reading the source clock. Readers cannot classify an
  // older sample as latest while a callback is being acquired.
  acquire(read:()=>Capture|undefined){
    const {control,meta,pixels,depth,domain}=this.#ring
    const current=this.#serial
    if(current>=LIMIT||Atomics.load(control,CLOSED)||Atomics.load(control,PUBLISHED)!==current||
       Atomics.compareExchange(control,WRITING,2,1)!==2)
      throw Error('Capture session no longer writable')
    try{
      const frame=read()
      if(!frame)return
      this.#last=check(frame,domain,this.#last)
      const serial=current+1,index=current%depth,i=index*FIELDS
      const {slot,sourceMs,capturedMs,raw}=frame
      Atomics.store(control,FIRST_CELL+index,-serial)
      meta[i]=slot;meta[i+1]=sourceMs;meta[i+2]=capturedMs;meta[i+3]=raw.sample
      meta[i+4]=raw.breaks;meta[i+5]=raw.coalesced;meta[i+6]=raw.displayUs??-1
      pixels.set(raw.pixels,index*raw.pixels.byteLength)
      Atomics.store(control,FIRST_CELL+index,serial)
      this.#serial=serial
      Atomics.store(control,PUBLISHED,serial)
      return serial
    }catch(e){this.abort();throw e}
    finally{Atomics.store(control,WRITING,2)}
  }
  finish(){
    if(Atomics.compareExchange(this.#ring.control,CLOSED,0,1)!==0)
      throw Error('Capture session already closed')
  }
  abort(){Atomics.store(this.#ring.control,CLOSED,-1)}
}

export class Reader {
  readonly #pool?:Pool
  readonly #ring:Spool
  readonly #cells:Uint8Array[]
  #buffer:Uint8Array
  #loan?:Capture
  #cursor=0
  #prior?:ReturnType<typeof check>
  #lost=0
  #skipped=0
  #closed=false
  constructor(s:Spool){
    this.#ring=validate(s)
    const bytes=s.domain.width*s.domain.height*4
    this.#buffer=new Uint8Array(bytes)
    // Both variants keep the same sequence and freshness checks below.
    if('exchange' in s)this.#pool=s as Pool
    this.#cells=this.#pool ? pages(this.#pool) :
      Array.from({length:s.depth},(_,k)=>s.pixels.subarray(k*bytes,(k+1)*bytes))
  }
  get position(){return this.#cursor}
  get overwritten(){return this.#lost}
  get published(){return Atomics.load(this.#ring.control,PUBLISHED)}
  get skipped(){return this.#skipped}
  get writing(){
    return Atomics.load(this.#ring.control,WRITING)===1||!!(this.#pool&&preparing(this.#pool))
  }
  get finished(){return Atomics.load(this.#ring.control,CLOSED)===1&&this.position===this.published}
  current(serial:number){
    const c=this.#ring.control
    return !this.#closed&&serial>0&&serial===this.position&&!this.writing&&
      serial===this.published&&Atomics.load(c,CLOSED)>=0
  }
  // The returned image is private scratch valid until the next take().
  // A failed double read is never published, even as a partial thumbnail.
  take(atLeast=this.#cursor+1){
    const {control,depth,meta,domain}=this.#ring
    if(this.#closed||Atomics.load(control,CLOSED)<0)throw Error('Capture session unavailable')
    this.#loan=undefined
    const last=this.published
    if(last<this.#cursor)throw Error('Capture watermark moved backwards')
    if(!Number.isSafeInteger(atLeast)||atLeast<=this.#cursor)throw Error('Invalid reader seek')
    if(last<atLeast)return
    const oldest=Math.max(this.#cursor+1,last-depth+1)
    const serial=Math.max(oldest,atLeast)
    const index=(serial-1)%depth,i=index*FIELDS,cell=FIRST_CELL+index
    if(Atomics.load(control,cell)!==serial)return
    const {width,height,scope,epoch,revision}=domain
    const frame:Capture={scope,revision,slot:meta[i],sourceMs:meta[i+1],capturedMs:meta[i+2],
      raw:{width,height,epoch,pixels:this.#buffer,sample:meta[i+3],breaks:meta[i+4],coalesced:meta[i+5],
        displayUs:meta[i+6]<0?undefined:meta[i+6]}}
    const page=this.#pool?physical(this.#pool,index):index
    this.#buffer.set(this.#pool?.borrowed?surface(this.#ring,this.#cells,page):this.#cells[page])
    if(Atomics.load(control,cell)!==serial)return
    if(Atomics.load(control,CLOSED)<0)throw Error('Capture cancelled during copy')
    this.#prior=check(frame,domain,this.#prior)
    this.#lost+=oldest-this.#cursor-1
    this.#skipped+=serial-oldest
    this.#cursor=serial
    this.#loan=frame
    return {serial,frame}
  }
  // Internal to the relay. Swap the just-admitted private scratch with a
  // retired surface. Neither submitted jobs nor the shared ring can alias it.
  exchange(frame:Capture,next:Uint8Array){
    if(this.#closed||frame!==this.#loan||frame.raw.pixels!==this.#buffer||
       !(next instanceof Uint8Array)||!(next.buffer instanceof ArrayBuffer)||
       next.buffer===this.#buffer.buffer||next.byteLength!==this.#buffer.byteLength||
       next.byteLength!==next.buffer.byteLength||'resizable' in next.buffer&&next.buffer.resizable)
      throw Error('Invalid scratch exchange')
    this.#loan=undefined
    this.#buffer=next
    return frame
  }
  stop(){this.#closed=true;this.#loan=undefined;this.#buffer.fill(0)}
}

// The owner calls this only after the writer and all readers have exited.
export function erase(s:Spool){
  Atomics.store(s.control,CLOSED,-1)
  s.pixels.fill(0)
  s.meta.fill(0)
}
