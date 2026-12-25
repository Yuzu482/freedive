import { rect, type Rect } from '../visual-p2/canvas.ts'
import { contains, type Cloud, type Flow, type Scroll } from './flow.ts'
import type { Vec } from './patch.ts'

export interface Reference extends Vec {
  kind:'scroll'|'scene'|'stationary'|'unresolved'
  surround?:true
  bounds:Rect
  fitted:number
  checked:number
  verified:number
  noise:number
}

export interface RegionFit extends Vec {
  role:'moving'|'fixed'
  space:'scroll'|'scene'|'screen'
  pane?:true
  relative:Vec
  bounds:Rect
  fitted:number
  checked:number
  verified:number
  noise:number
  fb:number
  subtle:boolean
}

export interface Component {
  fit:RegionFit
  support:Flow[]
}

const still:Vec={dx:0,dy:0}
const held=(p:Flow)=>!!((p.row+p.col)%2)
const close=(p:Vec,v:Vec,tol:number)=>Math.abs(p.dx-v.dx)<=tol && Math.abs(p.dy-v.dy)<=tol
export const norm=(v:Vec)=>Math.hypot(v.dx,v.dy)
export function median(a:number[]) {
  if (!a.length) return 0
  a.sort((a,b)=>a-b)
  return (a[(a.length-1)>>1]+a[a.length>>1])/2
}
function centre(points:Flow[]) {
  return {dx:median(points.map(p=>p.dx)),dy:median(points.map(p=>p.dy))}
}
function noise(points:Flow[],v:Vec) {
  const e=points.map(p=>Math.hypot(p.dx-v.dx,p.dy-v.dy))
  const m=median(e)
  return m+1.4826*median(e.map(d=>Math.abs(d-m)))
}

// Translation needs one correspondence per RANSAC hypothesis. Enumerate
// that small, bounded set deterministically, with no random seed or sampling
// of the independent checkerboard. Refit on inliers with a component median.
function consensus(pool:Flow[],radius=0.115) {
  let best=0, winner:Vec|undefined
  for (const seed of pool) {
    let votes=0
    for (const p of pool) if (close(p,seed,radius)) votes++
    if (votes>best) { best=votes; winner=seed }
  }
  if (!winner || best<3) return
  let mode=centre(pool.filter(p=>close(p,winner!,radius)))
  const members=pool.filter(p=>close(p,mode,radius))
  if (members.length<3) return
  mode=centre(members)
  return {mode,members}
}

function extent(points:Flow[]) {
  let left=Infinity, right=-Infinity, top=Infinity, bottom=-Infinity
  for (const p of points) {
    left=Math.min(left,p.col); right=Math.max(right,p.col)
    top=Math.min(top,p.row); bottom=Math.max(bottom,p.row)
  }
  return {left,right,top,bottom,area:(right-left+1)*(bottom-top+1)}
}

export function reference(cloud:Cloud,width:number,height:number,scroll:Scroll):Reference {
  const {points,pitch}=cloud
  const frame=rect(0,0,width,height)
  if (scroll) {
    // Keep the independently validated P2 scope, including its border checks.
    const stable=points.filter(p=>p.inBody && close(p,scroll,0.12))
    return {kind:'scroll',bounds:scroll.body,dx:scroll.dx,dy:scroll.dy,fitted:scroll.votes,
      checked:scroll.checked,verified:scroll.verified,noise:noise(stable,scroll)}
  }
  const fit=points.filter(p=>!held(p)), others=points.filter(held)
  const result=consensus(fit)
  if (result && result.members.length>=Math.max(8,fit.length*0.62)) {
    const {mode,members}=result
    const confirmed=others.filter(p=>close(p,mode,0.12))
    const spread=extent(confirmed)
    const broad=spread.left*pitch<width*0.18 && spread.top*pitch<height*0.18 &&
      (spread.right+1)*pitch>width*0.82 && (spread.bottom+1)*pitch>height*0.82
    // A large moving panel inside a stationary rim is not a camera move.
    const rim=points.filter(p=>p.x<width*0.09 || p.x>width*0.91 || p.y<height*0.09 || p.y>height*0.91)
    const rimStill=rim.filter(p=>close(p,still,0.075)).length
    if (confirmed.length>=Math.max(6,others.length*0.62) && broad &&
        members.length+confirmed.length>=width*height/(pitch*pitch)*0.38 &&
        norm(mode)>0.09 && rimStill<Math.max(4,rim.length*0.25)) {
      return {...mode,kind:'scene',bounds:frame,fitted:members.length,checked:others.length,
        verified:confirmed.length,noise:noise(confirmed,mode)}
    }
  }
  const stable=points.filter(p=>norm(p)<0.022)
  const stableCheck=stable.filter(held).length
  const stableFit=stable.length-stableCheck
  const anchored=stableFit>=3 && stableCheck>=2 && extent(stable).area>=12
  return {kind:anchored?'stationary':'unresolved',bounds:frame,...still,
    fitted:stableFit,checked:others.length,verified:stableCheck,noise:noise(stable,still)}
}

function key(row:number,col:number) { return row*1024+col }

// The two checkerboard colours are never combined to propose a vector.
// Fit cells of the same colour touch diagonally or through one held-out cell.
function components(members:Flow[]) {
  const cells=new Map(members.map(p=>[key(p.row,p.col),p]))
  const parts:Flow[][]=[]
  for (const first of members) {
    if (!cells.delete(key(first.row,first.col))) continue
    const part=[first]
    for (let i=0;i<part.length;i++) {
      const p=part[i]
      for (let j=-2;j<=2;j++) for (let k=-2;k<=2;k++) {
        if (Math.abs(j)+Math.abs(k)!==2) continue
        const id=key(p.row+j,p.col+k), next=cells.get(id)
        if (next) { cells.delete(id); part.push(next) }
      }
    }
    if (part.length>=3) parts.push(part)
  }
  return parts
}

function bounds(points:Flow[],pitch:number,w:number,h:number) {
  let l=w,r=0,t=h,b=0
  for (const p of points) {
    const x=p.x+p.dx, y=p.y+p.dy
    l=Math.min(l,x); r=Math.max(r,x)
    t=Math.min(t,y); b=Math.max(b,y)
  }
  const x=Math.max(0,Math.floor(l-pitch/2)), y=Math.max(0,Math.floor(t-pitch/2))
  return rect(x,y,Math.min(w,Math.ceil(r+pitch/2))-x,Math.min(h,Math.ceil(b+pitch/2))-y)
}

function separate(group:Flow[],base:Vec,space:RegionFit['space'],pitch:number,w:number,h:number,
  subtle=false) {
  const heldOut=group.filter(held)
  let fit=group.filter(p=>!held(p) && (subtle?
    norm(p)>=0.025 && close(p,base,0.09):!close(p,base,0.09)))
  const output:Component[]=[]
  for (let n=0;n<8 && fit.length>=3;n++) {
    const result=consensus(fit,subtle?0.022:0.115)
    if (!result) break
    const used=new Set(result.members)
    fit=fit.filter(p=>!used.has(p))
    for (const part of components(result.members)) {
      const v=centre(part)
      const relative={dx:v.dx-base.dx,dy:v.dy-base.dy}
      if (norm(relative)<(subtle?0.028:0.095)) continue
      const check=heldOut.filter(p=>part.some(q=>Math.abs(q.col-p.col)+Math.abs(q.row-p.row)===1))
      // At subpixel speed a fixed absolute tolerance can include the
      // background itself. Only vote if the local fit actually explains
      // this independent point better than the reference does.
      const tolerance=Math.min(0.15,norm(relative)*0.65)
      const verified=check.filter(p=>{
        const error=Math.hypot(p.dx-v.dx,p.dy-v.dy)
        return error<=tolerance && error<Math.hypot(p.dx-base.dx,p.dy-base.dy)
      })
      if (verified.length<Math.max(2,check.length*0.35)) continue
      const spread=extent(verified)
      if (spread.right===spread.left || spread.bottom===spread.top) continue
      if (subtle && (part.length<5 || verified.length<5)) continue
      const support=part.concat(verified), area=extent(support)
      if (area.right===area.left || area.bottom===area.top) continue
      if (support.length<area.area*0.45) {
        // Text can have large blank spaces. An empty cell does not vote for
        // either motion. Sparse support needs more independent observations
        // and must dominate the actual matches inside the envelope.
        const available=group.filter(p=>p.col>=area.left && p.col<=area.right &&
          p.row>=area.top && p.row<=area.bottom)
        if (part.length<8 || verified.length<7 || support.length<area.area*0.25 ||
            support.length<available.length*0.75) continue
      }
      const jitter=noise(verified,v)
      if (jitter>(subtle?0.02:0.15) || norm(relative)<jitter*1.7) continue
      const summary:RegionFit={
        ...v,relative,space,subtle,role:!subtle && norm(v)<0.08?'fixed':'moving',
        bounds:bounds(support,pitch,w,h),
        fitted:part.length,checked:check.length,verified:verified.length,noise:jitter,
        fb:median(verified.map(p=>p.fb)),
      }
      output.push({fit:summary,support})
    }
  }
  return output
}

// A second, denser grid can test a compact residual. It must never vote
// for the background that selected it, or influence its own reference.
export function localFits(cloud:Cloud,w:number,h:number,base:Reference) {
  const space=base.kind==='stationary'?'screen':base.kind
  if (space==='unresolved') return []
  return separate(cloud.points,base,space,cloud.pitch,w,h)
}

export function groupFlows(cloud:Cloud,w:number,h:number,scroll?:Scroll) {
  const base=reference(cloud,w,h,scroll)
  const {points,pitch}=cloud
  let parts:Component[]
  if (scroll) {
    const inside=points.filter(p=>p.inBody && contains(scroll.overlap,p.x+p.dx,p.y+p.dy,4))
    const outside=points.filter(p=>!contains(scroll.body,p.x,p.y))
    parts=separate(inside,base,'scroll',pitch,w,h).concat(separate(outside,still,'screen',pitch,w,h))
  } else {
    parts=separate(points,base,base.kind==='scene'?'scene':'screen',pitch,w,h)
    // The low-speed path needs an independently stationary surround. A
    // uniform subpixel pan must not be promoted to a moving foreground.
    if (base.kind==='stationary' && points.filter(p=>norm(p)<0.016).length>=
        Math.max(8,points.length*0.25)) {
      const candidates=separate(points,still,'screen',pitch,w,h,true)
      parts.push(...candidates.filter(p=>!parts.some(q=> {
        const box=p.fit.bounds
        return contains(q.fit.bounds,box.x+box.w/2,box.y+box.h/2)
      })))
    }
  }
  parts.sort((a,b)=>b.support.length-a.support.length)
  return {base,parts:parts.slice(0,6),omitted:Math.max(0,parts.length-6)}
}
