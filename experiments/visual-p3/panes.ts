import { changed, intersect, move, rect, type Canvas, type Rect } from '../visual-p2/canvas.ts'
import { contains, type Cloud, type Flow } from './flow.ts'
import { median, reference, type Component } from './regions.ts'

export interface Partition {
  readonly gutter:Rect
  readonly compared:number
  readonly unexplained:number
}

const held=(p:Flow)=>!!((p.row+p.col)%2)

// Two independently supported axial translations can be split by a real
// stationary gutter. Blank spaces inside text must not become new tracks.
// Only fitting points propose velocities; repeated matches have no vote.
function modes(cloud:Cloud) {
  const axes=[new Map<number,number>(),new Map<number,number>()]
  for (const p of cloud.points) {
    if (held(p)) continue
    const dx=Math.round(p.dx),dy=Math.round(p.dy)
    if (!!dx===!!dy || Math.hypot(p.dx-dx,p.dy-dy)>0.04) continue
    const votes=axes[dx?0:1], k=dx||dy
    votes.set(k,(votes.get(k)??0)+1)
  }
  const [x,y]=axes.map(votes=>[...votes].filter(([,n])=>n>=6).map(([d])=>d))
  if (x.length && y.length) return
  const horizontal=x.length>0, shifts=horizontal?x:y
  if (shifts.length!==2 || shifts[0]*shifts[1]>=0) return
  return {horizontal,shifts}
}

function bands(a:Canvas,b:Canvas,horizontal:boolean) {
  const {width,height}=b
  const lines=horizontal?height:width
  const lo=new Int32Array(lines).fill(Math.max(width,height))
  const hi=new Int32Array(lines).fill(-1)
  const {x,y,w,h}=b.extent
  for (let j=y;j<y+h;j++) for (let i=x,p=j*width+i;i<x+w;i++,p++) {
    if (a.pixels[p]===b.pixels[p]) continue
    const u=horizontal?j:i,v=horizontal?i:j
    lo[u]=Math.min(lo[u],v)
    hi[u]=Math.max(hi[u],v)
  }
  const out:Rect[]=[]
  for (let i=0;i<lines;) {
    if (hi[i]<0) { i++; continue }
    const start=i
    let left=lo[i],right=hi[i]
    do {
      left=Math.min(left,lo[i]); right=Math.max(right,hi[i]); i++
    } while (i<lines && hi[i]>=0)
    if (i-start<32 || right-left<31 || out.length===2) return
    out.push(horizontal?rect(left,start,right-left+1,i-start):rect(start,left,i-start,right-left+1))
  }
  if (out.length!==2) return
  const [f,s]=out
  const gutter=horizontal?rect(0,f.y+f.h,width,s.y-f.y-f.h):rect(f.x+f.w,0,s.x-f.x-f.w,height)
  if (Math.min(gutter.w,gutter.h)<8) return
  return {out,gutter}
}

function check(a:Canvas,b:Canvas,cloud:Cloud,bounds:Rect,dx:number,dy:number) {
  const overlap=intersect(bounds,move(bounds,dx,dy))
  if (!overlap || overlap.w*overlap.h<bounds.w*bounds.h*0.6) return
  const local=cloud.points.filter(p=>contains(bounds,p.x,p.y,4) && contains(overlap,p.x+dx,p.y+dy,4))
  const support=local.filter(p=>Math.hypot(p.dx-dx,p.dy-dy)<=0.04)
  const test=support.filter(held),fitted=support.length-test.length
  const checked=local.filter(held).length
  if (fitted<6 || test.length<Math.max(6,checked*0.60)) return
  const xs=test.map(p=>p.x),ys=test.map(p=>p.y)
  if (Math.max(...xs)-Math.min(...xs)<overlap.w*0.25 ||
      Math.max(...ys)-Math.min(...ys)<overlap.h*0.25) return

  // Every overlap pixel is checked. Ambiguous glyphs cannot create a
  // velocity or hide an occlusion in the space between anchor points.
  const {x,y,w,h}=overlap,off=dy*a.width+dx,compared=w*h
  let unexplained=0,visible=0
  for (let j=y;j<y+h;j++) for (let i=x,p=j*a.width+x;i<x+w;i++,p++) {
    if (changed(a.pixels[p-off],b.pixels[p])) unexplained++
    else if (changed(a.pixels[p],b.pixels[p])) visible++
  }
  if (unexplained>compared*0.005 || visible<compared*0.04) return
  const part:Component={support,fit:{bounds,dx,dy,relative:{dx,dy},space:'screen',role:'moving',pane:true,
    fitted,verified:test.length,checked,fb:median(test.map(p=>p.fb)),subtle:false,
    noise:median(test.map(p=>Math.hypot(p.dx-dx,p.dy-dy)))}}
  return {part,compared,unexplained}
}

export function panes(a:Canvas,b:Canvas,cloud:Cloud) {
  // The two modes are the trigger. Making the split depend on the
  // number of rejected glyphs would fragment the same pane as it scrolls.
  const pair=modes(cloud)
  if (!pair) return
  const base=reference(cloud,a.width,a.height,undefined)
  if (base.kind!=='stationary') return
  const {horizontal,shifts}=pair
  const split=bands(a,b,horizontal)
  if (!split) return
  const parts:Component[]=[]
  let compared=0,unexplained=0
  for (const bounds of split.out) {
    const hits=shifts.map(d=>check(a,b,cloud,bounds,horizontal?d:0,horizontal?0:d)).filter(Boolean)
    if (hits.length!==1) return
    const hit=hits[0]!
    parts.push(hit.part)
    compared+=hit.compared
    unexplained+=hit.unexplained
  }
  if (parts[0].fit.dx===parts[1].fit.dx && parts[0].fit.dy===parts[1].fit.dy) return
  return {base,parts,partition:Object.freeze({gutter:split.gutter,compared,unexplained})}
}
