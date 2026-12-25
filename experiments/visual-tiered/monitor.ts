import type { Preview } from '../visual-adaptive/preview.ts'
import { SLOT_MS } from '../visual-adaptive/cadence.ts'
import { LocalChanges, type ChangeSet, type Repaint } from './changes.ts'

// Metadata before rate selection. Counters on the P3 encoder are independent.
// Epochs are local random stream identifiers, never a window or user name.
export interface RawSample extends Preview {
  readonly epoch: string
  readonly sample: number
  readonly displayUs?: number
  readonly coalesced: number
  readonly breaks: number
}
interface Stamp extends Omit<RawSample,keyof Preview> {
  readonly slot: number
  readonly capturedMs: number
}
type Loss='interrupt'|'missing'|'clock'|'coalesced'
export interface FastReport extends Omit<ChangeSet,'kind'> {
  readonly kind: ChangeSet['kind'] | 'gap'
  readonly reason?: Loss
  readonly stamp: Stamp
  readonly from?: Stamp
}
export type Evidence =
  | { readonly id:number, readonly kind:'repaint', readonly from:Stamp, readonly stamp:Stamp, readonly region:Repaint }
  | { readonly id:number, readonly kind:'gap', readonly reason:Loss, readonly stamp:Stamp }
  | { readonly id:number, readonly kind:'limit', readonly stamp:Stamp }

function loss(a:Stamp | undefined,b:Stamp): Loss | undefined {
  if(b.displayUs===undefined) return 'clock'
  if(!a) return
  if(a.breaks!==b.breaks) return 'interrupt'
  if(a.coalesced!==b.coalesced) return 'coalesced'
  if(a.slot+1!==b.slot || a.sample+1!==b.sample) return 'missing'
  const dt=b.capturedMs-a.capturedMs
  if(a.displayUs===undefined || b.displayUs<=a.displayUs || dt<=0 || dt>2*SLOT_MS ||
     Math.abs((b.displayUs-a.displayUs)/1000-dt)>SLOT_MS) return 'clock'
}

export class Monitor {
  private readonly detector=new LocalChanges()
  private previous?:Stamp
  private size?:[number,number]
  private events:Evidence[]=[]
  private serial=0
  private unavailable=false

  private record(event:Evidence) {
    this.events.push(Object.freeze(event))
    if(this.events.length>64) this.events.shift()
  }

  observe(slot:number,capturedMs:number,raw:RawSample):FastReport {
    const {epoch,sample,displayUs,coalesced,breaks}=raw
    const from=this.previous
    if(typeof epoch!=='string' || !/^[a-zA-Z0-9_-]{1,64}$/.test(epoch) ||
       (from && from.epoch!==epoch) || (this.size && (this.size[0]!==raw.width || this.size[1]!==raw.height)))
      throw Error('Invalid raw stream identity')
    if(!Number.isFinite(capturedMs) || capturedMs<0 ||
       ![sample,coalesced,breaks,slot].every(n=>Number.isSafeInteger(n)&&n>=0) ||
       sample<=coalesced || (displayUs!==undefined && (!Number.isSafeInteger(displayUs) || displayUs<0)) ||
       (from && (from.sample>=sample || from.coalesced>coalesced || from.breaks>breaks ||
          from.slot>=slot || from.capturedMs>capturedMs)))
      throw Error('Invalid raw sample counters')
    const stamp=Object.freeze({epoch,sample,displayUs,coalesced,breaks,slot,capturedMs})
    const reason=this.unavailable?'missing':loss(from,stamp)
    if(reason) this.detector.clear()
    const changes=this.detector.inspect(raw)
    this.size??=[raw.width,raw.height]
    this.previous=stamp
    this.unavailable=false
    if(reason) {
      this.record({id:++this.serial,kind:'gap',stamp,reason})
      return Object.freeze({...changes,stamp,kind:'gap',reason})
    }
    if(changes.limited) this.record({id:++this.serial,kind:'limit',stamp})
    if(from) for(const region of changes.events)
      this.record({id:++this.serial,kind:'repaint',from,stamp,region})
    return Object.freeze({...changes,stamp,from})
  }

  suspend() {
    this.detector.clear()
    this.unavailable=true
  }

  // Past transitions are evidence only. Never promote them back to current.
  since(after=0) {
    if(!Number.isSafeInteger(after) || after<0 || after>this.serial) throw RangeError('Invalid cursor')
    return {cursor:this.serial,lost:Math.max(0,this.serial-this.events.length-after),
      events:this.events.filter(e=>e.id>after)}
  }

  clear() {
    this.suspend()
    this.previous=undefined
    this.unavailable=false
    this.size=undefined
    this.events=[]
    this.serial=0
  }
}
