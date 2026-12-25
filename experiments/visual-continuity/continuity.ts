import type {Ingress} from '../visual-ingress/window.ts'
import {Reader,type Spool} from '../visual-ingress/spool.ts'
import {lateConfirmation,tooOld} from '../visual-evidence/inbox.ts'
import {adjacent,equal,type Stamp} from '../visual-channels/observation.ts'
import type {Origin} from '../visual-evidence/review.ts'
import type {Event} from '../visual-channels/journal.ts'
import type {Box,Focus} from '../visual-local/task.ts'
import {clear,extend,follow,resumeEdge,take,type Hold,type RecordFrame} from './frames.ts'
import {resumeSite,type Site} from './pixels.ts'

type Report=ReturnType<Ingress['acknowledge']>
type View=ReturnType<Ingress['read']>
type Log=ReturnType<Ingress['since']>
type Proof=Site&{
  kind:'resume'|'revalidated';origin:Stamp;onset:number;support:number;sourceMs:number
}
type Checked=Readonly<Proof&{
  decision:number;receiptHead:number;event:number;eventSlot:number;generation:number;receiptMs:number
}>
export type Hint=Readonly<Checked&{
  from:number;head:Stamp;deliveredMs:number;match:'exact'|'residual'|'direct'
}>
const none:readonly Hint[]=Object.freeze([])
const matches=(a:Stamp,b:Origin)=>a.slot===b.slot&&a.sample===b.sample&&a.sourceMs===b.sourceMs&&
  a.capturedMs===b.capturedMs&&a.displayUs===b.displayUs&&a.breaks===b.breaks&&a.coalesced===b.coalesced
function box(b:Box,m:Stamp){
  const {x,y,w,h}=b
  return [x,y,w,h].every(Number.isSafeInteger)&&x>=0&&y>=0&&w>0&&h>0&&x+w<=m.width&&y+h<=m.height
}
const valid=(p:Proof,now:number,head:Stamp)=>!tooOld(head,now)&&!tooOld(p,now)&&
  (p.onset===head.slot||!lateConfirmation(p.sourceMs,now))

// Side-channel, strictly observational. It cannot edit the history or
// enqueue detector work. A returned hint is scoped to one presented head,
// and is revocable even before the relay admits the writer's next frame.
export class Continuity {
  readonly #ring:Spool
  readonly #lens:Focus
  readonly #clock:()=>number
  readonly #recent:RecordFrame[]=[]
  readonly #stats={reads:0,clones:0,holds:0,beats:0,breaks:0,returns:0,late:0,
    previewed:0,rejected:0,changed:0,timeout:0,superseded:0,resume:0,revalidated:0,residual:0,
    retried:0,renewed:0,firstRace:0}
  #pending:Checked[]=[]
  #hold?:Hold
  #return?:{hold:Hold;fresh:RecordFrame;cause:'missing'|'continuity'}
  #expiry?:Extract<Event,{kind:'gap'}>
  #guard?:Reader
  #shown:readonly Hint[]=none
  #last=-1
  #time=-1
  #closed=false
  constructor(options:{spool:Spool;lens:Focus;clock:()=>number}){
    const {spool,lens,clock}=options,d=spool.domain
    if(d.scope!==lens.scope||d.revision!==lens.revision||d.width!==lens.width||d.height!==lens.height)
      throw Error('Different observation domains')
    this.#ring=spool
    this.#lens=Object.freeze({...lens,subjects:Object.freeze(lens.subjects.map(s=>Object.freeze({...s})))})
    this.#clock=clock
  }
  get stats(){return {...this.#stats}}
  get pending(){return this.#pending[0]?.decision}
  #revoke(){
    this.#guard?.stop()
    this.#guard=undefined
    this.#shown=none
  }
  #forget(){
    clear(this.#return?.hold)
    this.#return=undefined
  }
  capture(mark:Stamp,serial:number){
    this.#revoke()
    const d=this.#ring.domain,a=this.#recent.at(-1)
    if(this.#closed||d.scope!==mark.scope||d.revision!==mark.revision||d.epoch!==mark.epoch||
       d.width!==mark.width||d.height!==mark.height||!Number.isSafeInteger(serial)||serial<1||
       a&&(serial<=a.serial||mark.slot<=a.mark.slot||mark.capturedMs<a.mark.capturedMs)){
      this.stop()
      throw Error('Invalid capture identity or order')
    }
    const b:RecordFrame={mark:Object.freeze({...mark}),serial}
    this.#recent.push(b)
    if(this.#recent.length>this.#ring.depth)this.#recent.shift()
    if(!a)return
    if(this.#pending.length&&(a.mark.slot!==this.#pending[0].receiptHead||
       !adjacent(a.mark,b.mark)||a.serial+1!==serial))this.#pending=[]
    if(this.#return&&(!adjacent(a.mark,mark)||a.serial+1!==serial||
        lateConfirmation(this.#return.fresh.mark.sourceMs,mark.capturedMs)))this.#forget()
    const h=this.#hold
    if(tooOld(mark,mark.capturedMs)){
      // The last fresh capture can expire before it is drawn. Require
      // the previous displayed raster and verify the undrawn one too.
      const prior=this.#recent.at(-3)
      const from=h??(prior&&a.shown===undefined&&!tooOld(a.mark,a.mark.capturedMs)?
        extend(this.#ring,undefined,prior,a,this.#stats):undefined)
      this.#hold=extend(this.#ring,from,a,b,this.#stats)
      if(this.#hold){
        if(!h)this.#stats.holds++
        this.#stats.beats++
      }else if(h)this.#stats.breaks++
    }else if(h){
      this.#hold=undefined
      if(h.tail===a&&resumeEdge(a,b)){
        this.#forget()
        this.#return={hold:h,fresh:b,cause:'missing'}
        this.#stats.returns++
      }else{clear(h);this.#stats.breaks++}
    }else if(a.shown!==undefined&&tooOld(a.mark,mark.sourceMs)&&resumeEdge(a,b)){
      // The deadline can fall between two callbacks. No stale heartbeat
      // was dropped, but the detector still cuts at the PTS jump. Verify
      // the two last displayed repeats, never a single silent endpoint.
      const prior=this.#recent.at(-3)
      const held=prior&&extend(this.#ring,undefined,prior,a,this.#stats)
      if(held){
        this.#forget()
        this.#return={hold:held,fresh:b,cause:'continuity'}
        this.#stats.holds++;this.#stats.beats++;this.#stats.returns++
      }
    }
  }
  picture(slot:number,shown:number){
    const row=this.#recent.at(-1)
    if(!row||row.mark.slot!==slot||row.shown!==undefined||row.mark.displayUs===undefined||
       !Number.isFinite(shown)||shown<row.mark.capturedMs||tooOld(row.mark,shown)){
      this.stop()
      throw Error('Unverified presentation')
    }
    row.shown=shown
  }
  #at(slot:number){return this.#recent.find(r=>r.mark.slot===slot)}
  // A definitive receipt may lag a preview already displayed by the
  // same history worker. Its cues are a subset of that preview. Never
  // announce them again just because a new frame is on screen.
  preview(slot:number,view:View){
    const row=this.#recent.at(-1)
    if(row?.mark.slot===slot&&view?.slot===slot&&view.pendingReceipt&&
       view.finding?.lane==='history'&&view.finding.cues.length)row.previewed=true
  }
  #recover(e:Event,r:Report,decision:RecordFrame,first:Reader){
    if(e.kind==='gap'){
      const p=this.#return
      if(!p||p.fresh!==decision)return
      if(e.cause==='expired'){
        // A reset reader returns a fresh baseline instead of another
        // missing-frame event. The expired ticket only identifies the
        // reset. No feature, time or box from it is eligible for reuse.
        if(r.result.kind!=='baseline'||!matches(p.hold.lastFresh.mark,e.end))return
      }else{
        if(r.disposition!=='gap'||r.result.kind!=='gap'||r.result.cause!==p.cause||
           e.cause!==p.cause||!e.before)return
        const reference=p.cause==='missing'?p.hold.first.mark:p.hold.tail.mark
        if(reference.slot!==e.previous||!matches(reference,e.before))return
      }
      const pixels=take(first,decision,this.#stats)
      if(!pixels)return
      const site=resumeSite(p.hold.pixels,pixels,this.#lens)
      if(!site)return
      const {slot,sourceMs}=decision.mark
      return {pixels,proof:{...site,kind:'resume' as const,origin:p.hold.tail.mark,onset:slot,support:slot,sourceMs}}
    }
    const c=e.cue
    if(r.disposition!=='past'||r.slot>=r.head||!r.result.cues.includes(c)||!box(c.bounds,decision.mark))return
    if(lateConfirmation(c.sourceMs,r.result.deliveredMs))return
    const origin=this.#at(c.from),onset=this.#at(c.slot),support=this.#at(c.through??c.slot)
    // Only the new head must have been presented. The history worker may
    // have inspected a captured, admitted image that lost the draw race.
    // Its exact pixels still have to be available in the original ring.
    if(!origin||!onset||!support||c.sourceMs!==onset.mark.sourceMs||c.sourceMs<=origin.mark.sourceMs||
       !adjacent(origin.mark,onset.mark)||origin.serial+1!==onset.serial||support.mark.slot>r.slot||
       support.mark.slot<c.slot)return
    let prior=onset
    for(let i=c.slot+1;i<=support.mark.slot;i++){
      const row=this.#at(i)
      if(!row||prior.serial+1!==row.serial||!adjacent(prior.mark,row.mark))return
      prior=row
    }
    const pixels=take(first,support,this.#stats)
    if(!pixels)return
    return {pixels,proof:{kind:'revalidated' as const,bounds:c.bounds,shape:c.shape,origin:origin.mark,
      onset:c.slot,support:support.mark.slot,sourceMs:c.sourceMs}}
  }
  #check(proof:Checked,first:Reader,pixels:Uint8Array,head:RecordFrame,retry:boolean){
    let scan:Reader|undefined
    try{
      const path=this.#recent.filter(row=>row.mark.slot>=proof.support)
      const current=path.length===1?first:(scan=new Reader(this.#ring))
      const match=current===first?'direct':follow(path,pixels,current,proof.bounds,this.#stats)
      if(!match){this.#stats.changed++;return}
      const deliveredMs=this.#clock()
      if(!Number.isFinite(deliveredMs)||deliveredMs<Math.max(proof.receiptMs,head.shown!,this.#time)||
         !valid(proof,deliveredMs,head.mark)){
        this.#stats.timeout++
        return
      }
      this.#time=deliveredMs
      if(!current.current(head.serial)){
        this.#stats.superseded++
        // A writer won the race. Nothing was shown. Save only small
        // metadata, and only after a successful comparison. Never retry
        // a mismatch, a timeout or a second race.
        if(!retry)this.#pending.push(proof)
        return
      }
      this.#guard?.stop()
      this.#guard=current
      return Object.freeze({...proof,from:proof.origin.slot,head:head.mark,deliveredMs,match})
    }finally{
      if(scan!==this.#guard)scan?.stop()
    }
  }
  // Called only on the next verified presentation, never from a timer.
  // Use the original decision's deadline and compare every frame again.
  retry():readonly Hint[]{
    const pending=this.#pending,head=this.#recent.at(-1)
    this.#pending=[]
    if(!pending.length||!head||head.shown===undefined||this.#closed)return none
    const out:Hint[]=[]
    for(const proof of pending){
      const source=this.#at(proof.support)
      if(!source||head.mark.slot!==proof.receiptHead+1||proof.decision!==this.#last||
          !valid(proof,head.shown,head.mark))continue
      const first=new Reader(this.#ring)
      this.#stats.retried++
      try{
        const pixels=take(first,source,this.#stats)
        if(!pixels)continue
        const hint=this.#check(proof,first,pixels,head,true)
        if(hint)out.push(hint)
      }finally{first.stop()}
    }
    this.#shown=Object.freeze(out)
    return this.#read(head.mark,'retry')
  }
  receipt(r:Report,view:View,log:Log):readonly Hint[]{
    if(this.#closed||r.lane!=='history'||r.slot<=this.#last)return none
    this.#last=r.slot
    this.#revoke()
    this.#pending=[]
    const decision=this.#at(r.slot),head=this.#recent.at(-1)
    const expired=this.#expiry,t=r.result.deliveredMs
    this.#expiry=undefined
    const event=log.events[0]
    if(decision&&r.disposition==='gap'&&r.result.kind==='gap'&&r.result.cause==='expired'&&
       !r.result.cues.length&&!log.lost&&log.events.length===1&&event.kind==='gap'&&event.cause==='expired'&&
       event.slot===r.slot&&log.cursor===event.id&&log.generation===event.generation&&event.deliveredMs===t&&
       Number.isFinite(t)&&tooOld(decision.mark,t)&&matches(decision.mark,event.end))this.#expiry=event
    const late=r.disposition==='past'&&r.result.cues.length>0
    if(late)this.#stats.late+=r.result.cues.length
    try{
      if(!late&&(!this.#return||this.#return.fresh.mark.slot!==r.slot))return none
      if(late&&decision?.previewed){
        this.#stats.previewed+=r.result.cues.length
        return none
      }
      const reset=expired&&r.result.kind==='baseline'&&r.result.from===undefined&&!r.result.cause&&
        !r.result.pending&&!r.result.cues.length&&!log.events.length&&log.cursor===expired.id&&
        log.generation===expired.generation&&t>=expired.deliveredMs&&
        (r.disposition==='current'&&r.slot===r.head||r.disposition==='past'&&r.slot<r.head)
      if(!decision||!head||head.shown===undefined||!view||r.head!==head.mark.slot||
         view.slot!==r.head||view.sourceMs!==head.mark.sourceMs||view.capturedMs!==head.mark.capturedMs||
         view.presentedMs!==head.shown||!Number.isFinite(t)||t<head.shown||tooOld(head.mark,t)||
         log.lost||log.events.length>4||!log.events.length&&!reset||r.result.withdraw||
         log.events.some(e=>e.generation!==log.generation||e.slot!==r.slot||e.deliveredMs!==t||
           !matches(decision.mark,e.end))){
        this.#stats.rejected++
        return none
      }
      const out:Hint[]=[]
      for(const e of reset?[expired]:log.events){
        const first=new Reader(this.#ring)
        try{
          const found=this.#recover(e,r,decision,first)
          if(!found){this.#stats.rejected++;continue}
          const checked:Checked={...found.proof,bounds:Object.freeze({...found.proof.bounds}),
            decision:r.slot,receiptHead:head.mark.slot,receiptMs:t,event:e.id,eventSlot:e.slot,generation:e.generation}
          const hint=this.#check(checked,first,found.pixels,head,false)
          if(hint)out.push(hint)
        }finally{if(first!==this.#guard)first.stop()}
      }
      this.#shown=Object.freeze(out)
    }finally{
      // Finish clearing the hold before the final publication check.
      if(this.#return&&r.slot>=this.#return.fresh.mark.slot)this.#forget()
    }
    return this.#read(head.mark,'receipt')
  }
  read(m:Stamp):readonly Hint[]{return this.#read(m,'consumer')}
  #read(m:Stamp,phase:'receipt'|'retry'|'consumer'):readonly Hint[]{
    const head=this.#recent.at(-1)
    if(!this.#guard||!head||!equal(m,head.mark))return none
    const now=this.#clock()
    if(!Number.isFinite(now)||now<this.#time){
      this.#revoke()
      return none
    }
    this.#time=now
    const live=this.#shown.filter(p=>valid(p,now,head.mark))
    if(phase!=='consumer')this.#stats.timeout+=this.#shown.length-live.length
    if(!this.#guard.current(head.serial)){
      // Nothing has escaped receipt() yet. Only this first handoff is
      // eligible. A later read can revoke a result, never reissue it.
      if(phase!=='consumer'){
        this.#stats.superseded+=live.length
        this.#stats.firstRace+=live.length
        // Hints contain only immutable metadata. retry() rereads pixels
        // and establishes its own match, publication clock and head.
        if(phase==='receipt')this.#pending.push(...live)
      }
      this.#revoke()
      return none
    }
    if(phase!=='consumer')for(const h of live){
      this.#stats[h.kind]++
      if(h.match==='residual')this.#stats.residual++
      if(phase==='retry')this.#stats.renewed++
    }
    return Object.freeze(live)
  }
  stop(){
    this.#closed=true
    this.#expiry=undefined
    this.#pending=[]
    this.#revoke()
    this.#forget()
    clear(this.#hold)
    this.#hold=undefined
    this.#recent.length=0
  }
}
