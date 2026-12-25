import {affinity,area,type Box,type Focus,type Shape} from '../visual-local/task.ts'
import {distance,profile,span,tone,type Patch} from './patch.ts'
import {barGroup,removeStopped,type Trail} from './interference.ts'

export interface Layer {
  tinted:boolean
  pointer:Trail|false
  caret:boolean
}

// An occluded diagonal may taper to a single sample near its end. Extend
// by at most two connected rows, never across a blank row or wide gap.
function tip(p:Patch,row:number,toward:number) {
  for(let x=0,k=row*p.w;x<p.w;x++,k++) {
    if(p.d[k]<9)continue
    const j=k+toward*p.w
    if(p.d[j]>=9||x>0&&p.d[j-1]>=9||x+1<p.w&&p.d[j+1]>=9)return true
  }
  return false
}

export function ink(p:Patch,lens:Focus,layer:Layer) {
  const found=classify(p,lens,layer)
  if(found || !lens.icon || lens.motion || lens.subjects.length ||
     layer.pointer || layer.caret || layer.tinted)return found
  const box=barGroup(p)
  if(box)return {box,shape:'icon' as const,cohesive:true}
}

// Columns with measured occluder support can interrupt an otherwise
// continuous word. Never count these as strokes or extend the box.
function classify(p:Patch,lens:Focus,layer:Layer,occluded?:Uint8Array) {
  const {a,b,d,w,h}=p
  const {rows,cols,count}=profile(p,9)
  if(count<18) return
  const x=span(cols,2),y=span(rows,2)
  if(x.length<5||y.length<4||x.length>166||y.length>84) return
  if(layer.pointer&&x.length<=36&&y.length<=36)for(let i=0;i<2;i++) {
    if(y.start&&tip(p,y.start-1,1))y.start--
    if(y.end<h&&tip(p,y.end,-1))y.end++
  }
  const box={x:p.x+x.start,y:p.y+y.start,w:x.length,h:y.end-y.start}
  const ratio=box.w/box.h
  let n=0,strong=0,sum=0,up=0,down=0,runs=0,occupied=0,solid=0,peak=0
  let enter=0,leave=0,bright=0,dark=0
  let longest=0,gap=0
  const levels=new Uint16Array(32)
  for(let j=y.start;j<y.end;j++) {
    let line=0
    for(let u=x.start,i=j*w+u;u<x.end;u++,i++) {
      if(d[i]<9) continue
      if(u===x.start||d[i-1]<9) runs++
      line++;n++;sum+=d[i]
      if(d[i]>=24) strong++
      const v=tone(b[i]),sign=v-tone(a[i])
      if(sign>7) {up++;bright+=sign}
      if(sign< -7) {down++;dark-=sign}
      if(u>0&&layer.tinted&&box.w<=32&&box.h<=36) {
        const before=Math.abs(tone(a[i])-tone(a[i-1]))>=32
        const after=Math.abs(v-tone(b[i-1]))>=32
        if(before&&!after)leave++
        if(!before&&after)enter++
      }
      levels[v>>3]++
    }
    if(line>=box.w*.83)solid++
    if(line>=2)occupied++
  }
  for(let j=x.start;j<x.end;j++) {
    if(cols[j]||occluded?.[j])gap=0
    else longest=Math.max(longest,++gap)
  }
  for(let i=1;i<31;i++)peak=Math.max(peak,levels[i-1]+levels[i]+levels[i+1])
  const density=n/area(box)
  if(n<18||n<count*.78||density<.09||occupied<box.h*.52||longest>box.w*.32) return
  const overlay=layer.tinted||layer.caret||layer.pointer
  if(Math.min(enter,leave)>.1*n&&enter+leave>.40*n&&Math.min(up,down)>.21*n)return
  // A cubic filter can produce many small opposite-polarity samples
  // around sharp strokes. Accept a consistent high-contrast change only
  // when this minority has very little weight in the luminance residual.
  const halo=strong>=n*.42&&n>=60&&peak>=n*.2&&Math.max(bright,dark)>=42*n&&
    Math.min(bright,dark)<.05*(bright+dark)
  const coherent=peak>=.47*n || Math.min(up,down)<n*.09 || halo || !!occluded
  // Stroke spacing and aspect ratios, not a hard 32 px icon boundary.
  // Never join disconnected changes across a large empty span.
  const text=ratio>=1.9&&box.w>=17&&box.h<=42&&runs>=2.15*box.h&&density<=.93
  const icon=ratio>=.42&&ratio<=1.9&&box.w<=84&&box.h>=6
  const button=box.w>=16&&box.h>=10&&ratio>=.55&&ratio<=3.5&&density>=.18
  const shape:Shape=lens.text && text?'text':lens.icon&&icon?'icon':
    lens.surface&&button?'surface':text?'text':icon?'icon':'surface'
  const {weight,protect}=affinity(lens,box,shape)
  if(!weight && (lens.subjects.length||lens.motion))return
  const relevant=weight || lens.text&&text || lens.icon&&icon || lens.surface&&button
  // A low-contrast glyph can lose most of its signal twice (tint, then
  // resampling). Recover only repeated, coherent strokes above the floor.
  const faded=layer.tinted&&text&&n>=36&&peak>=n*.70&&runs>=box.h*3
  if(!relevant || !coherent || sum<(faded?12:14)*n || n<25&&!protect) return
  if(!overlay) {
    // Ordinary controls stay on the existing path. Only rescue convincing
    // missed strokes or low-contrast silhouettes after a stability check.
    if(!weight && !text && (box.w<22||box.h<17 || density>.91 || solid>.90*box.h)) return
    if(!weight && (n<40||!halo&&peak<n*.38||strong<.04*n&&sum<15*n)) return
    if(!weight && !text && !lens.icon && !lens.surface)return
  }
  // A small hard patch in the middle of a larger soft glyph can win the
  // old ranking. Prefer a *confirmed* full extent only when one ink tone
  // explains most support, including pixels well outside that fragment.
  const cohesive=peak>=.68*n&&n>=180&&box.w>=25&&box.h>=18&&density<.85
  return {box,shape,cohesive}
}

// Use only the support visible on both observations, never extrapolate
// under an opaque cursor. A persistent ghost of the OLD pointer cannot
// qualify: its footprint was removed before the probe was retained.
export function retained(p:Patch,now:Uint32Array,pitch:number,layer:Layer) {
  let changed=0,still=0,outside=0
  for(let v=0,k=0;v<p.h;v++) for(let u=0,i=(p.y+v)*pitch+p.x;u<p.w;u++,i++,k++) {
    const next=now[i],shift=distance(p.b[k],next)
    if(p.d[k]<9) {
      if(shift>=15)outside++
      continue
    }
    changed++
    if(shift<=Math.max(5,p.d[k]*.18))still++
    else p.d[k]=0
  }
  if(layer.pointer) {
    if(changed-still<8)return removeStopped(p,layer.pointer)
    return still>=Math.max(18,changed*.14)
  }
  return still>=changed*.82 && outside<Math.max(8,changed*.16)
}

// Revisit only the co-visible mask remaining after a pointer has been
// removed. Its outline can cut through the caret. Estimate the shaft
// on the original transition, but never restore masked pixels as ink.
export function crossedText(p:Patch,lens:Focus,layer:Layer) {
  if(!layer.pointer || !lens.text || lens.subjects.length || lens.motion || p.h>64)return
  const {a,b,d,w,h}=p
  const line=span(profile(p,9).cols,2)
  if(line.length<17 || line.length>166 || h<12)return
  const strength=new Uint16Array(w)
  const core=(k:number)=>{
    const value=tone(b[k])
    if(distance(b[k],value*0x10101)>18)return 0
    const delta=value-tone(a[k])
    return delta>=40?1:delta<=-40?-1:0
  }
  let pin=-1,best=0,direction=0
  for(let x=line.start+4;x<line.end-4;x++) {
    let score=0
    for(let k=x;k<d.length;k+=w)score+=core(k)
    strength[x]=Math.abs(score)
    if(strength[x]>best){pin=x;best=strength[x];direction=Math.sign(score)}
  }
  if(best<10)return
  let start=0,end=h
  while(start<h&&core(start*w+pin)!==direction)start++
  while(end>start&&core((end-1)*w+pin)!==direction)end--
  const length=end-start
  const stem=span(strength,Math.ceil(length*.68))
  if(length<12 || !stem.length || stem.length>6 || stem.length*4>length)return
  const left=stem.start-2,right=stem.end+2
  const body=new Uint16Array(h)
  for(let y=0,k=0;y<h;y++)for(let x=0;x<w;x++,k++)
    if(d[k]>=9 && (x<left||x>=right))body[y]++
  const band=span(body,3)
  if(band.length<4 || band.start<start+3 || band.end>end-3)return
  for(const [top,bottom] of [[start,band.start],[band.end,end]]) {
    let support=0,other=0
    for(let y=top;y<bottom;y++) {
      support+=core(y*w+pin)
      other+=body[y]
    }
    if(support*direction<(bottom-top)*.6 || other>3)return
  }
  let west=0,east=0
  for(let y=band.start;y<band.end;y++)for(let x=0;x<w;x++) {
    if(d[y*w+x]<9)continue
    if(x<left)west++
    if(x>=right)east++
  }
  if(Math.min(west,east)<14)return
  const mask=d.slice()
  mask.fill(0,0,band.start*w)
  mask.fill(0,band.end*w)
  for(let y=band.start;y<band.end;y++)mask.fill(0,y*w+left,y*w+right)
  const candidate=ink({...p,d:mask},lens,layer)
  if(candidate?.shape==='text')return candidate
  // A broad tint could account for changes inside an otherwise empty
  // gap. Do not use it as evidence that the pointer filled that gap.
  if(layer.tinted)return
  const covered=alignment(p,mask,band,left,right,layer.pointer)
  if(!covered)return
  const split=classify({...p,d:mask},lens,layer,covered)
  if(split?.shape==='text')return split
}

// Check the two visible flanks independently. Both must occupy the
// same rows, contain strong strokes of the same polarity, and remain
// separated by no more than the measured pointer, caret and their rims.
// Weak sign reversals close to a sharp stroke are common after resampling.
function alignment(p:Patch,visible:Uint8Array,band:ReturnType<typeof span>,
                   left:number,right:number,trail:Trail) {
  const {a,b,w}=p
  const covered=new Uint8Array(w)
  let first=w,last=-1,west=-1,east=w,aligned=0
  let n=0,lp=0,ln=0,rp=0,rn=0,light=0,dark=0
  for(let y=band.start;y<band.end;y++) {
    let l=0,r=0
    for(let x=0,k=y*w;x<w;x++,k++) {
      if(visible[k]<9) {
        if(distance(a[k],b[k])>=24)covered[x]++
        continue
      }
      const delta=tone(b[k])-tone(a[k])
      if(delta>0)light+=delta
      else dark-=delta
      n++
      if(x<left) {
        first=Math.min(first,x);west=Math.max(west,x)
        if(delta>=32){l++;lp++}
        if(delta<=-32){l++;ln++}
      } else {
        last=Math.max(last,x);east=Math.min(east,x)
        if(delta>=32){r++;rp++}
        if(delta<=-32){r++;rn++}
      }
    }
    if(l>=2&&r>=2)aligned++
  }
  const gap=east-west-1
  if(gap>(last-first+1)*.5 || gap>trail.w+right-left || aligned<band.length*.5)return
  const rising=light>dark
  const strong=rising?lp+rp:ln+rn,opposite=rising?ln+rn:lp+rp
  if(Math.max(light,dark)<n*36 || Math.min(light,dark)>.09*(light+dark) ||
     strong<n*.35 || opposite>.04*strong || (rising?Math.min(lp,rp):Math.min(ln,rn))<8)return
  let explained=0
  for(let x=0;x<w;x++) {
    if(x<=west || x>=east || covered[x]<2)covered[x]=0
    else explained++
  }
  if(explained>=gap*.5)return covered
}
