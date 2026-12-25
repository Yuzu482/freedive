import type {Box} from './task.ts'

const channel=(pixel:number,c:number)=>(pixel>>c)&255
const tone=(p:number)=>((p&255)+2*channel(p,8)+channel(p,16))>>2
const dist=(a:number,b:number)=>Math.max(Math.abs((a&255)-(b&255)),
  Math.abs(channel(a,8)-channel(b,8)),Math.abs(channel(a,16)-channel(b,16)))

// Estimate a local, translucent wash without knowing the foreground,
// tint color or blend factor. Only accept a coherent shift on all sides.
// Leave ordinary fills and transitions with no interior evidence alone.
function separateTint(a:Uint32Array,b:Uint32Array,d:Uint8Array,pitch:number,r:Box,low:number) {
  const {x,y,w,h}=r
  const dx=Math.max(1,w>>5),dy=Math.max(1,h>>4)
  const points:number[]=[]
  let weak=0
  for(let v=0;v<h;v+=dy) for(let u=0,k=(y+v)*pitch+x;u<w;u+=dx) {
    const diff=d[k+u]
    if(diff>=low && diff<=70) weak++
    points.push(k+u)
  }
  if(weak<points.length*.56) return false
  // For each plausible amount of retained background, find a robust
  // channel intercept. Reject models which only fit the central glyph.
  let best=Infinity,retain=1,offset:number[]=[]
  const bins=new Uint16Array(513)
  for(let m=20;m>=14;m--) {
    const alpha=m/20,centers=[]
    for(let c=0;c<=16;c+=8) {
      bins.fill(0)
      for(const i of points) bins[256+Math.round(channel(b[i],c)-alpha*channel(a[i],c))]++
      let k=0,n=0
      while(n<=points.length/2) n+=bins[k++]
      centers.push(k-257)
    }
    let cost=0
    for(const i of points) {
      let e=0
      for(let c=0;c<3;c++)
        e=Math.max(e,Math.abs(channel(b[i],c*8)-alpha*channel(a[i],c*8)-centers[c]))
      cost+=Math.min(e,10)
    }
    if(cost<best) {best=cost;retain=alpha;offset=centers}
  }
  if(best>points.length*4) return false
  function residual(i:number) {
    let e=0
    for(let c=0;c<3;c++)
      e=Math.max(e,Math.abs(channel(b[i],c*8)-retain*channel(a[i],c*8)-offset[c]))
    return Math.min(255,Math.round(e))
  }
  let count=0,left=0,top=0,right=0,bottom=0
  for(let j=0;j<h;j++) for(let u=0,k=(y+j)*pitch+x;u<w;u++) if(residual(k+u)>=low) {
    count++
    if(!u) left++
    if(u===w-1) right++
    if(!j) top++
    if(j===h-1) bottom++
  }
  if(count<12 || count>w*h*.34 || Math.max(left,right)>h*.35 || Math.max(top,bottom)>w*.35) return false
  for(let j=0;j<h;j++) for(let k=(y+j)*pitch+x,end=k+w;k<end;k++) d[k]=residual(k)
  return true
}

// Look for a displaced high-contrast, compact overlay. A pair of opposite
// boxes alone cannot establish motion. Match oriented, two-tone edges and
// require a consistent translation across several rows.
function translation(a:Uint32Array,b:Uint32Array,d:Uint8Array,w:number,h:number,
                     rows:Uint16Array,low:number,footprints:Box[]) {
  const past:number[]=[],now:number[]=[]
  const sharp=(l:number,r:number)=>Math.abs(tone(l)-tone(r))>=112
  const active=rows.reduce((n,v)=>n+Number(v>0),0)
  if(active<5 || active>120) return false
  for(let y=0;y<h;y++) if(rows[y]) {
    for(let i=y*w+1,end=(y+1)*w;i<end;i++) if(d[i]>=low||d[i-1]>=low) {
      if(sharp(a[i-1],a[i])) past.push(i)
      if(sharp(b[i-1],b[i])) now.push(i)
    }
    if(past.length>128||now.length>128) return false
  }
  if(past.length<6 || now.length<6) return false
  const votes=new Map<number,number>()
  let best=0,vector=0,dx=0,dy=0
  for(const i of past) for(const j of now) {
    if(i===j || dist(a[i],b[j])>13 || dist(a[i-1],b[j-1])>13) continue
    const u=j%w-i%w,v=Math.floor(j/w)-Math.floor(i/w)
    if(Math.max(Math.abs(u),Math.abs(v))<3) continue
    const key=v*4096+u,n=(votes.get(key)??0)+1
    votes.set(key,n)
    if(n>best) {best=n;vector=key;dx=u;dy=v}
  }
  if(best<6) return false
  for(const [key,n] of votes) if(key!==vector && n>=best*.9) return false
  let x0=w,x1=-1,y0=h,y1=-1
  const support=new Set<number>()
  for(const i of past) {
    const u=i%w,v=Math.floor(i/w),j=i+dy*w+dx
    if(u+dx<1||u+dx>=w||v+dy<0||v+dy>=h||!now.includes(j)) continue
    if(dist(a[i],b[j])>13 || dist(a[i-1],b[j-1])>13) continue
    support.add(v)
    x0=Math.min(x0,u-1);x1=Math.max(x1,u);y0=Math.min(y0,v);y1=Math.max(y1,v)
  }
  if(support.size<5 || x1-x0<3 || x1-x0>40 || y1-y0>48) return false
  const source={x:x0-3,y:y0-3,w:x1-x0+7,h:y1-y0+7}
  footprints.push(source,{...source,x:source.x+dx,y:source.y+dy})
  const shift=dy*w+dx
  for(let y=Math.max(0,-dy,y0-3);y<=Math.min(h-1,h-1-dy,y1+3);y++)
    for(let x=Math.max(0,-dx,x0-3);x<=Math.min(w-1,w-1-dx,x1+3);x++) {
      const i=y*w+x,j=i+shift
      if(dist(a[i],b[j])<=13) d[i]=d[j]=0
    }
  return true
}

// Look for a narrow stroke protruding above AND below a changing line.
// Requiring ink on both sides avoids stripping standalone stems, edges,
// progress bars and ordinary dividers. Blank pixels carry no evidence.
function insetCaret(b:Uint32Array,d:Uint8Array,pitch:number,h:number,r:Box,low:number) {
  const {x,y,w}=r
  let run=-1,probes=0
  for(let u=x;u<=x+w;u++) {
    const k=y*pitch+u
    let solid=u<x+w && d[k]>=low
    for(let j=1;j<r.h && solid;j++) {
      const i=k+j*pitch
      if(d[i]<low || dist(b[k],b[i])>5) solid=false
    }
    if(solid) {
      if(run<0) run=u
      continue
    }
    if(run<0) continue
    const start=run
    run=-1
    if(u-start>3 || y===0 || y+r.h===h) continue
    if(++probes>5) return false
    let left=0,right=0,outside=0
    for(let j=0;j<r.h;j++) for(let i=Math.max(0,start-36);i<Math.min(pitch,u+36);i++) {
      if(i>=start && i<u || d[(y+j)*pitch+i]<low) continue
      if(j<2 || j>=r.h-2) outside++
      // A taller bar in an equalizer or a letter belongs to the
      // glyph when both neighbours use the very same ink.
      if(dist(b[(y+j)*pitch+i],b[y*pitch+start])>12) {
        if(i<start) left++
        else right++
      }
    }
    if(Math.min(left,right)<6 || outside>1) continue
    for(let j=0;j<r.h;j++) d.fill(0,(y+j)*pitch+start,(y+j)*pitch+u)
    return true
  }
  return false
}
export interface Cleanup { moved:boolean; tinted:boolean; caret:boolean; footprints:Box[] }
export function isolate(a:Uint32Array,b:Uint32Array,d:Uint8Array,w:number,h:number,
                        rows:Uint16Array,n:number,parts:Box[],low:number):Cleanup {
  const footprints:Box[]=[]
  const moved=n>=24 && n<=4096 && translation(a,b,d,w,h,rows,low,footprints)
  let tinted=false,examined=0,caret=false,lines=0
  if(!moved) for(const r of parts) {
    if(!caret && n<=2048 && r.w<=120 && r.h>=12 && r.h<=40 && ++lines<=8)
      caret=insetCaret(b,d,w,h,r,low)
    if(caret) break
    if(r.w<24 || r.w>320 || r.h<7 || r.h>80 || r.w<1.6*r.h || r.w*r.h>n*2) continue
    if(++examined>4) break
    if(separateTint(a,b,d,w,r,low)) tinted=true
  }
  return {moved,tinted,caret,footprints}
}
