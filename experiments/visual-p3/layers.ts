import { changed, rect, intersect, move, type Canvas, type Rect } from '../visual-p2/canvas.ts'
import { estimate } from '../visual-p2/match.ts'
import type { ScrollReport } from '../visual-p2/scroll.ts'
import { contains, flows, type Cloud, type Scroll } from './flow.ts'
import { groupFlows, type Component, type Reference } from './regions.ts'
import { refine, surround, type Refinement } from './refine.ts'
import { panes } from './panes.ts'

export interface Verification {
  readonly compared:number
  readonly unexplained:number
  readonly outside:number
  readonly covered:number
}

export type Viewport = 'candidate' | 'fixed' | 'moving' | 'unresolved'

function same(a:Rect,b:Rect) {
  return a.x===b.x && a.y===b.y && a.w===b.w && a.h===b.h
}

// A single axial shift may describe a moving surface OR scrolling inside
// fixed edges. The inferred support at the common sample must coincide.
function boundary(previous:Scroll,now:NonNullable<Scroll>,cloud:Cloud):Viewport {
  if (!previous) return 'candidate'
  const before=move(now.overlap,-now.dx,-now.dy)
  const translates=same(previous.overlap,before)
  const stable=same(previous.body,now.body)
  if (translates===stable) return 'unresolved'
  if (stable) return 'fixed'
  const anchors=cloud.points.filter(p=>!contains(now.body,p.x,p.y) && Math.hypot(p.dx,p.dy)<0.025)
  return anchors.length>=5 && distributed(cloud,now)?'moving':'unresolved'
}

// A P2 residual veto is final for P2. For P3 it only permits testing the
// original displacement as a hypothesis, never accepting it on its own.
function proposal(a:Canvas,b:Canvas,p2:ScrollReport):Scroll {
  if (p2.motion) return p2.motion
  if (p2.reason!=='residual') return
  const m=estimate(a,b)
  if (typeof m==='string') return
  const overlap=intersect(m.body,move(m.body,m.dx,m.dy))
  if (overlap) return {...m,overlap}
}

function distributed(cloud:Cloud,scroll:NonNullable<Scroll>) {
  const {dx,dy,overlap:r}=scroll
  let left=0, right=0, top=0, bottom=0
  for (const p of cloud.points) {
    if (!p.inBody || Math.hypot(p.dx-dx,p.dy-dy)>0.15) continue
    const x=p.x+dx, y=p.y+dy
    if (!contains(r,x,y)) continue
    if (x<r.x+0.30*r.w) left++
    if (x>r.x+0.70*r.w) right++
    if (y<r.y+0.30*r.h) top++
    if (y>r.y+0.70*r.h) bottom++
  }
  return Math.min(left,right,top,bottom)>=2
}

// A coherent opposite motion spanning both sides of a tentative boundary
// means the single-viewport hypothesis cuts another surface in half.
function divided(cloud:Cloud,s:NonNullable<Scroll>) {
  const opposite=cloud.points.filter(p=>p.dx*s.dx+p.dy*s.dy<0 &&
    (s.dx?Math.abs(p.dx)>1:Math.abs(p.dy)>1))
  for (const seed of opposite) {
    let inside=0,outside=0
    for (const p of opposite) {
      if (Math.abs(p.dx-seed.dx)>0.12 || Math.abs(p.dy-seed.dy)>0.12) continue
      if (contains(s.body,p.x,p.y)) inside++
      else outside++
    }
    if (inside>=3 && outside>=3) return true
  }
  return false
}

function obscured(cloud:Cloud,r:Component) {
  const {bounds:b,dx,dy}=r.fit
  const center=rect(b.x-dx+b.w/4,b.y-dy+b.h/4,b.w/2,b.h/2)
  const missing=cloud.missing.filter(p=>contains(center,p.x,p.y)).length
  const real=cloud.points.filter(p=>contains(center,p.x,p.y)).length
  return missing>=6 && missing>real*2
}

// Cover both where a verified foreground is and where the background
// translation would have put it. Limit the excluded area and check every
// remaining overlap pixel and every fixed pixel against the original BGRA.
function verify(a:Canvas,b:Canvas,cloud:Cloud,s:NonNullable<Scroll>,parts:Component[]) {
  const {body,dx,dy,overlap}=s, masks:Rect[]=[]
  for (const {fit} of parts) {
    if (fit.space!=='scroll'||fit.role!=='moving'||fit.verified<3||fit.fitted<4) continue
    const {bounds:r,relative:v}=fit, pad=cloud.pitch/2
    const margin=rect(r.x-pad,r.y-pad,r.w+pad*2,r.h+pad*2)
    masks.push(margin,move(margin,-v.dx,-v.dy))
  }
  if (!masks.length || masks.length>6) return
  let compared=0,unexplained=0,outside=0,covered=0
  const offset=dy*a.width+dx
  for (let y=0,p=0;y<a.height;y++) {
    for (let x=0;x<a.width;x++,p++) {
      if (!contains(body,x,y)) {
        if (changed(a.pixels[p],b.pixels[p])) outside++
      } else if (contains(overlap,x,y)) {
        let excluded=false
        for (const box of masks) if (contains(box,x,y)) { excluded=true; break }
        if (excluded) { covered++; continue }
        compared++
        if (changed(a.pixels[p-offset],b.pixels[p])) unexplained++
      }
    }
  }
  if (covered>overlap.w*overlap.h*0.45 || unexplained>compared*0.04 ||
      outside>Math.max(256,body.w*body.h*0.04)) return
  return Object.freeze({compared,unexplained,outside,covered})
}

// Sparse text can break an otherwise continuous component. Join only when
// the pixels BETWEEN the two envelopes independently demonstrate the same
// translation. A blank gutter or a static divider supplies no such evidence.
function bridge(a:Canvas,b:Canvas,pitch:number,first:Component,second:Component) {
  const p=first.fit, q=second.fit
  if (p.space!==q.space || p.role!==q.role || p.subtle || q.subtle) return
  const dx=Math.round(p.dx),dy=Math.round(p.dy)
  if ((!dx && !dy) || Math.hypot(p.dx-dx,p.dy-dy)>0.04 ||
      Math.hypot(q.dx-dx,q.dy-dy)>0.04) return
  const l=p.bounds, r=q.bounds
  const x0=Math.max(l.x,r.x), x1=Math.min(l.x+l.w,r.x+r.w)
  const y0=Math.max(l.y,r.y), y1=Math.min(l.y+l.h,r.y+r.h)
  if (x0<x1 ? (y1>=y0 || y0-y1>2*pitch || x1-x0<Math.min(l.w,r.w)*0.6)
            : (y1<=y0 || x0-x1>2*pitch || y1-y0<Math.min(l.h,r.h)*0.6)) return
  const gap=rect(Math.min(x0,x1),Math.min(y0,y1),Math.abs(x1-x0),Math.abs(y1-y0))
  let moved=0, wrong=0
  const bins=new Uint32Array(9)
  for (let y=gap.y;y<gap.y+gap.h;y++) for (let x=gap.x;x<gap.x+gap.w;x++) {
    if (x-dx<0 || y-dy<0 || x-dx>=a.width || y-dy>=a.height) return
    const pos=y*a.width+x
    if (Math.abs(b.gray[pos]-a.gray[pos-dy*a.width-dx])>7) wrong++
    else if (Math.abs(b.gray[pos]-a.gray[pos])>=12) {
      moved++
      bins[Math.floor((y-gap.y)*3/gap.h)*3+Math.floor((x-gap.x)*3/gap.w)]++
    }
  }
  // Sparse glyphs need support in a majority of the spatial bins and
  // agreement at EVERY pixel. A single thin rule cannot bridge two panes.
  const sparse=wrong===0 && bins.filter(n=>n>=3).length>=5
  if (wrong>gap.w*gap.h*0.04 || (!sparse && moved<Math.max(12,gap.w*gap.h*0.05))) return
  const x=Math.min(l.x,r.x),y=Math.min(l.y,r.y)
  const bounds=rect(x,y,Math.max(l.x+l.w,r.x+r.w)-x,Math.max(l.y+l.h,r.y+r.h)-y)
  const fit={...p,bounds,checked:p.checked+q.checked,verified:p.verified+q.verified,
    fitted:p.fitted+q.fitted,noise:Math.max(p.noise,q.noise),fb:Math.max(p.fb,q.fb)}
  return {fit,support:first.support.concat(second.support)}
}

export function layers(a:Canvas,b:Canvas,p2:ScrollReport,previous?:Scroll) {
  const scroll=proposal(a,b,p2)
  const cloud=flows(a,b,scroll)
  // A rejected single-scroll proposal is only a search hint. It must
  // not prevent independently verified panes from being considered.
  const split=!p2.motion && p2.reason!=='bounds'?panes(a,b,cloud):undefined
  if (split) return {...split,cloud,omitted:0,verification:undefined,viewport:undefined,
    refinement:undefined,reason:undefined}
  // A few edge features surviving an occlusion or a periodic area are
  // not enough to identify independent surfaces. P2 remains available.
  const attempted=cloud.corners-cloud.stationarySites
  const weak=attempted>=5 && cloud.missing.length>0.40*attempted
  let grouped=weak || p2.reason==='bounds'?undefined:groupFlows(cloud,a.width,a.height,scroll)
  if (!scroll && p2.reason!=='bounds' && !cloud.rejected.ambiguous &&
      (!grouped || grouped.base.kind==='unresolved')) {
    const rim=surround(a,b)
    if (rim) grouped={base:rim,parts:grouped?.parts??[],omitted:grouped?.omitted??0}
  }
  if (!grouped) {
    const reason:'ambiguous'|'coverage'|'bounds'=weak?
      (cloud.rejected.ambiguous>=0.4*cloud.corners?'ambiguous':'coverage'):'bounds'
    const base:Reference={kind:'unresolved',bounds:rect(0,0,a.width,a.height),
      dx:0,dy:0,checked:0,verified:0,fitted:0,noise:0}
    return {cloud,base,parts:[],omitted:0,verification:undefined,viewport:undefined,
      refinement:undefined,partition:undefined,reason}
  }
  let verification:Verification|undefined
  let viewport:Viewport|undefined
  if (scroll) {
    const local=grouped.parts.some(p=>p.fit.space==='scroll')
    const spread=distributed(cloud,scroll)
    if (!p2.motion && spread)
      verification=verify(a,b,cloud,scroll,grouped.parts.filter(p=>!obscured(cloud,p)))
    // Two opposed panes with sparse text can fool a single background fit.
    // Keep the P2 evidence, but report both velocities in screen coordinates.
    if ((!p2.motion && !verification) || (local && !spread) || divided(cloud,scroll)) {
      grouped=groupFlows(cloud,a.width,a.height)
      verification=undefined
    } else if (p2.motion) {
      viewport=boundary(previous,p2.motion,cloud)
      if (viewport==='moving') grouped=groupFlows(cloud,a.width,a.height)
    }
  }
  const {parts}=grouped
  for (let i=0;i<parts.length;i++) for (let j=parts.length-1;j>i;j--) {
    const joined=bridge(a,b,cloud.pitch,parts[i],parts[j])
    if (joined) { parts[i]=joined; parts.splice(j,1) }
  }
  const visible=parts.filter(r=>!obscured(cloud,r))
  let refinement:Refinement|undefined
  // Do not reinterpret a vetoed or obscured component with a finer grid.
  if (!parts.length && !grouped.omitted && viewport!=='moving') {
    const extra=refine(a,b,p2,grouped.base,cloud)
    if (extra) {
      if (extra.part && !obscured(extra.cloud,extra.part)) visible.push(extra.part)
      refinement=Object.freeze({...extra.details,accepted:!!visible.length})
    }
  }
  return {...grouped,parts:visible,cloud,verification,viewport,refinement,partition:undefined,
    reason:(visible.length<parts.length || (weak && !visible.length))?'coverage' as const:undefined}
}
