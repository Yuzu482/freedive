import {receiveMessageOnPort,type MessagePort} from 'node:worker_threads'
import {EvidenceReader,marker} from '../visual-evidence/evidence.ts'
import {tooOld} from '../visual-evidence/inbox.ts'
import {adjacent,equal,received,type Reading,type Stamp} from '../visual-channels/observation.ts'
import type {Focus} from '../visual-local/task.ts'
import {Reader,type Spool} from './spool.ts'

export type Assignment={token:number;serial:number;head:Stamp;previous:Stamp;sent:number;origin:number}
type Packet={token:number;start:number;finished:number;copies:number;mark?:Stamp;result?:Reading;cpu:number}

// Optional independent subscriber for sustained starvation of BOTH normal
// paths. It executes the same reader and filters. It has one message credit,
// never writes history, and consumes no pixels at all while idle.
export class Standby {
  readonly #reader:Reader
  readonly #detector:EvidenceReader
  #token=0
  #last?:Stamp
  constructor(shared:Spool,lens:Focus){
    const {domain:d}=shared
    if(lens.width!==d.width||lens.height!==d.height||lens.scope!==d.scope||lens.revision!==d.revision)
      throw Error('Invalid reserve scope')
    this.#reader=new Reader(shared)
    this.#detector=new EvidenceReader(lens,d.epoch)
  }
  inspect(job:Assignment,clock:()=>number):Omit<Packet,'cpu'>{
    const {token,head,previous,serial,sent}=job
    const start=clock()
    if(!Number.isFinite(start)||!Number.isFinite(sent)||start<sent||token!==this.#token+1||
       !Number.isSafeInteger(serial)||serial<2||!adjacent(previous,head))
      throw Error('Invalid reserve job')
    this.#token=token
    let copies=0
    const empty=()=>({token,start,finished:clock(),copies})
    if(serial<=this.#reader.position||this.#reader.published!==serial||this.#reader.writing||
      tooOld(head,start)||tooOld(previous,start))
      return empty()
    if(this.#last&&!equal(this.#last,previous)){
      this.#detector.suspend(start)
      this.#last=undefined
    }
    if(!this.#last){
      if(this.#reader.position>=serial-1)return empty()
      const seed=this.#reader.take(serial-1)
      if(!seed)return empty()
      copies++
      const before=marker(seed.frame)
      if(seed.serial!==serial-1||!equal(before,previous))return empty()
      this.#detector.observe(seed.frame,clock)
      this.#last=before
    }
    const next=this.#reader.take()
    if(!next)return empty()
    copies++
    const m=marker(next.frame)
    if(next.serial!==serial||!equal(m,head)||!this.#reader.current(serial))return empty()
    const result=this.#detector.observe(next.frame,clock)
    this.#last=m
    return {token,start,finished:clock(),copies,mark:m,result}
  }
  stop(){this.#reader.stop();this.#detector.stop();this.#last=undefined}
}

export class Reserve {
  readonly #port:MessagePort
  readonly #origin:number
  readonly #reader:Reader
  #late=0
  #fast=0
  #active=false
  #shown?:Stamp
  #ticket?:Assignment
  #sent=0
  #returned=-1
  #blocked=0
  #closed=false
  constructor(port:MessagePort,origin:number,reader:Reader){
    this.#port=port
    this.#origin=origin
    this.#reader=reader
  }
  get state(){return {sent:this.#sent,blocked:this.#blocked,busy:!!this.#ticket}}
  observed(slot:number){this.#returned=Math.max(this.#returned,slot)}
  present(head:Stamp,serial:number,now:number){
    if(this.#closed||!Number.isFinite(now)||now<head.capturedMs||this.#shown&&head.slot<=this.#shown.slot)
      throw Error('Invalid reserve publication')
    const previous=this.#shown
    this.#shown=head
    if(!previous||!adjacent(previous,head)){
      this.#late=this.#fast=0
      this.#active=false
      return
    }
    // Enter only after two consecutive displayed slots missed their
    // local answer. Exit after two timely returns. No trial/load labels.
    const timely=this.#returned>=previous.slot
    this.#late=timely?0:this.#late+1
    this.#fast=timely?this.#fast+1:0
    if(this.#late>=2)this.#active=true
    if(this.#fast>=2)this.#active=false
    if(!this.#active||tooOld(head,now)||tooOld(previous,now)||!this.#reader.current(serial))return
    if(this.#ticket){this.#blocked++;return}
    this.#ticket={token:++this.#sent,serial,head,previous,sent:now,origin:this.#origin}
    this.#port.postMessage(this.#ticket)
  }
  take(clock:()=>number){
    if(this.#closed)throw Error('Closed reserve')
    const msg=receiveMessageOnPort(this.#port)
    if(!msg)return
    const response=msg.message as Packet,job=this.#ticket
    const {token,mark,result,cpu,start,finished,copies}=response
    const now=clock()
    if(!job||job.token!==token||![cpu,start,finished,now].every(Number.isFinite)||cpu<0||
      start<job.sent||finished<start||now<finished||!Number.isInteger(copies)||copies<0||copies>2||
      !!result!==!!mark||mark&&!equal(mark,job.head)||result&&(!Number.isFinite(result.deliveredMs)||
      result.deliveredMs<start||result.deliveredMs>finished||copies===0))throw Error('Invalid reserve receipt')
    this.#ticket=undefined
    const {head,serial,sent,previous}=job
    const record={slot:head.slot,token,serial,sent,start,finished,now,cpu,copies}
    if(!mark||!result||!this.#reader.current(serial)||!this.#shown||!equal(this.#shown,head))
      return {...record,status:'obsolete' as const}
    if(head.slot<=this.#returned)return {...record,status:'redundant' as const}
    const r=received(head,result,now,previous)
    if(r.kind==='gap'||r.kind==='baseline'||r.from===undefined)return {...record,status:'unusable' as const}
    // Only a change visible in this image can be a reserve hint. A
    // delayed confirmation remains the ordered reader's responsibility.
    const cues=r.cues.filter(c=>c.slot===head.slot)
    if(!cues.length&&r.cues.length)return {...record,status:'unusable' as const}
    return {...record,status:'provisional' as const,head,kind:r.kind,from:r.from,cues:Object.freeze(cues)}
  }
  stop(){
    this.#closed=true
    this.#ticket=this.#shown=undefined
    this.#port.close()
  }
}
