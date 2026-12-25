import {channel,tone,type Patch} from './patch.ts'

// When a pointer enters/leaves the captured area, only ONE footprint may
// be available. Look for a straight shank and a filled widening diagonal,
// then a narrower tail. Accept a cut-off tip only at the frame boundary.
// Two matched heads also explain a short hop without a blank column.
type Head={x:number;y:number;w:number;h:number}
function head(p:Patch,image:Uint32Array,invert:boolean):Head|undefined {
  const {w,h,d}=p
  let x=-1,y=-1,best=0,steps=0,rows=0,narrow=0,filled=0,total=0
  for(let v=0,k=0;v<h;v++) {
    let l=w,r=-1,n=0
    for(let u=0;u<w;u++,k++) {
      if(d[k]<9)continue
      const value=image[k],t=tone(value)
      if((invert?255-t:t)<186)continue
      if(Math.abs(channel(value,0)-channel(value,16))>32)continue
      if(u<l)l=u
      r=u;n++
    }
    if(!n)continue
    if(y<0) {
      if(n>3)return
      x=l;y=v
    }
    const width=r-l+1
    if(width>22)return
    if(width>=best&&narrow===0) {
      if(Math.abs(x-l)>1 || width>v-y+3) return
      if(width>best)steps++
      best=width;rows=v-y+1
      filled+=n;total+=width
    } else {
      if(width>best+1||l<x-1||r>x+best+1)return
      if(width<=best*.75)narrow++
    }
  }
  if(best<5||steps<4||steps<best*.58||rows<5||rows>1.55*best||filled<total*.86)return
  return {x,y,w:best,h:rows}
}

function explained(p:Patch,one:Head|undefined,two:Head|undefined,edge:boolean) {
  const first=one??two
  if(!first)return false
  if(one&&two) {
    const similar=Math.min(one.w,two.w)>=.65*Math.max(one.w,two.w)
    if(!similar||Math.abs(one.x-two.x)+Math.abs(one.y-two.y)<3)return false
  }
  const boxes=[one,two].filter((v):v is Head=>!!v).map(a=>{
    const pad=Math.ceil(a.w*.48)
    return {l:a.x-pad,r:a.x+a.w+pad,t:a.y-pad-1,b:a.y+a.h+Math.ceil(a.w*1.25)}
  })
  let n=0,other=0,trailing=0,dark=0,light=0
  for(let v=0,k=0;v<p.h;v++)for(let u=0;u<p.w;u++,k++) {
    if(p.d[k]<9)continue
    n++
    if(!boxes.some(q=>u>=q.l&&u<q.r&&v>=q.t&&v<q.b))other++
    if(v>=first.y+first.h+1&&u>first.x&&u<first.x+first.w)trailing++
    if(!one||!two) {
      const pixel=one?p.a[k]:p.b[k]
      if(tone(pixel)<94)dark++
      if(tone(pixel)>162)light++
    }
  }
  if(other>2||n<24||n>4*boxes.length*first.w**2)return false
  if(one&&two)return true
  const clipped=edge&&first.y+first.h>=p.h-1
  return Math.min(dark,light)>=4 && (clipped||trailing>=3&&p.h>=first.h*1.6)
}

export function arrowOnly(p:Patch,bottom:number) {
  if(p.w<5||p.h<7||p.h>60||p.w>192)return false
  const clipped=p.y+p.h===bottom
  for(const dark of [false,true]) {
    const old=head(p,p.a,dark),next=head(p,p.b,dark)
    if(explained(p,old,next,clipped))return true
  }
  return false
}
