import type { Box,Shape,Focus } from './task.ts'
import { area,intersection } from './task.ts'
import {isolate} from './overlays.ts'

export type Origin='soft'|'strong'|'line'|'stack'|'legacy'|'focused'|'grid'|'strokes'
type Patch=Box & {origin:Origin}
export interface Feature extends Patch {
  readonly shape:Shape
  readonly count:number
  readonly strong:number
  readonly edge:number
  readonly fraction:number
  readonly density:number
  readonly sat:number
  readonly mean:number
  readonly balance:number
  readonly polarity:number
  readonly runs:number
  readonly columnRuns:number
  readonly repeated:boolean
  readonly border:number
  readonly hollow:boolean
  readonly regular:number
  readonly emptyCenter:boolean
  readonly recolored:boolean
}

const SOFT=11,HARD=32
const MAX_PARTS=96,MAX_PROPOSALS=160
const spread=(c:number)=>Math.max(c&255,c>>8&255,c>>16&255)-Math.min(c&255,c>>8&255,c>>16&255)
const intensity=(c:number)=>((c&255)+2*(c>>8&255)+(c>>16&255))>>2
function toneShift(a:Uint32Array,b:Uint32Array,w:number,h:number) {
  const votes:number[]=[]
  for(let j=1;j<8;j++) for(let i=1;i<10;i++) {
    const k=Math.floor(h*j/8)*w+Math.floor(w*i/10)
    votes.push(intensity(b[k])-intensity(a[k]))
  }
  votes.sort((a,b)=>a-b)
  return votes[47]-votes[15]<=3?votes[31]:0
}

export const union=(a:Box,b:Box):Box=>{
  const x=Math.min(a.x,b.x),y=Math.min(a.y,b.y)
  return {x,y,w:Math.max(a.x+a.w,b.x+b.w)-x,h:Math.max(a.y+a.h,b.y+b.h)-y}
}

// Projection profiles keep disconnected glyphs, thin outlines, rounded
// corners and grouped rows. No solid rectangle is required at either end.
export class Segments {
  readonly width:number
  readonly height:number
  private readonly soft:Uint16Array
  private readonly hard:Uint16Array
  private readonly cols:Uint16Array
  private readonly delta:Uint8Array
  private readonly parts:Patch[]=[]
  private readonly seen=new Set<number>()
  private work=0
  limited=false
  pruned=0
  changed=0
  diffuse=false
  repaired=false
  moved=false
  caret=false
  residual(i:number) { return this.delta[i] }
  shift=0
  constructor(width:number,height:number) {
    this.width=width
    this.height=height
    this.soft=new Uint16Array(height)
    this.hard=new Uint16Array(height)
    this.cols=new Uint16Array(width)
    this.delta=new Uint8Array(width*height)
  }

  private add(box:Box,origin:Origin) {
    if(this.limited||box.w<1||box.h<1||area(box)<6) return
    const key=((box.y*2048+box.x)*1024+box.h)*2048+box.w
    if(this.seen.has(key)) return
    if(this.parts.length>=MAX_PROPOSALS) { this.limited=true; return }
    this.seen.add(key)
    this.parts.push({...box,origin})
  }

  private bands(threshold:number,rows:Uint16Array) {
    const w=this.width,h=this.height,cols=this.cols,d=this.delta
    // Keep threshold membership for grouping even if both passes (or
    // a projected control) find the same rectangle. Measure it only once.
    const band:Patch[]=[]
    for(let y=0;y<h && !this.limited;) {
      if(rows[y]<2) { y++; continue }
      const top=y
      let end=y++
      while(y<h && y<=end+2) {
        if(rows[y]>=2) end=y
        y++
      }
      cols.fill(0)
      for(let j=top;j<=end;j++)
        for(let i=j*w,x=0;x<w;x++,i++) if(d[i]>=threshold) cols[x]++
      for(let x=0;x<w;) {
        if(!cols[x]) { x++; continue }
        const left=x
        let right=x++,n=cols[left]
        while(x<w && x<=right+4) {
          if(cols[x]) { right=x; n+=cols[x] }
          x++
        }
        if(n<6) continue
        if(this.parts.length>=MAX_PARTS || band.length>=MAX_PARTS) { this.limited=true;break }
        let first=end,last=top
        for(let j=top;j<=end;j++) for(let i=j*w+left,stop=j*w+right;i<=stop;i++) {
          if(d[i]>=threshold) { first=Math.min(first,j); last=j; break }
        }
        const part:Patch={x:left,y:first,w:right-left+1,h:last-first+1,origin:threshold===HARD?'strong':'soft'}
        band.push(part)
        this.add(part,part.origin)
      }
    }
    return band
  }

  private group(band:Patch[],lens?:Focus) {
    const collection=lens?.collection
    // Merge aligned neighbouring fragments before scoring. Do not attach
    // a whole pane just because a small icon was repainted inside it.
    for(let i=0;i<band.length && !this.limited;i++) {
      const a=band[i]
      if(a.w<3 || (a.h<2 && !(lens?.icon && a.w<=32)) || a.w>this.width*0.86) continue
      let line:Box=a
      let row:Box=a
      for(let j=i+1;j<band.length;j++) {
        const b=band[j]
        if(collection && a.h>=24 && a.w>=36 && Math.min(a.h,b.h)>.84*Math.max(a.h,b.h) &&
           Math.min(a.w,b.w)>.75*Math.max(a.w,b.w) && Math.abs(row.y-b.y)<a.h*.12 &&
           b.x>=row.x+row.w && b.x-row.x-row.w<=a.w*.24) {
          row=union(row,b)
          this.add(row,'grid')
        }
        const separation=b.x-line.x-line.w
        const common=Math.min(line.y+line.h,b.y+b.h)-Math.max(line.y,b.y)
        const short=Math.min(line.h,b.h),tall=Math.max(line.h,b.h)
        // The ends of a selection that wraps to another line can be
        // staggered. Limit this to nearby narrow strokes in text tasks.
        const staggered=lens?.text && a.origin==='strong' && b.origin==='strong' &&
          line.w<line.h && b.w<b.h && short>=6 && tall<=42 && tall>=short*1.6 &&
          separation<=tall*.45 && common>=short*.2
        if(a.h>=2 && separation>=0 && separation<=Math.max(14,Math.min(18,line.h)) &&
            (common>=0.45*short && tall<=36 || staggered) && b.w>=3) {
          line=union(line,b)
          this.add(line,'line')
        }
        // At fractional scales a single row can break into many short
        // runs. Stack a list update with the assembled line, not just its
        // first fragment. Still require overlap, a bounded gap and width.
        const top=collection && lens?.text && line.h<=24 && b.h>=24?line:a
        const gap=b.y-top.y-top.h
        if(gap<0 || b.w<5) continue
        const narrow=Math.min(top.w,b.w),wide=Math.max(top.w,b.w)
        // Row projection can split a glyph into separate horizontal
        // strokes. Rejoin short aligned strokes within a single icon
        // footprint, even when either one is only 1–2 pixels high.
        const thin=b.h<3 || top.h<2
        if(thin && !(lens?.icon && top.h<=4 && wide<=32 && narrow>=wide*.8 &&
           gap<=wide && gap+top.h+b.h<=32)) continue
        const aligned=Math.min(top.x+top.w,b.x+b.w)-Math.max(top.x,b.x)>=0.77*narrow
        const similar=narrow>=0.68*wide && gap<=Math.max(9,Math.min(22,Math.max(top.h,b.h)+3))
        const alignedRows=narrow>=0.42*wide && top.w>=this.width*.15 && b.w>=this.width*.24 &&
          b.w<0.75*this.width && top.h<=24 && b.h>=24 && gap<=0.35*wide
        if(aligned && (similar||alignedRows)) this.add(union(top,b),thin?'strokes':'stack')
      }
    }
  }

  private measure(p:Patch,a:Uint32Array,b:Uint32Array):Feature|undefined {
    const {x,y,w,h}=p,sz=w*h,pitch=this.width
    if(sz>pitch*this.height*.52) return
    this.work+=sz
    if(this.work>pitch*this.height*4) { this.limited=true; return }
    let count=0,strong=0,edge=0,ring=0,sat=0,total=0,pos=0,neg=0
    let inverted=0,contour=0
    const inspectContour=w>=48 && h>=48
    let interior=0,organized=0,left=0,right=0,top=0,bottom=0,strokes=0
    const small=w<=32 && h<=32
    let columns=0,ink=0,inkSquares=0
    const insetX=Math.ceil(w*.30),insetY=Math.ceil(h*.30)
    const band=Math.max(1,Math.min(2,Math.floor(Math.min(w,h)*.10)))
    for(let v=0;v<h;v++) {
      let n=0
      for(let u=0,i=(y+v)*pitch+x;u<w;u++,i++) {
        const d=this.delta[i]
        if(d<SOFT) continue
        const before=a[i],after=b[i]
        if(!u||this.delta[i-1]<SOFT) strokes++
        if(small && (!v||this.delta[i-pitch]<SOFT)) columns++
        n++;count++;total+=d
        if(d>=HARD) strong++
        if(Math.abs(spread(after)-spread(before))>=30) sat++
        if(u<band||w-u<=band||v<band||h-v<=band) ring++
        if(u<band) left++
        if(w-u<=band) right++
        if(v<band) top++
        if(h-v<=band) bottom++
        const sign=intensity(after)-intensity(before)-this.shift
        if(small) { const level=intensity(after);ink+=level;inkSquares+=level*level }
        if(sign>=8) pos++
        if(sign<=-8) neg++
        if(u) {
          const oldEdge=intensity(before)-intensity(a[i-1])
          const newEdge=intensity(after)-intensity(b[i-1])
          if((Math.abs(newEdge)>=32)!==(Math.abs(oldEdge)>=32)) edge++
          if(inspectContour && Math.max(Math.abs(oldEdge),Math.abs(newEdge))>=20) {
            contour++
            if(oldEdge*newEdge<0 && Math.min(Math.abs(oldEdge),Math.abs(newEdge))>=12) inverted++
          }
        }
        if(u>=insetX && u<w-insetX && v>=insetY && v<h-insetY) interior++
      }
      if(n>=w*.64) organized++
    }
    if(count<6) return
    const border=ring/count,density=count/sz,regular=organized/h
    // Same edges, opposite contrast and almost no interior repaint.
    // A newly drawn line on a plain background has no prior edge.
    const recolored=inspectContour && density<.13 && sat<.16*count &&
      interior<count*.04 && contour>40 && inverted>contour*.55
    const hollow=border>=.70 && density<.44 && Math.min(w,h)>=7 &&
      Math.min(left,right)>=h*.26 && Math.min(top,bottom)>=w*.26
    const shape:Shape=w<=32 && h<=32 && w/h>=.5 && w/h<=1.8?'icon':
      h>=24 && w>=31 && w/h<4.5?'panel':
      p.origin==='line'||p.origin==='stack'||hollow||density<.5?'text':'surface'
    // A single ink tone arranged in repeated rows or columns differs
    // from the two-tone leading and trailing edges of a moving pointer.
    const runs=strokes/h,columnRuns=columns/w
    const repeated=small && shape==='icon' && Math.min(w,h)>=7 && count>=24 &&
      density>=.14 && density<=.75 && total>=18*count && inkSquares*count-ink*ink<=24**2*count*count &&
      (Math.max(runs,columnRuns)>=2.4 && Math.min(runs,columnRuns)>=.20 || !hollow && Math.min(runs,columnRuns)>=1.5)
    if(p.origin==='strokes' && !repeated) return
    return {...p,count,strong,edge,fraction:strong/count,density,sat:sat/count,mean:total/count,
      balance:Math.min(pos,neg)/Math.max(1,pos+neg),polarity:(pos-neg)/count,border,hollow,shape,regular,recolored,
      emptyCenter:interior<count*.015,runs,columnRuns,repeated}
  }

  private local(r:Box) {
    const {width:w,height:h,delta:d}=this
    if(area(r)>w*h/3 || this.work+area(r)>w*h) return
    this.work+=area(r)
    let x0=w,y0=h,x1=-1,y1=-1,n=0
    for(let y=r.y;y<r.y+r.h;y++) for(let x=r.x,i=y*w+x;x<r.x+r.w;x++,i++) {
      if(d[i]<SOFT) continue
      x0=Math.min(x0,x);x1=Math.max(x1,x)
      y0=Math.min(y0,y);y1=Math.max(y1,y);n++
    }
    if(n>=6) this.add({x:x0,y:y0,w:x1-x0+1,h:y1-y0+1},'focused')
  }

  // Only during a broadly moving scene and a motion-oriented task.
  // Probe interior samples before paying for dense edge measurements.
  // Keep the original evidence path, the task crops and hard rectangles.
  private movingPatch(p:Patch,a:Uint32Array,b:Uint32Array) {
    if(area(p)<600 || p.origin==='focused' || p.origin==='legacy') return false
    const dx=Math.max(1,Math.floor(p.w/16)),dy=Math.max(1,Math.floor(p.h/12))
    let up=0,down=0
    for(let y=p.y+(dy>>1);y<p.y+p.h;y+=dy) {
      for(let x=p.x+(dx>>1);x<p.x+p.w;x+=dx) {
        const i=y*this.width+x
        if(this.delta[i]<SOFT) continue
        const diff=intensity(b[i])-intensity(a[i])-this.shift
        if(diff>=8) up++
        if(diff<=-8) down++
      }
    }
    return up+down>=24 && Math.min(up,down)>.36*(up+down)
  }

  analyse(old:Uint32Array,next:Uint32Array,legacy:readonly Box[]=[],targets:readonly Box[]=[],lens?:Focus,
          filter=false):Feature[] {
    const {width:w,height:h,delta:d,soft,hard}=this
    if(old.length!==d.length || next.length!==d.length || legacy.length>64 || targets.length>24 ||
       [...legacy,...targets].some(r=>![r.x,r.y,r.w,r.h].every(Number.isSafeInteger) ||
        r.x<0 || r.y<0 || r.w<=0 || r.h<=0 || r.x+r.w>w || r.y+r.h>h))
      throw RangeError('Invalid observation geometry')
    this.changed=this.work=this.pruned=0
    this.repaired=this.moved=this.caret=false
    this.parts.length=0
    this.seen.clear()
    this.limited=false
    this.shift=toneShift(old,next,w,h)
    const shift=this.shift
    let all=0,wide=0,up=0,down=0
    for(let y=0,i=0;y<h;y++) {
      let n=0,m=0
      for(let x=0;x<w;x++,i++) {
        const a=old[i],b=next[i]
        if(a===b && !shift) {d[i]=0;continue}
        const v=Math.max(Math.abs((b&255)-(a&255)-shift),Math.abs((b>>8&255)-(a>>8&255)-shift),
          Math.abs((b>>16&255)-(a>>16&255)-shift))
        d[i]=Math.min(255,v)
        if(v>=SOFT) n++
        if(v>=HARD) {
          m++
          const change=intensity(b)-intensity(a)-shift
          if(change>=12) up++
          else if(change<=-12) down++
        }
      }
      soft[y]=n;hard[y]=m;all+=n
      if(m>=w*.035) wide++
    }
    // Distributed positive AND negative edges are evidence for scrolling
    // or a redraw. Never treat them as proof of a particular translation.
    this.diffuse=wide>=h*.2 && Math.min(up,down)>.32*(up+down) && all>=w*h*.025
    this.changed=all
    if(all<6) return []
    let footprints:Box[]=[]
    let low:Patch[]|undefined
    if(filter && !this.diffuse && all>=24 && all<=32000) {
      low=this.bands(SOFT,soft)
      if(this.limited) return []
      const repair=isolate(old,next,d,w,h,soft,all,low,SOFT)
      footprints=repair.footprints
      this.moved=repair.moved
      this.caret=repair.caret
      this.repaired=repair.moved||repair.tinted||repair.caret
      if(this.repaired||targets.length) {
        this.parts.length=0
        this.seen.clear()
        low=undefined
      }
      if(this.repaired) {
        for(let y=0;y<h;y++) if(soft[y] || repair.tinted) {
          let n=0,m=0
          for(let i=y*w,end=i+w;i<end;i++) {
            if(d[i]>=SOFT) n++
            if(d[i]>=HARD) m++
          }
          soft[y]=n;hard[y]=m
        }
      }
    }
    for(const box of targets) this.local(box)
    low??=this.bands(SOFT,soft)
    const high=this.bands(HARD,hard)
    if(!this.diffuse || !lens?.motion) {
      this.group(low,lens)
      this.group(high,lens)
    }
    for(const box of legacy) this.add(box,'legacy')
    const out:Feature[]=[]
    for(const p of this.parts) {
      // Codec noise and resampling leave small fringes at both ends of
      // a displacement. Reject fragments contained within either end.
      if(footprints.some(r=>intersection(p,r)>=.86*area(p))) continue
      if(lens?.motion && this.diffuse && this.movingPatch(p,old,next)) {this.pruned++;continue}
      const row=this.measure(p,old,next)
      if(row) out.push(row)
      if(this.limited) return []
    }
    return out
  }
}
