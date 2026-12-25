import {distance,tone,type Patch} from '../visual-overlap/patch.ts'
import type {Box} from '../visual-local/task.ts'

const TTL=250
const MIN_HEIGHT=12,MAX_HEIGHT=56
const MAX_CORE=6,PAD=2,CAP=3
type Neighborhood=Box&{pixels:Uint32Array}
interface Stripe extends Box {
  pin:number
  top:number
  end:number
  before:Uint32Array
  entered:Uint32Array
  since:number
  pointer:boolean
  weak:boolean
  seenAgain:boolean
  rested:boolean
  shadow?:Neighborhood
}

function support(p:Patch,k:number) {
  const b=p.b[k],v=tone(b)
  if(p.d[k]<24 || distance(b,v*0x10101)>20)return 0
  const delta=v-tone(p.a[k])
  return v>=156&&delta>=24?1:v<=100&&delta<=-24?-1:0
}

// Only an arrival can establish a blink. Fit a neutral, nearly uniform
// shaft, allowing a glyph to have the same tone as its middle. Both
// tips have to be visible. Do not store the patch or the source buffer.
function arrival(p:Patch,since:number,image:Uint32Array,pitch:number):Stripe|undefined {
  const {x,y,w,h,a,b}=p
  if(h<MIN_HEIGHT||h>88||w>224||w*h>12288)return
  let pin=-1,top=0,end=0,best=0,sign=0
  for(let u=0;u<w;u++) {
    let first=h,last=-1,net=0
    for(let j=0,k=u;j<h;j++,k+=w) {
      const s=support(p,k)
      if(!s)continue
      if(first===h)first=j
      last=j
      net+=s
    }
    const length=last+1-first
    if(length<MIN_HEIGHT||length>MAX_HEIGHT||Math.abs(net)<6||length<=best)continue
    const dir=Math.sign(net)
    const ref=tone(b[(first+Math.floor(length/2))*w+u])
    let flat=0,upper=0,lower=0,visible=0
    for(let j=first,k=first*w+u;j<=last;j++,k+=w) {
      if(Math.abs(tone(b[k])-ref)>24)continue
      flat++
      if(p.d[k]>=12)visible++
      if(support(p,k)!==dir)continue
      if(j<first+5)upper++
      if(j>last-5)lower++
    }
    if(flat<.84*length||Math.min(upper,lower)<3||visible<length*.55)continue
    const score=.6*length+.2*Math.abs(net)+.2*visible
    if(score<=best)continue
    pin=u;top=first;end=last+1;best=score;sign=dir
  }
  if(pin<0)return
  const part=(u:number)=>{
    let n=0,upper=0,lower=0
    for(let v=top,k=top*w+u;v<end;v++,k+=w) {
      if((tone(b[k])-tone(a[k]))*sign<28)continue
      n++
      if(v<top+5)upper++
      if(v>=end-5)lower++
    }
    return n>=(end-top)*.52||Math.min(upper,lower)>=3
  }
  let left=pin,right=pin+1
  while(left>0 && part(left-1))left--
  while(right<w && part(right))right++
  if(right-left>MAX_CORE||(right-left)*3>end-top)return
  // A line vanishing into a neutral background has the same delta as
  // an arriving caret. It has no new, contrasting flanks. A solid
  // six-pixel rule has no faint outer coverage and is too wide.
  const west=x+left-1,east=x+right
  if(west<0||east>=pitch)return
  let both=0,solid=0,topEdge=0,bottomEdge=0
  for(let v=top;v<end;v++) {
    const i=(y+v)*pitch
    const center=tone(image[i+x+pin])
    // The first neighbor may itself be an antialiased edge.
    const contrast=(u:number)=>(center-tone(image[i+u]))*sign
    const l=Math.max(contrast(west),contrast(Math.max(0,west-1)))
    const r=Math.max(contrast(east),contrast(Math.min(pitch-1,east+1)))
    if(Math.min(l,r)>=20) {
      both++
      if(v<top+5)topEdge++
      if(v>=end-5)bottomEdge++
    }
    if(right-left===MAX_CORE&&Math.max(Math.abs(center-tone(image[i+x+left])),
      Math.abs(center-tone(image[i+x+right-1])))<12)solid++
  }
  if((both<(end-top)*.35 && Math.min(topEdge,bottomEdge)<2) || solid>(end-top)*.65)return
  left=Math.max(0,left-PAD);right=Math.min(w,right+PAD)
  const start=Math.max(0,top-CAP),stop=Math.min(h,end+CAP)
  return capture(p,since,pin,left,right,top,end,start,stop,false)
}

function capture(p:Patch,since:number,pin:number,left:number,right:number,top:number,end:number,
                 start:number,stop:number,weak:boolean):Stripe {
  const w=right-left,h=stop-start
  const before=new Uint32Array(w*h),entered=new Uint32Array(w*h)
  for(let v=start,k=0;v<stop;v++,k+=w) {
    const i=v*p.w+left
    before.set(p.a.subarray(i,i+w),k)
    entered.set(p.b.subarray(i,i+w),k)
  }
  return {x:p.x+left,y:p.y+start,w,h,pin:pin-left,top:top-start,end:end-start,
    before,entered,since,pointer:false,seenAgain:false,rested:false,weak}
}

// On reduction the two edge samples of a one-pixel stroke can be
// translucent at every row. Record it for a full return test only.
// Never veto its arrival or subtract a partial return.
function faint(p:Patch,since:number,image:Uint32Array,pitch:number):Stripe|undefined {
  const {w,h,d,a,b}=p
  if(h<16||h>MAX_HEIGHT||w>160||w<2)return
  let best=0,pin=-1
  for(let x=0;x<w;x++) {
    const middle=tone(b[Math.floor(h/2)*w+x])
    let up=0,down=0,net=0,gray=0,flat=0
    for(let y=0,k=x;y<h;y++,k+=w){
      if(d[k]<12)continue
      const v=tone(b[k])
      if(distance(b[k],v*0x10101)<=25)gray++
      if(Math.abs(v-middle)<=30)flat++
      if(y<5)up++
      if(y>=h-5)down++
      const change=v-tone(a[k])
      if(Math.abs(change)<7)continue
      net+=Math.sign(change)
    }
    if(Math.min(up,down)<3||Math.max(Math.abs(net),flat)<.67*h||gray<.8*h)continue
    const score=gray+Math.abs(net)
    if(score>best){pin=x;best=score}
  }
  if(pin<0)return
  let left=pin,right=pin+1
  const joined=(x:number)=>{
    let count=0
    for(let k=x;k<d.length;k+=w)if(d[k]>=12)count++
    return count>=.72*h
  }
  while(left>0&&joined(left-1))left--
  while(right<w&&joined(right))right++
  if(right-left>5||(right-left)*5>h)return
  // Do not log a dark rule disappearing into a flat background as
  // an arrival. Check for actual relief, even on a low-contrast stroke.
  const west=p.x+left-1,east=p.x+right
  if(west<0||east>=pitch)return
  let contrast=0
  for(let y=0;y<h;y++) {
    const i=(y+p.y)*pitch,value=image[i+p.x+pin]
    if(distance(value,image[i+west])>=12&&distance(value,image[i+east])>=12)contrast++
  }
  if(contrast<4)return
  return capture(p,since,pin,Math.max(0,left-PAD),Math.min(w,right+PAD),0,h,0,h,true)
}

// A stationary pointer may obscure the middle so compare both ends
// independently. Check every distinct sample, not just the last two.
function phase(s:Stripe,image:Uint32Array,pitch:number) {
  let same=0,back=0,head=0,tail=0,visible=0
  for(let v=s.top;v<s.end;v++) {
    const k=v*s.w+s.pin
    const current=image[(s.y+v)*pitch+s.x+s.pin]
    if(distance(s.entered[k],current)<=8)same++
    if(distance(s.before[k],s.entered[k])<12)continue
    visible++
    if(distance(s.before[k],current)>8 || distance(s.entered[k],current)<9)continue
    back++
    if(v<s.top+5)head++
    if(v>=s.end-5)tail++
  }
  if(same>=(s.end-s.top)*.87)return 'still'
  // A known overlapping arrow can cover almost half of the stem.
  // Still require a strict majority of the visible samples and both tips.
  const majority=s.pointer?back*2>visible:back>=visible*.54
  if(majority&&back>=(s.end-s.top)*.35&&Math.min(head,tail)>=3)return 'returned'
  return 'lost'
}

// For mixed transitions also keep the uncut mask for pointer matching.
// Otherwise a residual piece of the shaft can look like a departing tip.
export type Blink='none'|'only'|{original:Uint8Array;bounds:Box;rested:boolean;shadow?:Neighborhood}
// A stopped arrow and the shaft can leave in the same instant. Require
// a full color return in the observed patch plus independently receding
// high-contrast edges outside the shaft before suppressing both.
function exactShadow(s:Stripe,p:Patch) {
  const q=s.shadow
  if(!s.rested||!q||p.x<q.x||p.y<q.y||p.x+p.w>q.x+q.w||p.y+p.h>q.y+q.h)return false
  let sharp=0,neutral=0,other=0
  for(let y=0,k=0;y<p.h;y++)for(let x=0;x<p.w;x++,k++) {
    const a=p.a[k],b=p.b[k],v=tone(a)
    if(distance(b,q.pixels[(p.y+y-q.y)*q.w+p.x+x-q.x])>8)return false
    if(p.d[k]<9 || p.x+x>=s.x&&p.x+x<s.x+s.w)continue
    other++
    if(distance(a,v*0x10101)<20)neutral++
    if(x&&Math.abs(v-tone(p.a[k-1]))>=50&&Math.abs(tone(b)-tone(p.b[k-1]))<30)sharp++
  }
  return sharp>=4&&neutral>other*.55
}
// A changed glyph under the shaft survives as residual evidence.
// The only ambiguous veto is a known pointer confined to the shaft
// without independent color or shape. It cannot certify the content.
function subtract(s:Stripe,p:Patch):Blink {
  if(exactShadow(s,p))return 'only'
  const {w,h,d,a,b}=p
  const x=s.x-p.x,y=s.y-p.y
  const left=Math.max(0,x),right=Math.min(w,x+s.w)
  const top=Math.max(0,y),bottom=Math.min(h,y+s.h)
  const original=d.slice()
  let cleared=0,remains=0,independent=0
  for(let j=0,i=0;j<h;j++)for(let u=0;u<w;u++,i++) {
    if(d[i]<7)continue
    if(u<left||u>=right||j<top||j>=bottom) {
      independent++
      continue
    }
    const k=(j-y)*s.w+u-x
    // The entering arrow can move off the fringes before the blink.
    // Only trust the earlier composite where a change was measured and
    // the old pixel has actually returned, including its color channels.
    const exposed=s.pointer && distance(s.before[k],s.entered[k])>=7 &&
      distance(a[i],tone(a[i])*0x10101)<=20
    if((exposed||distance(s.entered[k],a[i])<=9) && distance(s.before[k],b[i])<=8) {
      d[i]=0
      cleared++
    } else {
      remains++
      if(distance(b[i],tone(b[i])*0x10101)>24 && d[i]>=24)independent++
    }
  }
  if(!cleared)return 'none'
  if(!independent&&(!remains||s.pointer&&remains<cleared))return 'only'
  const rested=s.rested&&p.x>=s.x-s.h&&p.x+w<=s.x+s.w+s.h&&p.y>=s.y-3&&p.y+h<=s.y+s.h+3
  return {original,rested,shadow:s.shadow,bounds:{x:s.x,y:s.y,w:s.w,h:s.h}}
}

// Some downsampled strokes have a thin opposite-polarity halo. Only
// intercept a standalone neutral stem with independently weak flanks.
// A wide, flat rule, a colored selection or a second stroke is not one.
function loneStem(p:Patch,s:Stripe) {
  if(p.w>MAX_CORE+2*PAD || p.h<4*p.w || p.h-s.end+s.top>2*CAP ||
     p.x!==s.x||p.w!==s.w)return false
  let energy=0,border=0,peak=0,flank=0
  for(let i=0;i<p.d.length;i++){
    const v=p.d[i],x=i%p.w
    const side=x===0||x===p.w-1
    if(side) {border+=v;flank=Math.max(flank,v)}
    if(x===s.pin) {energy+=v;peak=Math.max(peak,v)}
  }
  // An asymmetric subpixel placement can put most of that coverage
  // on just one flank. Require a lower peak in that case.
  return peak>=60 && (border<energy*.58 && flank<peak*.63 ||
    border<energy*.66 && flank<peak*.54)
}

export class CaretHistory {
  private active?:Stripe
  clear(){this.active=undefined}
  expire(now:number) {
    if(this.active&&now-this.active.since>=TTL)this.clear()
  }
  advance(p:Patch|undefined,now:Uint32Array,pitch:number,sourceMs:number,quiet=false):Blink {
    const mark=this.active
    if(mark) {
      const status=phase(mark,now,pitch)
      if(status==='still') {
        mark.seenAgain=true
        mark.rested=quiet
        return 'none'
      }
      this.clear()
      if(status==='returned'&&p) {
        // A single-sample upright edge may be the back of a moving
        // pointer or an expanding outline. Do not split a transition
        // wider than the recorded stripe without a second observation.
        if(!mark.seenAgain&&(p.x<mark.x||p.x+p.w>mark.x+mark.w||
            p.y<mark.y||p.y+p.h>mark.y+mark.h))return 'none'
        if(mark.weak||!mark.seenAgain) {
          for(let y=0,k=0;y<mark.h;y++)for(let x=0;x<mark.w;x++,k++)
            if(distance(mark.before[k],now[(mark.y+y)*pitch+mark.x+x])>8)return 'none'
        }
        return subtract(mark,p)
      }
    }
    if(p) {
      this.active=arrival(p,sourceMs,now,pitch)??faint(p,sourceMs,now,pitch)
      if(this.active&&!this.active.weak&&loneStem(p,this.active))return 'only'
      if(this.active&&p.w>this.active.w+4)this.rememberNeighbors(this.active,p)
    }
    return 'none'
  }
  pointer(since:number) {
    if(this.active?.since===since)this.active.pointer=true
  }
  // Keep at most a 58 x 62 reference if a pointer may be beside the
  // stroke. The previous patch and external frame must not escape.
  private rememberNeighbors(s:Stripe,p:Patch) {
    const pad=Math.min(24,Math.ceil(s.h*.6))
    const x=Math.max(p.x,s.x-pad),y=s.y
    const w=Math.min(p.x+p.w,s.x+s.w+pad)-x,h=s.h
    const pixels=new Uint32Array(w*h)
    for(let j=0;j<h;j++){
      const i=(j+y-p.y)*p.w+x-p.x
      pixels.set(p.a.subarray(i,i+w),j*w)
    }
    s.shadow={x,y,w,h,pixels}
  }
}
