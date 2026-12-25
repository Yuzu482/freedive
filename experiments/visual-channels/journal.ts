import {HISTORY_LIMIT,HISTORY_MS} from '../visual-evidence/evidence.ts'
import {reached,tooOld} from '../visual-evidence/inbox.ts'
import {equal,type Lane,type Observation,type Stamp} from './observation.ts'
import type {Cue} from '../visual-local/observer.ts'
import type {Box} from '../visual-local/task.ts'
import type {Origin} from '../visual-evidence/review.ts'

function stamp(m:Stamp):Origin{
  const {slot,sample,breaks,coalesced,sourceMs,capturedMs,displayUs}=m
  return Object.freeze({slot,sample,breaks,coalesced,sourceMs,capturedMs,displayUs})
}
type RecordBase={readonly id:number;readonly generation:number;readonly slot:number;readonly deliveredMs:number;readonly end:Origin}
export type Event=RecordBase&(
  |{readonly kind:'change';readonly cue:Cue}
  |{readonly kind:'gap';readonly cause:Observation['cause'];readonly previous?:number;readonly before?:Origin;readonly review?:Box}
)
type Finding=Readonly<{
  slot:number;lane:Lane;provisional:boolean;kind:Observation['kind'];pending:boolean;
  deliveredMs:number;cues:readonly Cue[]
}>
export type Disposition='current'|'past'|'gap'|'provisional'|'superseded'|'unusable'

// The latest raster has its own publication point. A recognition result,
// even one from the newest slot, is never proof that pixels were delivered.
// Only the chronological reader appends. A live shortcut can be retracted
// but cannot insert, renew or remove a past observation.
export class Journal {
  private latest?:Stamp
  private shown?:number
  private finding?:Finding
  private complete=-1
  private serial=0
  private generation=1
  private previous?:Origin
  private log:Event[]=[]
  private closed=false
  private clock=-1
  private advance(now:number) {
    if(this.closed||!Number.isFinite(now)||now<0||now<this.clock)throw Error('Invalid delivery clock')
    this.clock=now
    if(this.latest&&tooOld(this.latest,now))this.finding=undefined
    while(this.log.length&&reached(this.log[0].deliveredMs,now,HISTORY_MS))this.log.shift()
  }
  offer(m:Stamp){
    this.advance(m.capturedMs)
    if(this.latest&&m.slot<=this.latest.slot)throw Error('Replayed latest stamp')
    this.latest=m
    this.finding=undefined
    this.shown=undefined
  }
  present(m:Stamp,now:number){
    this.advance(now)
    if(!this.latest||!equal(this.latest,m)||this.shown!==undefined||m.displayUs===undefined||tooOld(m,now))return false
    this.shown=now
    return true
  }
  private append(item:Event){
    if(this.log.length===HISTORY_LIMIT)this.log.shift()
    this.log.push(Object.freeze(item))
  }
  commit(lane:Lane,m:Stamp,r:Observation):Disposition{
    this.advance(r.deliveredMs)
    const live=this.latest&&equal(this.latest,m)&&this.shown!==undefined&&!tooOld(m,r.deliveredMs)
    if(lane==='urgent'){
      if(!live||this.complete>=m.slot)return 'superseded'
      if(r.kind==='gap'||r.kind==='baseline'||r.from===undefined)return 'unusable'
    }else{
      if(m.slot<=this.complete)throw Error('Out-of-order history')
      this.complete=m.slot
      const {slot}=m,{deliveredMs}=r
      // Both real endpoints remain attributable even when they belong
      // to successive gaps. This metadata is never detector continuity.
      const before=this.previous,end=stamp(m)
      this.previous=end
      if(r.kind==='gap'){
        this.generation++
        this.append({id:++this.serial,kind:'gap',generation:this.generation,slot,deliveredMs,
          cause:r.cause,before,previous:before?.slot,end,review:r.review})
        if(live)this.finding=undefined
        return 'gap'
      }
      for(const cue of r.cues)this.append({
        id:++this.serial,kind:'change',generation:this.generation,slot,deliveredMs,cue,end
      })
      if(!live)return 'past'
    }
    // Only a change visible in the current inspection can be provisional.
    // A lagging confirmation belongs exclusively to the ordered reader.
    const cues=lane==='urgent'?Object.freeze(r.cues.filter(c=>c.slot===m.slot)):r.cues
    if(lane==='urgent'&&r.cues.length&&!cues.length)return 'unusable'
    this.finding=Object.freeze({slot:m.slot,lane,provisional:lane==='urgent',kind:r.kind,
      deliveredMs:r.deliveredMs,pending:r.pending,cues})
    return lane==='urgent'?'provisional':'current'
  }
  read(m:Stamp,now:number){
    this.advance(now)
    if(!this.latest||!equal(m,this.latest)||this.shown===undefined||tooOld(m,now))return
    const f=this.finding
    const finding=f&&!f.cues.some(c=>tooOld(c,now))?f:undefined
    return Object.freeze({slot:m.slot,sourceMs:m.sourceMs,capturedMs:m.capturedMs,presentedMs:this.shown,finding})
  }
  since(after:number,now:number){
    this.advance(now)
    if(!Number.isSafeInteger(after)||after<0||after>this.serial)throw RangeError('Invalid history cursor')
    const first=this.log[0]?.id??this.serial+1
    return Object.freeze({cursor:this.serial,generation:this.generation,lost:Math.max(0,first-1-after),
      events:Object.freeze(this.log.filter(e=>e.id>after))})
  }
  stop(){
    this.closed=true
    this.finding=undefined
    this.latest=undefined
    this.previous=undefined
    this.log.length=0
  }
}
