import {channel,distance,FLOOR,profile,span,type Patch} from './patch.ts'
import type {Box} from '../visual-local/task.ts'

// Alpha blending, away from the boundary, has one slope for all three
// channels. A disappearing hover has the inverse slope. Restrict the fit
// to the exposed interior and use bounded loss so foreground ink does not
// pull the model towards it. The offset is learned, never a fixed palette.
function fit(p:Patch,r:Box) {
  const {a,b,w}=p,points:number[]=[]
  const sx=Math.max(1,Math.ceil((r.w-4)/36)),sy=Math.max(1,Math.ceil((r.h-4)/18))
  for(let y=r.y+2;y<r.y+r.h-2;y+=sy)
    for(let x=r.x+2;x<r.x+r.w-2;x+=sx) points.push(y*w+x)
  if(points.length<48) return
  const bins=new Uint16Array(641)
  let loss=Infinity,scale=1,offset:number[]=[]
  function attempt(k:number) {
    const centers=[]
    for(let c=0;c<=16;c+=8) {
      bins.fill(0)
      for(const i of points) bins[384+Math.round(channel(b[i],c)-k*channel(a[i],c))]++
      let z=0,n=0
      while(n<=points.length/2) n+=bins[z++]
      centers.push(z-385)
    }
    let cost=0
    for(const i of points) {
      const err=Math.max(Math.abs(channel(b[i],0)-k*channel(a[i],0)-centers[0]),
        Math.abs(channel(b[i],8)-k*channel(a[i],8)-centers[1]),
        Math.abs(channel(b[i],16)-k*channel(a[i],16)-centers[2]))
      cost+=Math.min(err,9)
      if(cost>=loss) return
    }
    loss=cost;scale=k;offset=centers
  }
  attempt(1)
  for(let step=1;step<=8;step++) {
    if(step<=7) attempt(1-step*.05)
    attempt(1+step*.05)
  }
  const anchor=scale
  for(const d of [-.02,.02,-.01,.01]) attempt(anchor+d)
  if(loss>points.length*3.75) return
  return {scale,offset}
}

function bounds(p:Patch):Box|undefined {
  const {w,h}=p
  if(w<26||h<8) return
  const {rows,cols,count}=profile(p,FLOOR)
  if(count<150) return
  // Find the common rectangle by the long runs, not the extrema. A
  // button can project above or below a row that passes through it.
  const peak=Math.max(...rows)
  const v=span(rows,Math.ceil(peak*.68))
  const u=span(cols,Math.ceil(v.length*.54))
  if(v.length<8||v.length>88 || u.length<26||u.length<v.length*1.72 ||
     peak<.82*u.length || count<.72*u.length*v.length) return
  return {x:u.start,y:v.start,w:u.length,h:v.length}
}

// Return a residual mask only when a color transform explains all four
// sides. Fractional edge coverage may take *any* mixture between unchanged
// and fully tinted. Test the distance to this line segment in RGB, never
// remove the whole boundary band. This leaves protruding ink observable.
export function removeTint(p:Patch):boolean {
  const rect=bounds(p)
  if(!rect) return false
  const model=fit(p,rect)
  if(!model) return false
  const {scale:k,offset}=model
  const {a,b,d,w,h}=p
  const {x,y,w:rw,h:rh}=rect
  const output=d.slice(),sides=[0,0,0,0],totals=[0,0,0,0]
  let matched=0,colored=0,inliers=0,low=0
  for(let v=Math.max(y-1,0);v<Math.min(y+rh+1,h);v++) {
    const dy=Math.min(v-y,y+rh-1-v)
    for(let u=Math.max(x-1,0),i=v*w+u;u<Math.min(x+rw+1,w);u++,i++) {
      const dx=Math.min(u-x,x+rw-1-u)
      const f0=channel(a[i],0),f1=channel(a[i],8),f2=channel(a[i],16)
      const u0=channel(b[i],0)-f0,u1=channel(b[i],8)-f1,u2=channel(b[i],16)-f2
      const v0=(k-1)*f0+offset[0],v1=(k-1)*f1+offset[1],v2=(k-1)*f2+offset[2]
      const edge=dx<2 || dy<2 || dx<8 && dy<8
      let fraction=1
      if(edge) fraction=Math.max(0,Math.min(1,(u0*v0+u1*v1+u2*v2)/Math.max(1,v0*v0+v1*v1+v2*v2)))
      const error=Math.max(Math.abs(u0-v0*fraction),Math.abs(u1-v1*fraction),Math.abs(u2-v2*fraction))
      output[i]=Math.min(255,Math.round(error))
      if(dx<1||dy<1) continue
      const fits=error<6 && fraction>.73 && distance(a[i],b[i])>=FLOOR
      if(fits) {
        matched++
        if(Math.max(u0,u1,u2)-Math.min(u0,u1,u2)>=5) colored++
        if(d[i]<=70) inliers++
        if(d[i]<=36) low++
      }
      // Inspect the ends of a row separately from its longer edges.
      const side=dx<=3?(u-x<=3?0:1):dy<=3?(v-y<=3?2:3):-1
      if(side>=0) {totals[side]++;if(fits) sides[side]++}
    }
  }
  if(matched<.55*(rw-2)*(rh-2)||inliers<matched*.86 ||
     sides.some((n,j)=>n<totals[j]*(j<2?.54:.36)) ||
     (colored<matched*.42&&low<matched*.85)) return false
  d.set(output)
  return true
}
