import { intersect, move, rect, type Canvas, type Rect } from '../visual-p2/canvas.ts'
import type { ScrollReport } from '../visual-p2/scroll.ts'
import { contains, flows, type Cloud } from './flow.ts'
import { localFits, type Reference } from './regions.ts'

// Source coordinates where the measured integer background does not
// account for the image. Do not include newly revealed pixels. A coarse
// luma scan only directs the probe; it cannot validate a correspondence.
function residual(a:Canvas,b:Canvas,base:Reference,dx:number,dy:number) {
  const frame=base.bounds
  const area=base.kind==='stationary'?b.extent:intersect(frame,move(frame,-dx,-dy))
  if (!area) return
  const step=area.w*area.h>262144?4:2
  const offset=dy*a.width+dx,limit=Math.min(a.width*a.height*0.25,98304)
  let count=0,x0=a.width,y0=a.height,x1=-1,y1=-1
  for (let y=area.y;y<area.y+area.h;y+=step) {
    for (let x=area.x,p=y*a.width+x;x<area.x+area.w;x+=step,p+=step) {
      if (Math.abs(a.gray[p]-b.gray[p+offset])<24) continue
      x0=Math.min(x,x0); y0=Math.min(y,y0)
      x1=Math.max(x,x1); y1=Math.max(y,y1)
      count++
    }
    if (count && (x1-x0+1)*(y1-y0+1)>limit) return
  }
  if (!count || count*step*step<(x1-x0+1)*(y1-y0+1)*0.18) return
  const pad=step-1
  const band=intersect(area,rect(x0-pad,y0-pad,x1-x0+1+2*pad,y1-y0+1+2*pad))
  if (!band) return
  // Remove the stride-dependent phase at the edges. Otherwise a compact
  // object can lose an entire line of support every few frames of a pan.
  x0=a.width; y0=a.height; x1=-1; y1=-1
  for (let y=band.y;y<band.y+band.h;y++) {
    for (let x=band.x,p=y*a.width+x;x<band.x+band.w;x++,p++) {
      if (Math.abs(a.gray[p]-b.gray[p+offset])<24) continue
      x0=Math.min(x,x0); y0=Math.min(y,y0)
      x1=Math.max(x,x1); y1=Math.max(y,y1)
    }
  }
  return rect(x0,y0,x1-x0+1,y1-y0+1)
}

export interface Refinement {
  readonly source:Rect
  readonly pitch:number
  readonly sites:number
  readonly matched:number
  readonly accepted:boolean
}

// When a moving object fits in one updated tile, its boundary can reject
// most of the coarse samples there. Validate independent static corners
// outside the tile on all four sides. Never bridge a missing frame.
export function surround(a:Canvas,b:Canvas):Reference|undefined {
  const r=b.extent
  if (r.w!==64 || r.h!==64 || r.x<16 || r.y<16 ||
      r.x+80>a.width || r.y+80>a.height) return
  const source=rect(r.x-16,r.y-16,96,96)
  const {points}=flows(a,b,undefined,true,{source,pitch:16,hint:{dx:0,dy:0}})
  const rim=points.filter(p=>!contains(r,p.x,p.y,-4) && p.dx===0 && p.dy===0)
  const verified=rim.filter(p=>(p.row+p.col)%2).length
  const fitted=rim.length-verified
  if (verified<4 || fitted<4 || !rim.some(p=>p.x<r.x) || !rim.some(p=>p.x>=r.x+64) ||
      !rim.some(p=>p.y<r.y) || !rim.some(p=>p.y>=r.y+64)) return
  return {kind:'stationary',surround:true,bounds:rect(0,0,a.width,a.height),
    dx:0,dy:0,checked:verified,verified,fitted,noise:0}
}

// Only a bounded, compact discrepancy in an already established reference.
// Reuse P2's exact colour residual when available. Never densify a failed
// global fit or promote a stationary patch through repeated matching alone.
export function refine(a:Canvas,b:Canvas,p2:ScrollReport,base:Reference,coarse:Cloud) {
  if (base.kind==='unresolved' || coarse.rejected.ambiguous>=3) return
  const dx=Math.round(base.dx),dy=Math.round(base.dy)
  if (Math.hypot(dx-base.dx,dy-base.dy)>0.025) return
  // A reversal can make the viewport edge ambiguous. An interior change
  // can still be checked relative to the two verified overlap images.
  const box=p2.motion?.residual.bounds
  if (base.kind==='scroll' && box && p2.motion) {
    const overlap=p2.motion.overlap
    if (!contains(overlap,box.x,box.y,5) || !contains(overlap,box.x+box.w-1,box.y+box.h-1,5)) return
  }
  const source=base.kind==='scroll'?(box && move(box,-dx,-dy)):residual(a,b,base,dx,dy)
  if (!source || Math.min(source.w,source.h)<28 ||
      source.w*source.h>Math.min(a.width*a.height*0.25,98304)) return
  // At most 12 x 12 search locations. The selected 9 x 9 patches from
  // neighbouring fitting and validation cells cannot overlap.
  const pitch=Math.max(10,2*Math.ceil(Math.max(source.w,source.h)/24))
  if (pitch>=coarse.pitch) return
  const trimX=source.w%pitch, trimY=source.h%pitch
  const grid=rect(source.x+(trimX>>1),source.y+(trimY>>1),source.w-trimX,source.h-trimY)
  if (grid.w<2*pitch || grid.h<2*pitch) return
  const cloud=flows(a,b,undefined,true,{source:grid,pitch,hint:{dx,dy}})
  const details={source,pitch,sites:cloud.sites,matched:cloud.points.length}
  const ok=cloud.points.length>=cloud.corners*0.50 && cloud.rejected.ambiguous<3
  const parts=ok?localFits(cloud,a.width,a.height,base):[]
  const [part]=parts
  if (parts.length!==1 || part.fit.verified<3 || part.fit.fitted<3 ||
      part.support.length<cloud.sites*0.25 || part.fit.noise>0.08)
    return {details}
  return {details,part,cloud}
}
