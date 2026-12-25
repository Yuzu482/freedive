import type { Canvas, Rect } from '../visual-p2/canvas.ts'
import type { Match } from '../visual-p2/match.ts'
import { inside, MARGIN, Patch, type Point, type Vec } from './patch.ts'

export type Scroll = (Match & {readonly overlap:Rect}) | undefined
export interface Flow extends Point, Vec {
  row:number
  col:number
  fb:number
  error:number
  inBody:boolean
}
export interface Cloud {
  points:Flow[]
  pitch:number
  sites:number
  corners:number
  stationarySites:number
  missing:Point[]
  rejected:{ambiguous:number; fit:number; reverse:number}
}

export function contains(r: Rect, x: number, y: number, pad=0) {
  return x>=r.x+pad && y>=r.y+pad && x<r.x+r.w-pad && y<r.y+r.h-pad
}

// Approximate the smaller eigenvalue of the local structure tensor. Strong
// one-dimensional edges alone do not constrain a two-dimensional translation.
function corner(a: Canvas, x:number, y:number) {
  const g=a.gray, w=a.width
  let xx=0, xy=0, yy=0
  for (let row=y-3;row<=y+3;row+=2) {
    for (let p=row*w+x-3;p<=row*w+x+3;p+=2) {
      const dx=g[p+1]-g[p-1], dy=g[p+w]-g[p-w]
      xx+=dx*dx; yy+=dy*dy; xy+=dx*dy
    }
  }
  return (xx*yy-xy*xy)/(xx+yy+1)
}

// 25 samples. Subtract the fitted mean difference from squared error.
// The partial sum of centred squared errors can only grow.
function cost(a: Uint8Array, b: Uint8Array, w:number, p:number, q:number, step:number, stop:number) {
  let sum=0, sq=0
  const distance=step*w
  p-=2*(distance+step)
  q-=2*(distance+step)
  for (let j=1;j<=5;j++,p+=distance,q+=distance) {
    for (let i=0;i<5*step;i+=step) {
      const d=a[p+i]-b[q+i]
      sum+=d
      sq+=d*d
    }
    if (sq-sum*sum/(j*5)>stop) return Infinity
  }
  return sq-sum*sum/25
}

// Sampling alternate columns alone can miss a thin glyph. A stationary
// shortcut must explain the whole patch, even for a one-pixel scroll.
function uniform(a:Uint8Array,b:Uint8Array,w:number,p:number,q:number) {
  const offset=a[p]-b[q]
  for (let j=-4;j<=4;j++)
    for (let i=j*w-4;i<=j*w+4;i++) if (a[p+i]-b[q+i]!==offset) return false
  return true
}

const SHORTLIST=5
const RANGE=16
const RECOVERY=32
const AXIAL=48

// With a verified, exactly aligned candidate the only remaining search
// question is uniqueness. Two gradient differences bound the possible
// centred error, so incompatible aliases need no full patch comparison.
function alias(a:Canvas,b:Canvas,x:number,y:number,dx:number,dy:number) {
  const w=a.width, p=y*w+x
  const gx=a.gray[p+2]-a.gray[p-2], gy=a.gray[p+2*w]-a.gray[p-2*w]
  // Include both the rounding of an odd hint and the ±1 refinement around
  // every coarse candidate, including candidates on the long axial arms.
  for (let j=-AXIAL-2;j<=AXIAL+2;j++) {
    const span=Math.abs(j)<=2?AXIAL+2:Math.abs(j)<=RANGE+2?RANGE+2:2
    for (let i=-span;i<=span;i++) {
      if (Math.max(Math.abs(i),Math.abs(j))<2 || !inside(b,x+dx+i,y+dy+j)) continue
      const q=p+(dy+j)*w+dx+i
      // If a pair differs by >sqrt(2*100), the 25-point SSE already
      // exceeds the acceptance margin of 100, for any brightness offset.
      if (Math.abs(b.gray[q+2]-b.gray[q-2]-gx)>14 ||
          Math.abs(b.gray[q+2*w]-b.gray[q-2*w]-gy)>14) continue
      if (cost(a.gray,b.gray,w,p,q,2,100)<=100) return true
    }
  }
  return false
}

class Search {
  private readonly scores=new Float64Array(SHORTLIST)
  private readonly horizontal=new Int32Array(SHORTLIST)
  private readonly vertical=new Int32Array(SHORTLIST)
  private readonly patch=new Patch()

  locate(a:Canvas, b:Canvas, x:number, y:number, hx:number, hy:number, shortcut:boolean) {
    const stride=a.stride, w=a.width, p=y*w+x, small=(y>>1)*stride+(x>>1)
    // Constant luminance offsets and true static patches need no search.
    let zero=cost(a.gray,b.gray,w,p,p,2,Infinity)
    if (zero===0) {
      if (uniform(a.gray,b.gray,w,p,p)) {
        if ((hx||hy) && inside(b,x+hx,y+hy) && uniform(a.gray,b.gray,w,p,p+hy*w+hx)) return 'ambiguous'
        return {dx:0,dy:0,fb:0,error:0}
      }
      zero=Infinity
    }
    const {scores,horizontal,vertical,patch}=this
    scores.fill(Infinity)
    const cx=Math.round(hx/2), cy=Math.round(hy/2)
    function coarse(dx:number,dy:number) {
      if (!inside(b,x+2*dx,y+2*dy)) return
      let k=SHORTLIST-1
      const c=cost(a.half,b.half,stride,small,small+dy*stride+dx,1,scores[k])
      if (c>=scores[k]) return
      while (k && scores[k-1]>c) {
        scores[k]=scores[k-1]; horizontal[k]=horizontal[k-1]; vertical[k]=vertical[k-1]
        k--
      }
      scores[k]=c; horizontal[k]=dx*2; vertical[k]=dy*2
    }
    let best=zero, dx=0, dy=0, second=Infinity
    function tryFine(sx:number,sy:number) {
      if (!inside(b,x+sx,y+sy) || (sx===dx && sy===dy)) return
      const c=cost(a.gray,b.gray,w,p,p+sy*w+sx,2,second)
      const distant=Math.abs(sx-dx)>1 || Math.abs(sy-dy)>1
      if (c<best) {
        if (distant) second=best
        best=c; dx=sx; dy=sy
      } else if (distant && c<second) second=c
    }
    // Exact brightness-normalized agreement at all 81 locations can skip
    // ranking, but never the alias, optical flow or forward/backward checks.
    const exact=(hx!==0 || hy!==0) && inside(b,x+hx,y+hy) && uniform(a.gray,b.gray,w,p,p+hy*w+hx)
    if (exact) {
      if (alias(a,b,x,y,hx,hy)) return 'ambiguous'
      tryFine(hx,hy)
    }
    if (!shortcut || !exact) {
      for (let j=-RANGE/2;j<=RANGE/2;j++) for (let i=-RANGE/2;i<=RANGE/2;i++) coarse(cx+i,cy+j)
      for (let d=-AXIAL/2;d<=AXIAL/2;d++) {
        if (Math.abs(d)<=RANGE/2) continue
        coarse(cx+d,cy)
        coarse(cx,cy+d)
      }
      for (let i=0;i<SHORTLIST;i++) {
        if (!Number.isFinite(scores[i])) break
        for (let j=-1;j<=1;j++) for (let k=-1;k<=1;k++) tryFine(horizontal[i]+k,vertical[i]+j)
      }
      tryFine(hx,hy)
    }
    // Thin glyphs may alias on the half grid. Cover the two native axes
    // before trying to fit an unrelated, cheaper patch in the opposite pane.
    if (best>25*4*4) {
      for (let d=-AXIAL;d<=AXIAL;d++) {
        tryFine(hx+d,hy)
        tryFine(hx,hy+d)
      }
    }
    // Large diagonals and odd shifts can both defeat the coarse pass.
    // Probe a wider native grid only on poor fits. Three gradient tests
    // prune candidates without relaxing the photometric or reverse checks.
    if (best>25*12*12) {
      const gx=a.gray[p+1]-a.gray[p-1], gy=a.gray[p+w]-a.gray[p-w]
      const cross=a.gray[p+w+2]-a.gray[p-w-2]
      const lo=Math.max(hx-RECOVERY,MARGIN-x),hi=Math.min(hx+RECOVERY,w-MARGIN-2-x)
      const end=Math.min(hy+RECOVERY,b.height-MARGIN-2-y)
      for (let j=Math.max(hy-RECOVERY,MARGIN-y);j<=end;j++) {
        const row=p+j*w
        for (let i=lo;i<=hi;i++) {
          const q=row+i
          if (Math.abs(b.gray[q+1]-b.gray[q-1]-gx)>12 ||
              Math.abs(b.gray[q+w]-b.gray[q-w]-gy)>12 ||
              ((Math.abs(j-hy)>RANGE || Math.abs(i-hx)>RANGE) &&
                Math.abs(b.gray[q+w+2]-b.gray[q-w-2]-cross)>12)) continue
          tryFine(i,j)
        }
      }
    }
    if (best>25*22*22) return 'fit'
    const margin=1.15*best+25*4
    if (second<=margin) return 'ambiguous'
    // A coarse grid can miss a tied odd period. Check aliases along both
    // directions at integer resolution independently of shortlist order.
    for (let d=-AXIAL;d<=AXIAL;d++) {
      if (Math.abs(d)<2) continue
      if (inside(b,x+dx+d,y+dy) && cost(a.gray,b.gray,w,p,p+dy*w+dx+d,2,margin)<=margin)
        return 'ambiguous'
      if (inside(b,x+dx,y+dy+d) && cost(a.gray,b.gray,w,p,p+(dy+d)*w+dx,2,margin)<=margin)
        return 'ambiguous'
    }
    if (!patch.capture(a,x,y)) return 'fit'
    const hit=patch.locate(b,x+dx,y+dy)
    if (!hit) return 'fit'
    if (!patch.capture(b,hit.x,hit.y)) return 'reverse'
    const back=patch.locate(a,hit.x-dx,hit.y-dy)
    if (!back) return 'reverse'
    const fb=Math.hypot(back.x-x,back.y-y)
    if (fb>0.32) return 'reverse'
    return {dx:hit.x-x,dy:hit.y-y,fb,error:hit.rms}
  }
}

export interface Probe {
  source:Rect
  pitch:number
  hint:Vec
}

export function flows(a:Canvas,b:Canvas,scroll?:Scroll,shortcut=true,probe?:Probe):Cloud {
  const pitch=probe?.pitch??Math.max(16,4*Math.ceil(Math.sqrt(b.dirtyArea/300)/4))
  const points:Flow[]=[], search=new Search()
  const rejected={ambiguous:0,fit:0,reverse:0}
  const missing:Point[]=[]
  let sites=0, corners=0, stationarySites=0
  const broad=b.dirtyArea>=a.width*a.height*0.50
  const d=probe?Math.max(0,Math.min(3,Math.floor((pitch-9)/2))):Math.max(3,Math.round(pitch/5))
  const step=Math.max(1,d)
  const box=probe?.source
  const x0=box?.x??0,y0=box?.y??0,x1=box?box.x+box.w:a.width,y1=box?box.y+box.h:a.height
  for (let row=0,y=y0+pitch/2;y<y1;y+=pitch,row++) {
    for (let col=0,x=x0+pitch/2;x<x1;x+=pitch,col++) {
      const updated=b.dirty[(y>>6)*b.tileColumns+(x>>6)]
      // A stationary floating panel can contain entire unchanged tiles.
      // Recover its anchors from the cached image during broad motion.
      if (!updated && !broad && !probe) continue
      sites++
      let score=16*4*16, bx=0, by=0
      for (let j=y-d;j<=y+d;j+=step) for (let i=x-d;i<=x+d;i+=step) {
        if (!inside(a,i,j)) continue
        const value=corner(a,i,j)
        if (value>score) { score=value; bx=i; by=j }
      }
      if (!bx) continue
      corners++
      if (!updated) stationarySites++
      const inBody=!!scroll && contains(scroll.body,bx,by,4)
      const predicted=inBody && scroll && contains(scroll.overlap,bx+scroll.dx,by+scroll.dy,4)
      const hint=probe?.hint??(predicted?scroll:undefined)
      const r=search.locate(a,b,bx,by,hint?.dx??0,hint?.dy??0,shortcut)
      if (typeof r==='string') {
        rejected[r]++
        missing.push({x:bx,y:by})
      }
      else points.push({x:bx,y:by,row,col,inBody,...r})
    }
  }
  return {points,pitch,sites,corners,rejected,stationarySites,missing}
}
