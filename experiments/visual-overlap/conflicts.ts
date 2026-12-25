import {Segments,union} from '../visual-local/regions.ts'
import {type Cue,type Input} from '../visual-local/observer.ts'
import {area,intersection,type Box,type Focus} from '../visual-local/task.ts'
import {channel,distance,tone,span,profile,type Patch} from './patch.ts'

const excess=(v:number)=>Math.max(v&255,channel(v,8),channel(v,16))-Math.min(v&255,channel(v,8),channel(v,16))

// Resampling can turn the rim of a hover into disconnected "letters".
// Test the contour locally. A short fragment requires matching edge
// geometry rather than just a similarly colored repaint elsewhere.
export function chromaticRim(a:Uint32Array,b:Uint32Array,w:number,r:Box) {
  if(r.w<4*r.h||r.h<6||r.h>48||area(r)>24576)return false
  let n=0,edge=0,colored=0,rim=0,strong=0
  for(let v=0;v<r.h;v++) for(let x=0,i=(r.y+v)*w+r.x;x<r.w;x++,i++) {
    const diff=distance(a[i],b[i])
    if(diff<11)continue
    n++
    if(diff>76)strong++
    if(Math.abs(excess(a[i])-excess(b[i]))>=26)colored++
    if(x>0&&(Math.abs(tone(a[i])-tone(a[i-1]))>=32)!==(Math.abs(tone(b[i])-tone(b[i-1]))>=32)) edge++
    if(v<r.h*.26||v>=r.h*.74)rim++
  }
  if(n>48&&!edge&&!strong&&colored>=n*.7&&parallelEdges(a,b,w,r))return true
  return r.h>=7&&n>48&&n<area(r)*.55&&strong<n*.07&&edge<n*.025&&colored>=n*.42&&rim>n*.7
}

// When two positions overlap, the old and new footprints can form one
// component. Check for the exchange of both dark and light contours, or
// their disappearance over a uniform backdrop as the tip leaves a window.
// A new icon has no such departing contour on a plain background.
export function movingTip(p:Patch) {
  const {a,b,d,w,h}=p
  if(w<4||h<8||h>38||w>36||w>h*1.35)return false
  let up=0,down=0,arrive=0,depart=0,n=0,colored=0,low=255,high=0
  for(let v=0,i=0;v<h;v++)for(let u=0;u<w;u++,i++) {
    if(d[i]<11)continue
    n++
    if(Math.abs(excess(a[i])-excess(b[i]))>=28)colored++
    const old=tone(a[i]),next=tone(b[i])
    low=Math.min(low,old,next);high=Math.max(high,old,next)
    const delta=next-old
    if(delta>10)up++
    if(delta< -10)down++
    if(u===0)continue
    const had=Math.abs(tone(a[i])-tone(a[i-1]))>=32
    const has=Math.abs(tone(b[i])-tone(b[i-1]))>=32
    if(had&&!has)depart++
    if(!had&&has)arrive++
  }
  const leaves=w<=h&&h>=10&&depart>.50*n&&arrive<.08*n
  const shifts=Math.min(arrive,depart)>=.1*n&&arrive+depart>.43*n
  // A newly typed grey glyph with a shifting caret can exchange edges
  // too. Require a high-contrast outline before vetoing a small control.
  return high-low>=156&&n>=22&&n<area(p)*.84&&colored<.23*n&&Math.min(up,down)>.18*n&&(leaves||shifts)
}

// When text and icons compete on different parts of a window the old
// ranking can promote a tiny toolbar mark over a whole changed selection.
// Reuse the frozen segmenter's line/stack hypotheses, not a second stream.
// Require grouped ink, two aligned highlights or a genuine growing drag.
// Explicitly projected controls, large winners and scrolling take priority.
type Selection={cue:Cue;indices:number[];before:number[];lastTime:number}
export class TextReview {
  private active?:Selection
  private scanner?:Segments

  clear() {this.active=undefined;this.scanner=undefined}
  get pending(){return !!this.active}

  next(input:Input,a:Uint32Array,b:Uint32Array,held:boolean) {
    const mark=this.active
    if(!mark)return
    const {cue}=mark
    if(input.capturedMs-cue.sourceMs>140) {this.active=undefined;return}
    if(held)return
    let stable=0,distinct=0
    for(let j=0;j<mark.indices.length;j++) {
      const k=mark.indices[j]
      if(distance(mark.before[j],b[k])>=16)stable++
      if(distance(a[k],b[k])>=14)distinct++
    }
    const count=mark.indices.length
    // One extra distinct time is allowed for a selection growing around a
    // fixed edge. A source hold, a reversal or an unrelated pane cannot
    // extend the evidence interval.
    if(input.sourceMs===mark.lastTime)return
    if(stable>=count*.8&&distinct<count*.06&&mark.lastTime===cue.sourceMs&&
       input.capturedMs-cue.sourceMs<50) {mark.lastTime=input.sourceMs;return}
    this.active=undefined
    if(stable<count*.65)return
    const r=cue.bounds
    if(distinct>count*.08&&this.scanner) {
      const parts=this.scanner.analyse(a,b)
      if(this.scanner.limited||this.scanner.diffuse)return
      for(const s of parts) {
        if(s.density<.55||s.fraction<.55||s.w<r.w||s.balance>.2||s.h<r.h*.5||
          intersection(r,s)<area(r)*.36||Math.min(Math.abs(s.x-r.x),Math.abs(s.x+s.w-r.x-r.w))>2)continue
        const box=union(r,s)
        if(area(box)>area(r)*2.7||area(box)<area(r)*1.14)continue
        return Object.freeze({...cue,bounds:Object.freeze(box),through:input.slot,confirmed:true})
      }
      if(distinct>count*.28)return
    }
    return Object.freeze({...cue,confirmed:true})
  }

  start(lens:Focus,from:number,input:Input,a:Uint32Array,b:Uint32Array,current?:Cue) {
    // At reduced size a pair of aligned highlights can merge with both
    // row backgrounds. Only replace a panel-shaped winner if the task
    // does not seek panels and a stronger nested stack explains the rows.
    const panel=current?.shape==='panel'&&!lens.panel&&!lens.collection&&
      current.bounds.w>=current.bounds.h&&current.bounds.w<=180&&current.bounds.h<=84
    if(!lens.text||!lens.icon||lens.subjects.length||lens.motion||this.active||
       !panel && current && (current.bounds.w>24||current.bounds.h>24))return
    const s=this.scanner??=new Segments(lens.width,lens.height)
    const parts=s.analyse(a,b,[],[],lens,true)
    if(s.limited||s.diffuse||parts.length<3)return
    const choices=parts.filter(f=>{
      if(f.w>=256||f.h>=112||f.w<14||f.h<6||f.count<95||f.fraction<.22||
        current&&!panel&&area(f)<2*area(current.bounds))return false
      if(panel) {
        const r=current.bounds
        return f.origin==='stack'&&f.h>=24&&f.w>=14&&f.h>=f.w&&
          f.sat>.55&&f.fraction>.65&&f.density>.45&&f.balance>.34&&
          area(f)<.6*area(r)&&intersection(r,f)>.9*area(f)&&f.h>.75*r.h
      }
      if(f.origin==='strong'&&!current&&f.h>f.w*1.2&&f.h>=24&&f.fraction>=.3&&
        f.density>.4&&f.edge>f.count*.16&&f.balance>.18)return true
      if(f.origin==='stack')return f.w>=20&&f.h>=24&&f.sat>.38&&f.balance>.26&&f.density>.46
      if(f.origin!=='line')return false
      if(f.w>=f.h*2.4)return f.w>=36&&f.runs>=2.2&&f.density>=.12&&f.density<.80&&f.sat<.27&&f.balance<.35
      return f.h>=20&&f.h>f.w&&f.density>.4&&f.edge>f.count*.12&&f.balance>.18
    })
    const picked=choices.sort((r,t)=>t.count-r.count)[0]
    if(!picked)return
    const {x,y,w,h}=picked
    const {slot,sourceMs}=input
    const cue:Cue=Object.freeze({from,slot,sourceMs,shape:'text',bounds:Object.freeze({x,y,w,h}),confirmed:false})
    if(picked.origin==='stack'||w>=h)return cue
    const indices:number[]=[],before:number[]=[]
    const step=Math.max(1,Math.ceil(Math.sqrt(w*h/512)))
    for(let v=y;v<y+h;v+=step)for(let k=v*lens.width+x,end=k+w;k<end;k+=step) {
      if(distance(a[k],b[k])<22)continue
      indices.push(k);before.push(a[k])
    }
    if(indices.length>=24)this.active={cue,indices,before,lastTime:sourceMs}
  }
}

// A link hand can turn into a text cursor or arrow mid-hop. Exact
// templates cannot match those cases. For an already ambiguous, small
// proposal, look for two compact, opposite-polarity footprints in a
// bounded neighborhood. Keep separate foreground ink and colored edits.
export function exchangedPointer(a:Uint32Array,b:Uint32Array,w:number,r:Box) {
  if(r.w>64||r.h>36||area(r)<36)return false
  const left=Math.max(0,r.x-72),right=Math.min(w,r.x+r.w+72)
  const top=Math.max(0,r.y-28),bottom=Math.min(a.length/w,r.y+r.h+28)
  const empty=()=>({l:right,r:left,t:bottom,b:top,n:0,bright:0,dark:0,peak:0})
  const gain=empty(),loss=empty()
  let chromatic=0
  for(let y=top;y<bottom;y++)for(let x=left,k=y*w+x;x<right;x++,k++) {
    const diff=distance(a[k],b[k])
    if(diff<42)continue
    const before=tone(a[k]),after=tone(b[k]),d=after-before
    if(Math.abs(d)<42||Math.abs(excess(a[k])-excess(b[k]))>36) {
      if(++chromatic>4)return false
      continue
    }
    const f=d>0?gain:loss
    f.l=Math.min(f.l,x);f.r=Math.max(f.r,x+1)
    f.t=Math.min(f.t,y);f.b=y+1;f.n++
    if(f.r-f.l>20||f.b-f.t>26)return false
    f.peak=Math.max(f.peak,Math.abs(d))
    if(Math.max(before,after)>170)f.bright++
    if(Math.min(before,after)<85)f.dark++
  }
  if(Math.min(gain.n,loss.n)<.48*Math.max(gain.n,loss.n)||
     (Math.abs(gain.l-loss.l)<Math.min(gain.r-gain.l,loss.r-loss.l)*.7&&
      Math.abs(gain.t-loss.t)<Math.min(gain.b-gain.t,loss.b-loss.t)*.7))return false
  let touched=0
  for(const f of [gain,loss]) {
    const u=f.r-f.l,v=f.b-f.t
    if(f.n<24||u<5||v<6||u>v*1.6||f.peak<110||f.n<u*v*.25||f.n>u*v*.92)return false
    if(intersection(r,{x:f.l,y:f.t,w:u,h:v})>.6*u*v)touched++
  }
  if(!touched || (Math.min(gain.bright/gain.n,loss.bright/loss.n)<.3&&
      Math.min(gain.dark/gain.n,loss.dark/loss.n)<.6))return false
  // Small compressed halos are allowed. A separate run of real new
  // strokes above the old noise floor keeps the original proposal.
  let independent=0
  for(let y=r.y;y<r.y+r.h;y++)for(let x=r.x,k=y*w+x;x<r.x+r.w;x++,k++) {
    if(distance(a[k],b[k])<24)continue
    if([gain,loss].some(f=>x>=f.l-2&&x<f.r+2&&y>=f.t-2&&y<f.b+2))continue
    if(++independent>=18)return false
  }
  return true
}

// A very small pointer over an already ambiguous hover can be nearly
// monochrome. Require matching, translated tapered cores in BOTH images,
// a broad faint band and no independent high-contrast change. A triangle
// entering from outside the frame cannot satisfy this test.
function core(p:Patch,a:Uint32Array,b:Uint32Array,polarity:number) {
  const points:number[]=[]
  let x=p.w,right=0,y=p.h,bottom=0
  for(let v=0,k=0;v<p.h;v++)for(let u=0;u<p.w;u++,k++) {
    if(p.d[k]<32)continue
    const t=tone(a[k])
    if((t-128)*polarity> -16||(tone(b[k])-t)*polarity<32)continue
    points.push(k)
    x=Math.min(x,u);right=Math.max(right,u+1)
    y=Math.min(y,v);bottom=v+1
    if(right-x>12||bottom-y>18)return
  }
  const w=right-x,h=bottom-y
  if(w<3||h<5||h<w||h>w*2.6||points.length<9||points.length>w*h*.86)return
  const top=points.filter(i=>i<(y+1)*p.w)
  if(top.length>w*.6)return
  const middle=points.filter(i=>i>=(y+2)*p.w&&i<(bottom-1)*p.w)
  if(middle.length<(h-3)*w*.49)return
  return {x,y,w,h,points}
}

export function tintedMotion(p:Patch) {
  if(p.w<26||p.w>180||p.h<9||p.h>64)return false
  const {w,h,d}=p
  const band=span(profile(p,13).rows,Math.ceil(w*.68))
  if(band.length<6||w<band.length*2.5)return false
  for(const polarity of [1,-1]) {
    const a=core(p,p.a,p.b,polarity)
    if(!a)continue
    const b=core(p,p.b,p.a,polarity)
    if(!b||Math.abs(a.w-b.w)>2||Math.abs(a.h-b.h)>3||
       Math.abs(b.x-a.x)+Math.abs(b.y-a.y)<.65*Math.max(a.h,b.h))continue
    const target=new Set(b.points)
    const shift=(b.y-a.y)*w+b.x-a.x
    const shared=a.points.filter(i=>target.has(i+shift)).length
    if(shared<.56*Math.max(a.points.length,b.points.length))continue
    const inside=(x:number,y:number,r:Box)=>x>=r.x-2&&x<r.x+r.w+2&&y>=r.y-2&&y<r.y+r.h+2
    let extra=0,light=0,dim=0
    for(let y=0,k=0;y<h;y++)for(let x=0;x<w;x++,k++) {
      if(d[k]<13||inside(x,y,a)||inside(x,y,b))continue
      if(y<band.start-1||y>band.end||d[k]>52)extra++
      else if(tone(p.a[k])<tone(p.b[k]))light++
      else dim++
    }
    if(extra<=2&&Math.max(light,dim)>w*band.length*.56&&Math.min(light,dim)<(light+dim)*.12)return true
  }
  return false
}

// A split highlight may report only its lower edge. Require a second
// chromatic edge over the same horizontal extent and matching side rails.
// An isolated text underline, even a saturated one, is insufficient.
function parallelEdges(a:Uint32Array,b:Uint32Array,w:number,r:Box) {
  if(r.h>8||r.w<r.h*8)return false
  const tinted=(k:number)=>distance(a[k],b[k])>=14&&Math.abs(excess(a[k])-excess(b[k]))>=12
  const full=(y:number)=>{
    let n=0
    for(let x=0,k=y*w+r.x;x<r.w;x++,k++)if(tinted(k))n++
    return n>=r.w*.8
  }
  for(const dir of [1,-1]) {
    const start=dir===1?r.y:r.y+r.h-1
    if(!full(start)&&!full(start+dir))continue
    let joined=0
    for(let t=1;t<=36;t++) {
      const y=start+dir*t
      if(y<0||y>=a.length/w)break
      if(t>=r.h+2&&joined>=t*.55&&full(y))return true
      const i=y*w+r.x,j=i+r.w-1
      if((tinted(i)||tinted(i+1))&&(tinted(j)||tinted(j-1)))joined++
    }
  }
  return false
}
