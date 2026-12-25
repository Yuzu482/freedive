/// <reference lib="es2024.sharedmemory" />
import {isMainThread,receiveMessageOnPort,type MessagePort} from 'node:worker_threads'
import {check,identity,MAX_FRAMES,type Capture,type Domain} from '../visual-evidence/inbox.ts'
import type {Lane,Request,Reply} from '../visual-channels/observation.ts'

// A single capture owner sleeps until the next absolute deadline or a
// completion. No polling interval and no timer chained to the previous
// callback. The owner must be a dedicated worker, never the UI thread.
export function doorbell(){return new Int32Array(new SharedArrayBuffer(8))}
export function notify(signal:Int32Array){
  Atomics.add(signal,0,1)
  Atomics.notify(signal,0)
}
export function cancel(signal:Int32Array){
  Atomics.store(signal,1,1)
  notify(signal)
}
export function park(signal:Int32Array,version:number,ms:number){
  if(isMainThread)throw Error('Capture cannot wait on the main thread')
  if(!Number.isFinite(ms)||ms<0)throw Error('Invalid capture deadline')
  if(Atomics.load(signal,1))throw Error('Capture cancelled')
  // Read the version BEFORE checking the queues. A message arriving
  // between the last check and this sleep makes the wait a no-op.
  // A blocking timed futex was coalesced for >100 ms by the background
  // scheduler in the offline macOS clock probe. Yield to the event loop.
  const pending=Atomics.waitAsync(signal,0,version,Math.max(1,ms))
  return pending.value
}

export const displayMs=(slot:number)=>Math.round(slot*1e6/30)/1000
export class Grid {
  readonly #end:number
  readonly #count:number
  #next=0
  #last=-Infinity
  #lost=0
  #closed=false
  constructor(count:number,endMs:number){
    if(!Number.isSafeInteger(count)||count<=0||!Number.isFinite(endMs)||
      endMs<=displayMs(count-1)||endMs>displayMs(count))throw Error('Invalid display interval')
    this.#end=endMs
    this.#count=count
  }
  get closed(){return this.#closed}
  get lost(){return this.#lost}
  get deadline(){return this.#closed?Infinity:Math.min(this.#end,displayMs(this.#next))}
  due(now:number){
    if(!Number.isFinite(now)||now<this.#last)throw Error('Invalid capture time')
    this.#last=now
    if(this.#closed||now<this.deadline)return
    if(now>=this.#end){
      this.#lost+=this.#count-this.#next
      this.#closed=true
      return
    }
    // No loop over the missing images. Only the newest slot can be read.
    let slot=Math.max(this.#next,Math.min(this.#count-1,Math.floor(now*.03)))
    if(slot>this.#next&&displayMs(slot)>now)slot--
    else if(slot+1<this.#count&&displayMs(slot+1)<=now)slot++
    this.#lost+=slot-this.#next
    this.#next=slot+1
    return slot
  }
}

export type InspectorPacket={reply:Reply;cpu:number;entered:number}
type Channels=Record<Lane,MessagePort>
export class Links {
  readonly #ports:Channels
  readonly #origin:number
  readonly #busy:Partial<Record<Lane,Request>>={}
  #closed=false
  constructor(ports:Channels,origin:number){
    if(ports.history===ports.urgent||!Number.isFinite(origin))throw Error('Invalid inspector links')
    this.#ports=ports
    this.#origin=origin
  }
  submit(job:Request){
    const lane=job.lane
    if(this.#closed||this.#busy[lane])throw Error('Invalid inspector credit')
    const transfer=[job.frame.raw.pixels.buffer as ArrayBuffer]
    if(job.seed)transfer.push(job.seed.raw.pixels.buffer as ArrayBuffer)
    this.#busy[lane]=job
    this.#ports[lane].postMessage({job,origin:this.#origin},transfer)
  }
  take(lane:Lane){
    if(this.#closed)throw Error('Closed inspector links')
    const msg=receiveMessageOnPort(this.#ports[lane])
    if(!msg)return
    const job=this.#busy[lane]
    const {reply,cpu,entered}=msg.message as InspectorPacket
    if(!job||!reply||reply.lane!==lane||reply.token!==job.token||!Number.isFinite(cpu)||cpu<0||
      !Number.isFinite(entered)||entered>reply.start)throw Error('Invalid inspector message')
    delete this.#busy[lane]
    return {job,reply,cpu,entered}
  }
  stop(){
    this.#closed=true
    for(const lane of ['history','urgent'] as const){
      this.#ports[lane].close()
      delete this.#busy[lane]
    }
  }
}

// Bounded single-owner transfer pool. P3 can neither retain a local
// inspector loan nor hold up the capture callback waiting for a buffer.
// A rejection is explicit. Downstream still sees the original slot gap.
export class MotionFeed {
  readonly #domain:Domain
  readonly #port:MessagePort
  readonly #free:Uint8Array[]=[]
  readonly #bytes:number
  readonly #pending:number[]=[]
  #prior?:ReturnType<typeof check>
  #sent=0
  #returned=0
  #dropped=0
  #peak=0
  #closed=false
  constructor(domain:Domain,port:MessagePort,capacity=MAX_FRAMES){
    this.#domain=identity(domain,domain.epoch)
    if(!Number.isSafeInteger(capacity)||capacity<=0||capacity>MAX_FRAMES)throw Error('Invalid motion capacity')
    this.#port=port
    this.#bytes=domain.width*domain.height*4
    for(let n=0;n<capacity;n++)this.#free.push(new Uint8Array(this.#bytes))
  }
  get state(){
    return {sent:this.#sent,returned:this.#returned,dropped:this.#dropped,peak:this.#peak,
      sentBytes:this.#sent*this.#bytes,allocated:(this.#pending.length+this.#free.length)*this.#bytes}
  }
  reclaim(){
    if(this.#closed)throw Error('Closed motion link')
    for(;;){
      const msg=receiveMessageOnPort(this.#port)
      if(!msg)return
      const {slot,buffer}=msg.message
      if(!this.#pending.length||slot!==this.#pending[0]||!(buffer instanceof ArrayBuffer)||buffer.byteLength!==this.#bytes)
        throw Error('Invalid motion receipt')
      this.#pending.shift()
      this.#free.push(new Uint8Array(buffer))
      this.#returned++
    }
  }
  offer(f:Capture,origin:number){
    this.reclaim()
    if(!Number.isFinite(origin))throw Error('Invalid capture origin')
    this.#prior=check(f,this.#domain,this.#prior)
    const bytes=this.#free.pop()
    if(!bytes){this.#dropped++;return false}
    bytes.set(f.raw.pixels)
    const {slot,sourceMs,capturedMs,raw}=f
    const {width,height,epoch,displayUs,sample,coalesced,breaks}=raw
    this.#port.postMessage({slot,origin,sourceMs,capturedMs,
      raw:{width,height,epoch,displayUs,sample,coalesced,breaks,pixels:bytes}},[bytes.buffer as ArrayBuffer])
    this.#sent++
    this.#pending.push(slot)
    this.#peak=Math.max(this.#peak,this.#pending.length)
    return true
  }
  stop(){
    if(this.#closed)return
    this.#closed=true
    for(const b of this.#free)b.fill(0)
    this.#free.length=this.#pending.length=0
    this.#port.close()
  }
}
