import { move, intersect, type Canvas, type Rect } from '../visual-p2/canvas.ts'
import type { FrameSource } from '../visual-p1/protocol.ts'
import { type Flow, contains } from './flow.ts'
import { Patch, type Vec } from './patch.ts'
import { type Component, type RegionFit, type Reference, median, norm } from './regions.ts'

interface Seed { x:number; y:number; patch:Patch }
interface Measure extends Vec { count:number; scatter:number; visible?:number }
interface Totals { px:number; nx:number; py:number; ny:number }

export interface Region extends RegionFit {
  readonly id:number
  readonly steps:number
  readonly fromSample:number
  readonly fromUs:number
  readonly velocity:Vec
  readonly anchored?:Measure
  readonly background?:Measure
  readonly displacement?:Vec
  readonly sums:Totals
  readonly persistent:boolean
}

interface History {
  current:Region
  base:Reference
  seeds:Seed[]
  scene:Seed[]
}

const zero:Vec={dx:0,dy:0}
const diff=(a:Vec,b:Vec)=>({dx:a.dx-b.dx,dy:a.dy-b.dy})
const add=(a:Vec,b:Vec)=>({dx:a.dx+b.dx,dy:a.dy+b.dy})
const dot=(a:Vec,b:Vec)=>a.dx*b.dx+a.dy*b.dy
const same=(a:Rect,b:Rect)=>a.x===b.x && a.y===b.y && a.w===b.w && a.h===b.h

// Spread the templates over the component. Retain small private patches
// only for the lifetime of one unbroken, unambiguous track.
function seeds(a:Canvas,points:Flow[]) {
  const order=points.slice().sort((p,q)=>p.row-q.row || p.col-q.col)
  const selected:Seed[]=[]
  const count=Math.min(12,order.length)
  for (let i=0;i<count;i++) {
    const {x,y}=order[Math.floor((i+0.5)*order.length/count)]
    const patch=new Patch()
    if (patch.capture(a,x,y)) selected.push({x,y,patch})
  }
  return selected
}

function check(templates:Seed[],current:Canvas,guess:Vec,area?:Rect,stablePane=false):Measure|undefined {
  const valid:Vec[]=[]
  let visible=0
  for (const {x,y,patch} of templates) {
    const px=x+guess.dx, py=y+guess.dy
    if (area && !contains(area,px,py,stablePane?0:-3)) continue
    visible++
    const p=patch.locate(current,px,py)
    if (p && Math.hypot(p.x-px,p.y-py)<=0.55) valid.push({dx:p.x-x,dy:p.y-y})
  }
  // A stationary pane may carry templates out of view. Count every
  // predicted interior template, including failed matches, so a cover
  // or replacement cannot shrink the denominator to its survivors.
  const sufficient=valid.length>=Math.max(3,templates.length*0.42)
  const retained=stablePane && valid.length>=Math.max(5,visible*0.80)
  if (!sufficient && !retained) return
  const dx=median(valid.map(p=>p.dx)), dy=median(valid.map(p=>p.dy))
  const scatter=median(valid.map(v=>Math.hypot(v.dx-dx,v.dy-dy)))
  if (scatter>0.16) return
  return Object.freeze({dx,dy,count:valid.length,scatter,visible})
}

// Allowance in pixels scales with elapsed source time. Integrate only
// consecutive relative increments. Rechecking the anchor is a separate gate.
export function accumulate(last:Totals|undefined,step:Vec,us:number,noise:number,subtle=false):Totals {
  const k=(subtle?0.015:0.03)*us/33_333+noise
  return Object.freeze({
    px:Math.max(0,(last?.px??0)+step.dx-k),nx:Math.max(0,(last?.nx??0)-step.dx-k),
    py:Math.max(0,(last?.py??0)+step.dy-k),ny:Math.max(0,(last?.ny??0)-step.dy-k),
  })
}

function compatible(old:History,now:RegionFit,base:Reference) {
  const r=old.current
  if (r.space!==now.space || r.role!==now.role || old.base.kind!==base.kind ||
      (base.kind==='scroll' && !same(old.base.bounds,base.bounds))) return 0
  // Do not attach an episode across a reversal or a sharp turn.
  if (dot(r.relative,now.relative)<norm(r.relative)*norm(now.relative)*0.65) return 0
  const before=move(now.bounds,-now.dx,-now.dy)
  const both=intersect(r.bounds,before)
  if (!both) return 0
  const area=both.w*both.h
  return area/(r.bounds.w*r.bounds.h+before.w*before.h-area)
}

function unique(row:number[]) {
  const top=Math.max(0,...row)
  if (top<0.28 || row.filter(n=>n>=top-0.13).length!==1) return -1
  return row.indexOf(top)
}

export class Tracks {
  private history:History[]=[]
  private serial=0

  clear() { this.history=[] }

  update(a:Canvas,b:Canvas,previous:FrameSource,source:FrameSource,us:number,
    base:Reference,parts:Component[],points:Flow[]) {
    const rows=parts.map(({fit})=>this.history.map(r=>compatible(r,fit,base)))
    const cols=this.history.map((_,j)=>unique(rows.map(row=>row[j])))
    const next:History[]=[]
    for (let i=0;i<parts.length;i++) {
      const j=unique(rows[i])
      const old=j>=0 && cols[j]===i?this.history[j]:undefined
      const extend=old && source.displayUs!-old.current.fromUs<=3_000_000 &&
        this.advance(a,b,previous,source,us,base,parts[i],points,old)
      // Failure to match the real anchor ends the old ID and its evidence.
      const record=extend || this.advance(a,b,previous,source,us,base,parts[i],points)
      next.push(record)
    }
    this.history=next.filter(h=>h.current.displacement!==undefined)
    return next.map(h=>h.current).filter(r=>!r.subtle || r.persistent)
  }

  private advance(a:Canvas,b:Canvas,previous:FrameSource,source:FrameSource,us:number,
    base:Reference,part:Component,points:Flow[],old?:History):History {
    const {fit,support}=part, last=old?.current
    const templates=old?.seeds??seeds(a,support)
    const scene=old?.scene??(fit.space==='scene'?
      seeds(a,points.filter(p=>norm(diff(p,base))<0.12 && !contains(fit.bounds,p.x+p.dx,p.y+p.dy))):[])
    const stablePane=fit.pane && last?.pane && same(last.bounds,fit.bounds)
    const anchored=check(templates,b,add(last?.anchored??zero,fit),fit.bounds,stablePane)
    const priorBackground=last?.background??zero
    const background=fit.space==='scene'?check(scene,b,add(priorBackground,base)):
      Object.freeze({...add(priorBackground,fit.space==='scroll'?base:zero),count:0,scatter:0})
    if (old && (!anchored || !background))
      return this.advance(a,b,previous,source,us,base,part,points)
    const displacement=anchored && background ? Object.freeze(diff(anchored,background)) : undefined
    const steps=(last?.steps??0)+1
    const sums=accumulate(last?.sums,fit.relative,us,fit.noise+base.noise,fit.subtle)
    const aligned=displacement && Math.max(
      Math.min(sums.px,displacement.dx),Math.min(sums.nx,-displacement.dx),
      Math.min(sums.py,displacement.dy),Math.min(sums.ny,-displacement.dy))
    const persistent=!!(fit.role==='moving' && base.kind!=='unresolved' && displacement &&
      dot(displacement,fit.relative)>0 && steps>=3 && (last?.persistent || (aligned??0)>=0.75))
    const current:Region=Object.freeze({
      ...fit,relative:Object.freeze(fit.relative),id:last?.id??++this.serial,steps,
      fromSample:last?.fromSample??previous.sample,fromUs:last?.fromUs??previous.displayUs!,
      velocity:Object.freeze({dx:fit.dx*1e6/us,dy:fit.dy*1e6/us}),
      anchored,background,displacement,sums,persistent,
    })
    return {current,base,seeds:templates,scene}
  }
}
