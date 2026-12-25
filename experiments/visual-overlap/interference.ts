import {channel,distance,profile,span,tone,type Patch} from './patch.ts'
import type {Box} from '../visual-local/task.ts'

// Do not demand a perfectly flat, full-height column: fractional coverage
// at the top and bottom and a textured background both violate that test.
// A protrusion must be narrow at BOTH ends and distinct from the other
// strokes. Keep its intersection with the text, trim the two tips only.
// Spatial hints disable the unaided stem veto. The mixed stroke test
// below can still trim tips outside independently supported text.
export function trimCaret(p:Patch,allowStem=true) {
  const {w,h,b,d}=p
  if(h<9||h>56) return false
  const {rows,cols}=profile(p,9)
  const all=span(cols,2),tall=span(rows,1)
  if(tall.length<9) return false
  if(all.length>=8&&barGroup(p))return false
  if(all.length<=5 && tall.length>=3*all.length) {
    if(all.length===0||!allowStem) return false
    d.fill(0)
    return true
  }
  if(allowStem&&fringedStem(p,all,tall))return true
  const body=span(rows,6)
  if(body.length<4||body.start-tall.start<2||tall.end-body.end<2) return false
  const bars=span(cols,Math.ceil(tall.length*.78))
  if(!bars.length || bars.length>5 || bars.start<all.start+3 || bars.end>all.end-3) return false
  let pin=-1,best=Infinity
  for(let u=bars.start;u<bars.end;u++) {
    let err=0,n=0
    const ref=b[(tall.start+1)*w+u]
    for(let y=tall.start+1;y<tall.end-1;y++) {
      const i=y*w+u
      if(d[i]>=9)n++
      err+=Math.min(32,distance(ref,b[i]))
    }
    if(n>=.7*tall.length && err<best) {pin=u;best=err}
  }
  if(pin<0 || best>tall.length*9) return false
  const ref=b[(tall.start+1)*w+pin]
  let left=0,right=0,other=0,same=0
  for(let y=0,i=0;y<h;y++) for(let x=0;x<w;x++,i++) {
    if(d[i]<9||x>=bars.start-1&&x<=bars.end) continue
    if(y<body.start || y>=body.end) {other++;continue}
    if(distance(ref,b[i])<=12) {same++;continue}
    if(x<bars.start) left++
    else right++
  }
  if(Math.min(left,right)<6 || other>2 || same>left+right) return false
  d.fill(0,0,body.start*w)
  d.fill(0,body.end*w)
  return true
}

// Equalizer-like controls have a high central bar that is part of the
// icon. Threshold relative to the strongest stroke, so faint resampling
// fringes do not connect neighboring bars. Require regularly spaced,
// centered and filled siblings with a common contrast direction.
export function barGroup(p:Patch):Box|false {
  const {a,b,w,h,d}=p
  if(h<9 || h>56 || w<8 || w>84 || w>2.5*h)return false
  let peak=0
  for(const v of d)if(v>peak)peak=v
  if(peak<32)return false
  const level=peak*.55
  const {cols,rows}=profile(p,level)
  // Ignore edge columns supported by only the top or bottom fringe.
  for(let x=0;x<w;x++)if(cols[x]<3)cols[x]=0
  const bars=[]
  for(let i=0;i<w;) {
    if(!cols[i]){i++;continue}
    const start=i++
    while(cols[i])i++
    if(i-start>6)return false
    let top=h,end=0,n=0,contrast=0,max=0,red=0,blue=0
    for(let x=start;x<i;x++)for(let y=0,j=x;y<h;y++,j+=w) {
      if(d[j]<level)continue
      top=Math.min(top,y);end=Math.max(end,y+1)
      contrast+=tone(b[j])-tone(a[j]);n++
      // Compare normalized chroma at the strongest sample. The body of
      // a colored label may cross a neutral caret of the same polarity.
      if(d[j]>max) {
        max=d[j]
        const green=channel(b[j],8)-channel(a[j],8)
        red=(channel(b[j],16)-channel(a[j],16)-green)/max
        blue=(channel(b[j],0)-channel(a[j],0)-green)/max
      }
    }
    if(end-top<4 || n<(i-start)*(end-top)*.78)return false
    bars.push({x:(start+i)/2,y:(top+end)/2,h:end-top,delta:contrast/n,red,blue})
  }
  if(bars.length<3 || bars.length%2===0)return false
  const first=bars[0],last=bars[bars.length-1],mid=bars[bars.length>>1]
  const step=(last.x-first.x)/(bars.length-1)
  const coherent=mid.h>=h*.76 && mid.h>=first.h*1.5 && bars.every((bar,i)=>
    Math.abs(bar.x-first.x-i*step)<=1 && Math.abs(bar.y-mid.y)<=1.5 &&
    Math.max(Math.abs(bar.red-mid.red),Math.abs(bar.blue-mid.blue))<=.18 &&
    (bar===mid||Math.abs(bar.h-first.h)<=1) && bar.delta*mid.delta>0 &&
    Math.abs(bar.delta-mid.delta)<=peak*.36)
  if(!coherent)return false
  const x=span(cols,1),y=span(rows,1)
  return {x:p.x+x.start,y:p.y+y.start,w:x.length,h:y.length}
}

// Find a disappearing high-contrast shape AND a new set of sharp edges
// outside it. Match structure, not exact RGB samples at an integer shift.
// Only retire an isolated old footprint. The destination may share pixels
// with a glyph, so collect evidence there on the next distinct source.
export type Trail={points:number[];x:number;y:number;w:number;h:number}
export function retireDeparture(p:Patch):Trail|false {
  const {w,h,d,a,b}=p
  if(w<6||h<6||w>240||h>96) return false
  const {rows,cols,count}=profile(p,9)
  if(count<35||count>5500) return false
  const edges=new Uint16Array(h)
  let edgeRows=0
  for(let y=0;y<h;y++) for(let j=y*w+1;j<(y+1)*w;j++) {
    if(Math.max(d[j],d[j-1])<9) continue
    if(Math.abs(tone(b[j])-tone(b[j-1]))>=54 && Math.abs(tone(a[j])-tone(a[j-1]))<36) {
      if(!edges[y]++)edgeRows++
    }
  }
  if(edgeRows<4) return false
  for(const axis of [cols,rows]) {
    for(let start=0;start<axis.length;) {
      if(!axis[start]) {start++;continue}
      const lo=start++
      while(start<axis.length && axis[start])start++
      if(start-lo<4||start-lo>36 || lo===0&&start===axis.length) continue
      const x0=axis===cols?lo:0,x1=axis===cols?start:w
      const y0=axis===rows?lo:0,y1=axis===rows?start:h
      let l=w,r=-1,t=h,f=-1,n=0,sharp=0,rest=0,support=0,low=255,high=0,inside=0
      for(let y=y0;y<y1;y++) {
        let oldEdge=false
        for(let x=x0,i=y*w+x;x<x1;x++,i++) {
          if(d[i]<9)continue
          n++
          l=Math.min(l,x);r=Math.max(r,x);t=Math.min(t,y);f=y
          const v=tone(a[i])
          low=Math.min(low,v);high=Math.max(high,v)
          if(x>0 && Math.abs(v-tone(a[i-1]))>=54) {sharp++;oldEdge=true}
          if(x>0 && Math.abs(tone(b[i])-tone(b[i-1]))>=54) rest++
        }
        if(oldEdge)support++
      }
      const width=r-l+1,height=f-t+1
      // When a caret disappears during pointer motion its cubic halo
      // may have sharp edges too. Continue looking for the departing
      // pointer instead of consuming the first tall, filled strip.
      if(width<=9 && height>=width*3 && n>=.68*width*height)continue
      if(n<20||count-n<18||width<4||width>34||height<7||height>36||width>height*1.6||
         width>=23&&height<width*1.15||
         high-low<100||support<4||sharp<Math.max(7,n*.11)||rest>sharp*.65) continue
      for(let y=t;y<=f;y++) if(edges[y]) {
        let elsewhere=false
        for(let u=1;u<w;u++) {
          if(u>=l&&u<=r+1)continue
          const i=y*w+u
          if(Math.max(d[i],d[i-1])>=9&&Math.abs(tone(b[i])-tone(b[i-1]))>=54 &&
             Math.abs(tone(a[i])-tone(a[i-1]))<36) {elsewhere=true;break}
        }
        if(!elsewhere)inside++
      }
      if(edgeRows-inside<4)continue
      const points=[]
      for(let y=t;y<=f;y++)for(let x=l,i=y*w+x;x<=r;x++,i++) {
        if(d[i]>=9) points.push(i)
        d[i]=0
      }
      return {x:l,y:t,w:width,h:height,points}
    }
  }
  return false
}

// A pointer need not move again after crossing the label. Search only
// within the changed support for an equivalent, anti-aliased footprint.
// A masked normalized correlation is insensitive to local gain/offset.
// Limit both hypothesis count and sampled support. Ambiguous peaks mean
// there is no reliable way to separate the still pointer.
export function removeStopped(p:Patch,trail:Trail) {
  const {w,h,a,b,d}=p
  const {points,x,y}=trail
  const step=Math.ceil(points.length/96)
  const selected=points.filter((_,i)=>i%step===0)
  const n=selected.length
  const origin=y*w+x
  const values=selected.map(i=>tone(a[i])),mean=values.reduce((n,x)=>n+x,0)/n
  const weights=values.map(x=>x-mean),energy=weights.reduce((n,v)=>n+v*v,0)
  if(energy<18**2*n)return false
  const {rows,cols}=profile(p,9),u=span(cols,1),v=span(rows,1)
  if(u.length<trail.w-3||v.length<trail.h-3)return false
  const left=Math.max(-2,u.start-2),right=Math.min(w-trail.w+2,u.end-trail.w+2)
  const top=Math.max(-2,v.start-2),bottom=Math.min(h-trail.h+2,v.end-trail.h+2)
  if((bottom-top+1)*(right-left+1)*n>480000)return false
  const scores:number[]=[]
  let best=0,bx=0,by=0
  for(let j=top;j<=bottom;j++) for(let i=left;i<=right;i++) {
    if(Math.abs(i-x)<trail.w*.6&&Math.abs(j-y)<trail.h*.6)continue
    const shift=j*w+i-origin
    let sum=0,square=0,product=0,supported=0
    for(let k=0;k<n;k++) {
      const idx=selected[k],q=idx+shift
      const u=idx%w+i-x
      const visible=u>=0&&u<w&&q>=0&&q<b.length
      if(visible&&d[q]>=9)supported++
      const z=visible?tone(b[q]):mean
      sum+=z;square+=z*z;product+=z*weights[k]
    }
    const spread=square-sum*sum/n
    if(supported<.5*n||spread<.16*energy)continue
    const value=product/Math.sqrt(energy*spread)
    if(value<.30)continue
    scores.push(i,j,value)
    if(value>best) {bx=i;by=j;best=value}
  }
  if(best<.48)return false
  for(let k=0;k<scores.length;k+=3)
    if(scores[k+2]>best-.065 && (Math.abs(scores[k]-bx)>2||Math.abs(scores[k+1]-by)>2))return false
  // One pixel around the measured shape covers possible phase shifts.
  // Never blank its entire rectangular extent or fill in hidden ink.
  for(const index of points) {
    const u=index%w+bx-x,v=Math.floor(index/w)+by-y
    for(let j=Math.max(0,v-1);j<=Math.min(h-1,v+1);j++)
      if(u>=-1&&u<=w)d.fill(0,j*w+Math.max(0,u-1),j*w+Math.min(w,u+2))
  }
  return true
}

// I-beam cursor: an entering and leaving stem with corresponding flared
// ends have opposite polarity. Only strip their two footprints. Re-evaluate
// the rest of the patch, including simultaneous typing, on its own merits.
function stem(p:Patch,sign:number) {
  const cols=new Uint16Array(p.w)
  for(let y=0,k=0;y<p.h;y++)for(let x=0;x<p.w;x++,k++)
    if(p.d[k]>=44&&(tone(p.b[k])-tone(p.a[k]))*sign>=44)cols[x]++
  let best
  for(let x=0;x<p.w;) {
    if(!cols[x]) {x++;continue}
    const start=x
    while(x<p.w&&cols[x])x++
    if(x-start>16||x-start<4)continue
    const s=profileStem(p,sign,start,x)
    if(s&&(!best||s.n>best.n))best=s
  }
  return best
}

function profileStem(p:Patch,sign:number,x0:number,x1:number) {
  const {w,h}=p
  const lo=new Uint16Array(h).fill(w),hi=new Uint16Array(h)
  let top=h,bot=-1,n=0
  for(let y=0;y<h;y++)for(let x=x0,k=y*w+x;x<x1;x++,k++) {
    if(p.d[k]<44 || (tone(p.b[k])-tone(p.a[k]))*sign<44)continue
    n++
    if(top>y)top=y
    bot=y
    if(x<lo[y])lo[y]=x
    hi[y]=x+1
  }
  const height=bot-top+1
  if(n<22||height<10||height>36)return
  const cap=Math.ceil(.28*height)
  let left=w,right=0,upper=0,lower=0,middle=0,bars=0
  for(let y=top;y<=bot;y++) {
    const span=hi[y]-lo[y]
    if(span<=0)continue
    left=Math.min(left,lo[y]);right=Math.max(right,hi[y])
    if(y<top+cap)upper=Math.max(upper,span)
    else if(y>bot-cap)lower=Math.max(lower,span)
    else {middle+=span;bars++}
  }
  const width=right-left
  if(width>16||width<4||width*1.45>height||bars<height*.33||
     Math.min(upper,lower)<Math.max(width*.68,middle/bars*1.28))return
  return {left,right,top,bot,width,height,n}
}

export function trimBeam(p:Patch,current?:Box) {
  if(p.w<9||p.h<10||p.h>52)return false
  if(p.w>180&&span(profile(p,9).cols,1).length>180)return false
  const a=stem(p,-1)
  if(!a)return false
  const b=stem(p,1)
  if(!b||Math.abs(a.left-b.left)<Math.min(a.width,b.width)*.7||
     Math.min(a.n,b.n)<Math.max(a.n,b.n)*.52||Math.abs(a.height-b.height)>3||
     Math.abs(a.width-b.width)>3)return false
  // A disjoint control that already won the original ranking is still
  // valid. Do not replace it just because an I-beam moved elsewhere.
  const separate=current&&[a,b].every(r=>p.x+r.right<=current.x||p.x+r.left>=current.x+current.w||
     p.y+r.bot<current.y||p.y+r.top>=current.y+current.h)
  for(const r of [a,b])for(let y=Math.max(0,r.top-1);y<=Math.min(p.h-1,r.bot+1);y++)
    p.d.fill(0,y*p.w+Math.max(0,r.left-1),y*p.w+Math.min(p.w,r.right+1))
  return separate?'separate':'trimmed'
}

// A sharp stem may acquire a one- or two-pixel halo on either side
// under cubic interpolation. Require a tall, neutral, nearly continuous
// core. Reject a second stroke, a colored edge or a filled wide bar.
// Only the two tips outside a mixed glyph may be erased.
function fringedStem(p:Patch,full:ReturnType<typeof span>,tall:ReturnType<typeof span>) {
  if(tall.length<13||full.length<6)return false
  const {a,b,d,w,h}=p
  let peak=0
  for(let i=0;i<d.length;i++)if(d[i]>peak)peak=d[i]
  if(peak<64)return false
  const floor=Math.max(24,Math.round(peak*.26))
  const {rows,cols}=profile(p,floor)
  const height=span(rows,1)
  if(height.length<tall.length-4)return false
  const axis=span(cols,Math.ceil(.72*height.length))
  if(!axis.length||axis.length>5||height.length<4*axis.length)return false
  let center=axis.start,energy=0
  for(let x=axis.start;x<axis.end;x++) {
    let power=0
    for(let i=height.start*w+x;i<height.end*w;i+=w)power+=d[i]*d[i]
    if(power>energy) {energy=power;center=x}
  }
  if(cols[center]<height.length*.9)return false
  // Test the image carrying the stem. With a dark stroke on light grey
  // the brighter of the two samples would select the background. Use
  // contrast against the flanks independently for entry and departure.
  const lo=Math.max(0,axis.start-2),hi=Math.min(w-1,axis.end+1)
  const edge=(image:Uint32Array,offset:number)=>{
    const c=image[offset+center]
    return distance(c,image[offset+lo])+distance(c,image[offset+hi])
  }
  let start=h,end=0,high=0,low=0
  for(let v=height.start;v<height.end;v++) {
    const k=v*w+center
    if(d[k]>=floor) {
      const signal=tone(b[k])-tone(a[k])
      const pixel=edge(a,v*w)>edge(b,v*w)?a[k]:b[k]
      if(distance(pixel,tone(pixel)*0x10101)<16) {
        if(signal>=floor)high++
        if(signal<=-floor)low++
      }
    }
    for(let x=0;x<w;x++) {
      if(x>=axis.start&&x<axis.end||d[v*w+x]<floor)continue
      start=Math.min(start,v);end=v+1
    }
  }
  if(Math.max(high,low)<height.length*.83)return false
  const left=axis.start-2,right=axis.end+2
  if(!end) {
    if(full.start<left||full.end>right)return false
    d.fill(0)
    return true
  }
  if(end-start<5||start-height.start<3||height.end-end<3)return false
  // A diagonal icon can taper at both ends and look tall. Require
  // approximately constant coverage across both exposed stem tips.
  const solid=(top:number,bottom:number)=>{
    let support=0
    for(let v=top;v<bottom;v++)for(let u=axis.start;u<axis.end;u++)
      if(d[v*w+u]>=floor)support++
    return support>=.8*axis.length*(bottom-top)
  }
  if(!solid(height.start,start)||!solid(end,height.end))return false
  let west=0,east=0
  for(let y=0,i=0;y<h;y++)for(let x=0;x<w;x++,i++) {
    if(d[i]<9||x>=left&&x<right)continue
    if(y<start-2||y>end+1)return false
    if(x<left)west++
    else east++
  }
  if(Math.min(west,east)<12)return false
  d.fill(0,0,(start-1)*w)
  d.fill(0,(end+1)*w)
  return true
}
