import {words,retain} from '../visual-dispatch/raster.ts'
import {Segments} from '../visual-local/regions.ts'
import {rank} from '../visual-local/rank.ts'
import {area,type Box,type Focus} from '../visual-local/task.ts'
import {tooOld,lateConfirmation,type Capture} from './inbox.ts'

// A missing raster cannot be reconstructed. Compare only the two known
// endpoints of a short, unbroken stream. No pending candidates, invented
// timestamps, old panel, or detector state crosses the missing interval.
export interface Origin {
  readonly slot:number
  readonly sample:number
  readonly breaks:number
  readonly coalesced:number
  readonly displayUs?:number
  readonly sourceMs:number
  readonly capturedMs:number
}
export function origin(frame:Capture):Origin {
  const {slot,capturedMs,sourceMs,raw:{sample,breaks,coalesced,displayUs}}=frame
  return Object.freeze({slot,capturedMs,sourceMs,sample,breaks,coalesced,displayUs})
}

export class GapReview {
  private raster?:Uint32Array
  private segments?:Segments
  clear(){
    this.raster=undefined
    this.segments=undefined
  }
  remember(frame:Capture) {
    const {pixels}=frame.raw
    this.raster=retain(words(pixels),this.raster)
  }
  compare(lens:Focus,a:Origin,b:Capture,now:number):Box|undefined {
    const {raw,slot,sourceMs,capturedMs}=b
    const slots=slot-a.slot,span=capturedMs-a.capturedMs
    if(!this.raster||lens.motion||lens.omitted||slots<2||slots>3||
      raw.sample-a.sample!==slots||raw.coalesced!==a.coalesced||a.breaks!==raw.breaks||
      raw.displayUs===undefined||a.displayUs===undefined||raw.displayUs<=a.displayUs||
      span<=0||lateConfirmation(a.capturedMs,capturedMs)||Math.abs((raw.displayUs-a.displayUs)/1000-span)>34||
      sourceMs<=a.sourceMs||lateConfirmation(a.sourceMs,sourceMs)||tooOld(a,now))return
    const bytes=raw.pixels.byteOffset%4?new Uint8Array(raw.pixels):raw.pixels
    const image=new Uint32Array(bytes.buffer,bytes.byteOffset,bytes.length/4)
    const s=this.segments??=new Segments(lens.width,lens.height)
    const features=s.analyse(this.raster,image,[],lens.subjects,lens,true)
    if(s.limited||s.pruned||s.changed<96)return
    // Restrict uncertain intervals to substantial, task-relevant regions.
    // Tiny pointer-sized changes have no independent temporal confirmation.
    const candidates=features.filter(f=>f.count>=96&&f.w>=16&&f.h>=6&&
      (f.w>=32||f.h>=32)&&area(f)<lens.width*lens.height*.45)
    const {winner}=rank(candidates,lens,'local',{diffuse:s.diffuse,recentPointer:true})
    if(!winner||winner.wait||winner.requireStill)return
    // A tinted strip without glyph edges is ambiguous after a gap:
    // the old panel and its pointer history are no longer admissible.
    const f=winner.feature
    if(f.shape==='text'&&!f.edge&&f.w>=4*f.h&&f.balance<.05&&f.sat>.4&&f.mean<64)return
    const {x,y,w,h}=f
    return Object.freeze({x,y,w,h})
  }
}
