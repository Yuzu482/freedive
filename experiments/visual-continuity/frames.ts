import {Reader,type Spool} from '../visual-ingress/spool.ts'
import {marker} from '../visual-evidence/evidence.ts'
import {tooOld} from '../visual-evidence/inbox.ts'
import {adjacent,equal,type Stamp} from '../visual-channels/observation.ts'
import type {Box} from '../visual-local/task.ts'
import {identical,stable} from './pixels.ts'

export interface RecordFrame { readonly mark:Stamp; readonly serial:number; shown?:number; previewed?:boolean }
export type Count={reads:number;clones:number}
export type Hold={
  first:RecordFrame;lastFresh:RecordFrame;tail:RecordFrame;page:Reader;next:Reader;pixels:Uint8Array
}
export function clear(h?:Hold){
  h?.page.stop()
  h?.next.stop()
}
export function take(reader:Reader,row:RecordFrame,counts:Count){
  const v=reader.take(row.serial)
  if(v)counts.reads++
  if(v&&v.serial===row.serial&&equal(marker(v.frame),row.mark))return v.frame.raw.pixels
}

// A still source can have stale PTS but actual, regularly spaced display
// callbacks. Only the final edge out of a proven hold can cross the source
// age limit. Never feed that edge back into the normal detector.
export function resumeEdge(a:RecordFrame,b:RecordFrame){
  const l=a.mark,r=b.mark
  const dt=r.capturedMs-l.capturedMs
  return a.serial+1===b.serial&&l.slot+1===r.slot&&l.sample+1===r.sample&&
    l.breaks===r.breaks&&l.coalesced===r.coalesced&&l.displayUs!==undefined&&r.displayUs!==undefined&&
    r.displayUs>l.displayUs&&dt>0&&dt<=200/3&&Math.abs((r.displayUs-l.displayUs)/1000-dt)<=100/3&&
    r.sourceMs>l.sourceMs&&r.sourceMs>=l.capturedMs&&!tooOld(r,r.capturedMs)
}

// Start only at the last displayed, fresh reference. Never rearm from
// another expired callback after a mismatched, missing or overwritten one.
export function extend(ring:Spool,h:Hold|undefined,a:RecordFrame,b:RecordFrame,counts:Count){
  if(a.serial+1!==b.serial||a.mark.sourceMs!==b.mark.sourceMs||!adjacent(a.mark,b.mark)){
    clear(h)
    return
  }
  if(!h){
    if(a.shown===undefined||tooOld(a.mark,a.mark.capturedMs))return
    const page=new Reader(ring)
    const pixels=take(page,a,counts)
    if(!pixels){page.stop();return}
    h={first:a,lastFresh:a,tail:a,page,next:new Reader(ring),pixels}
  }
  const bytes=take(h.next,b,counts)
  if(!bytes||h.tail!==a||!identical(h.pixels,bytes)){clear(h);return}
  if(!tooOld(b.mark,b.mark.capturedMs))h.lastFresh=b
  h.tail=b
  return h
}

// One private scratch per Reader. Keep only the origin fixed; verify
// every intermediate callback so A -> B -> A never proves continuity.
export function follow(path:RecordFrame[],first:Uint8Array,reader:Reader,r:Box,counts:Count){
  let prior=first,copy:Uint8Array|undefined
  let strength:'exact'|'residual'='exact'
  try{
    for(let i=1;i<path.length;i++){
      const row=path[i],prev=path[i-1]
      if(prev.serial+1!==row.serial||!adjacent(prev.mark,row.mark))return
      const now=take(reader,row,counts)
      if(!now)return
      if(prev.mark.sourceMs===row.mark.sourceMs){
        if(!identical(prior,now))return
      }else{
        const ok=stable(first,now,row.mark.width,r)
        if(!ok)return
        if(ok==='residual')strength=ok
      }
      if(path[i+1]?.mark.sourceMs===row.mark.sourceMs){
        copy??=new Uint8Array(now.length)
        copy.set(now)
        counts.clones++
        prior=copy
      }
    }
    return strength
  }finally{copy?.fill(0)}
}
