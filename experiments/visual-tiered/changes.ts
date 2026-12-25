import {words,retain} from '../visual-dispatch/raster.ts'
import { changed, rect, type Rect } from '../visual-p2/canvas.ts'
import type { Preview } from '../visual-adaptive/preview.ts'

// One short-lived raw reference. Only geometry and counts leave the scanner.
// An exact 2 x 2 solid run proposes a region. Every accepted region is then
// checked at full resolution against the preceding frame, including its edge.
const MAX_SEEDS = 64
const MAX_PROPOSALS = 4096
const MAX_AREA = 16_384
const MAX_VISITS = 65_536
const MAX_EVENTS = 8
const empty = Object.freeze([])

export interface Repaint {
  readonly bounds: Rect
  readonly pixels: number
  readonly registeredOnly?: true
}
export interface ChangeSet {
  readonly kind: 'baseline' | 'quiet' | 'local' | 'inspect'
  readonly events: readonly Repaint[]
  readonly residual: number
  readonly visits: number
  readonly limited: boolean
  readonly drift: boolean
}
interface Candidate extends Repaint {
  fill: number
  after: boolean
  sampled: number
}

function wordView(raw: Preview) {
  const {width:w,height:h,pixels} = raw
  if (!Number.isInteger(w) || !Number.isInteger(h) || w < 1 || w > 1280 || h < 1 || h > 960 ||
      !(pixels instanceof Uint8Array) || pixels.length !== w*h*4)
    throw RangeError('Invalid packed BGRA frame')
  return words(pixels)
}

// Median change in a coarse grid. Only a common grey-level offset can be
// discounted. Color and alpha changes remain observable.
function brightness(a:Uint32Array,b:Uint32Array,w:number,h:number) {
  const values:number[]=[]
  for(let y=0;y<7;y++) for(let x=0;x<9;x++) {
    const i=Math.floor((y+0.5)*h/7)*w+Math.floor((x+0.5)*w/9)
    values.push(((b[i]>>>8)&255)-((a[i]>>>8)&255))
  }
  values.sort((x,y)=>x-y)
  return values[47]-values[15]<=3 ? values[31] : 0
}

function different(u:number,v:number,shift:number,tolerance=2) {
  if(u===v) return false
  return Math.abs((v&255)-Math.max(0,Math.min(255,(u&255)+shift)))>tolerance ||
    Math.abs(((v>>>8)&255)-Math.max(0,Math.min(255,((u>>>8)&255)+shift)))>tolerance ||
    Math.abs(((v>>>16)&255)-Math.max(0,Math.min(255,((u>>>16)&255)+shift)))>tolerance ||
    (v>>>24)!==(u>>>24)
}

// Opposite channel changes can preserve luma. This additional test only
// proposes an isolated footprint, never motion or a P3 appearance result.
function opponent(u:number,v:number) {
  const b=(v&255)-(u&255),g=((v>>>8)&255)-((u>>>8)&255),r=((v>>>16)&255)-((u>>>16)&255)
  return Math.min(b,g,r)<=-12 && Math.max(b,g,r)>=12
}

// Do not keep refreshing the only reference while a faint edge is creeping.
// Sample at most 19,200 sites. This guard can request work, never a repaint.
class DriftGuard {
  private anchor?:Uint32Array
  private current?:Uint32Array
  clear() { this.anchor=this.current=undefined }
  check(old:Uint32Array,next:Uint32Array,w:number,h:number) {
    const step=w<=640 && h<=480 ? 4 : 8
    const cols=Math.ceil(w/step),rows=Math.ceil(h/step)
    const start=!this.anchor
    const a=this.anchor??=new Uint32Array(cols*rows),b=this.current??=new Uint32Array(cols*rows)
    let n=0
    for(let y=0;y<h;y+=step) for(let x=0,i=y*w;x<w;x+=step,i+=step) {
      if(start) a[n]=old[i]
      b[n++]=next[i]
    }
    const shift=brightness(a,b,cols,rows)
    let sites=0
    for(let i=0;i<n;i++) if(different(a[i],b[i],shift,5) && ++sites===3) {
      a.set(b)
      return true
    }
    return false
  }
}

// Every other column alone would miss a one-pixel translation when both
// exposed strips are odd. Check sparse perpendicular lines in quiet frames.
function thinEdge(a:Uint32Array,b:Uint32Array,w:number,h:number,shift:number) {
  for(let y=0;y<h;y+=8) for(let x=1,i=y*w+1;x<w;x+=2,i+=2)
    if(different(a[i],b[i],shift)) return true
  for(let y=1;y<h;y+=2) for(let x=0,i=y*w;x<w;x+=8,i+=8)
    if(different(a[i],b[i],shift)) return true
  return false
}

function solid(image:Uint32Array,i:number,w:number,c:number) {
  return image[i+1]===c && image[i+w]===c && image[i+w+1]===c
}

function origin(image:Uint32Array,i:number,x:number,y:number,w:number,c:number) {
  return (x<2 || image[i-2]!==c) && (y<2 || image[i-2*w]!==c)
}

// A corner embedded in a busy texture is a poor seed. Inspect the outside
// of its upper and left edges before spending a full rectangle check.
function margin(lines:Uint16Array,n:number) {
  for(let d=2;d<=6 && n>=d;d+=2) if(lines[n-d]>1) return false
  return true
}
function isolated(lines:Uint16Array,n:number,length:number,across:number) {
  const limit=Math.ceil(across/2)+1
  for(let i=n+(n&1);i<n+length;i+=2) if(lines[i]>limit) return false
  return true
}

function same(a:Rect,b:Rect) {
  return a.x===b.x && a.y===b.y && a.w===b.w && a.h===b.h
}
function overlaps(a:Rect,b:Rect) {
  return a.x<b.x+b.w && b.x<a.x+a.w && a.y<b.y+b.h && b.y<a.y+a.h
}

class Regions {
  private rows:Uint16Array
  private cols:Uint16Array
  constructor(rows:Uint16Array,cols:Uint16Array) { this.rows=rows; this.cols=cols }
  readonly found:Candidate[]=[]
  visits=0
  private seeds=0
  limited=false
  ambiguous=false
  moved=false

  // A weak opposing-color change or a tiny grey mark can be worth a
  // review. Require the *same* solid rectangle in both frames, stable
  // surroundings, all sampled residuals inside, and integrated contrast
  // at least 12 pixels x 24 levels. Never use this to put P3 to sleep.
  registered(a:Uint32Array,b:Uint32Array,w:number,h:number,index:number,residual:number,shift:number) {
    if(index<0 || this.found.length || this.limited || this.moved || this.ambiguous || residual>MAX_AREA) return
    const u=a[index],v=b[index]
    const db=(v&255)-(u&255),dg=((v>>>8)&255)-((u>>>8)&255),dr=((v>>>16)&255)-((u>>>16)&255)
    const peak=Math.max(Math.abs(db),Math.abs(dg),Math.abs(dr))
    if((u>>>24)!==(v>>>24) || (peak<24 && (Math.min(db,dg,dr)>-6 || Math.max(db,dg,dr)<6))) return
    if(this.visits+w+h>MAX_VISITS) { this.limited=true; return }
    const x=index%w,y=(index/w)|0
    const equal=(i:number)=>a[i]===u && b[i]===v
    let left=x,right=x,top=y,bottom=y
    while(left && equal(y*w+left-1)) left--
    while(right+1<w && equal(y*w+right+1)) right++
    while(top && equal((top-1)*w+x)) top--
    while(bottom+1<h && equal((bottom+1)*w+x)) bottom++
    const width=right-left+1,height=bottom-top+1,area=width*height
    this.visits+=width+height
    if(Math.min(width,height)<2 || Math.max(width,height)>8*Math.min(width,height) ||
       area<6 || area>Math.min(MAX_AREA,w*h/4) || area*peak<12*24) return
    const visits=(width+2)*(height+2)
    if(this.visits+visits>MAX_VISITS) { this.limited=true; return }
    this.visits+=visits
    let sampled=0
    for(let r=Math.max(0,top-1);r<=Math.min(h-1,bottom+1);r++) {
      for(let c=Math.max(0,left-1);c<=Math.min(w-1,right+1);c++) {
        const i=r*w+c
        if(c<left || c>right || r<top || r>bottom) {
          if(a[i]===u || b[i]===v || different(a[i],b[i],shift)) return
        } else {
          if(!equal(i)) return
          if(!((r|c)&1)) sampled++
        }
      }
    }
    if(sampled!==residual) return
    this.found.push({bounds:rect(left,top,width,height),fill:v,after:true,pixels:area,sampled,registeredOnly:true})
  }

  // A nearby translated corner may have failed the row/column isolation
  // check. Search all proposed opposite corners before accepting a fill.
  translations(old:Uint32Array,next:Uint32Array,proposals:Uint32Array,count:number,shift:number) {
    for(const r of this.found) for(let n=0;n<count;n++) {
      const tag=proposals[n], i=tag>>>2
      if(r.after ? (tag&1) && !different(old[i],r.fill,shift) :
                   (tag&2) && !different(r.fill,next[i],shift)) {
        this.moved=true
        return
      }
    }
  }
  // A single isolated footprint can also be a gradient or a rounded
  // surface. Verify sign agreement and exact edges on the full pixels.
  footprint(a:Uint32Array,b:Uint32Array,w:number,h:number,shift:number,
    left:number,top:number,right:number,bottom:number) {
    if(this.limited || this.moved || (this.found.length>1 && !this.ambiguous) || right<left) return
    const x0=Math.max(0,left-1),x1=Math.min(w-1,right+1)
    const y0=Math.max(0,top-1),y1=Math.min(h-1,bottom+1)
    const area=(x1-x0+1)*(y1-y0+1)
    if(area>MAX_AREA || area>w*h*0.3 || this.visits+area>MAX_VISITS) return
    this.visits+=area
    let xMin=w,yMin=h,xMax=-1,yMax=-1,pixels=0,sampled=0
    let blue=0,green=0,red=0
    for(let y=y0;y<=y1;y++) for(let x=x0,i=y*w+x0;x<=x1;x++,i++) {
      const u=a[i],v=b[i]
      const color=opponent(u,v)
      if((!color && !changed(u,v)) || !different(u,v,shift)) continue
      xMin=Math.min(xMin,x); xMax=Math.max(xMax,x)
      yMin=Math.min(yMin,y); yMax=Math.max(yMax,y)
      pixels++
      if(!((x|y)&1)) sampled++
      const db=(v&255)-(u&255),dg=((v>>>8)&255)-((u>>>8)&255),dr=((v>>>16)&255)-((u>>>16)&255)
      const threshold=color?12:24
      if(Math.abs(db)>=threshold) blue+=Math.sign(db)
      if(Math.abs(dg)>=threshold) green+=Math.sign(dg)
      if(Math.abs(dr)>=threshold) red+=Math.sign(dr)
    }
    const width=xMax-xMin+1,height=yMax-yMin+1,thin=Math.min(width,height)
    const tiny=thin<3 || pixels<12
    if(tiny && (thin<2 || pixels<6 || pixels!==width*height ||
      Math.min(blue,green,red)!==-pixels || Math.max(blue,green,red)!==pixels)) return
    if(Math.max(width,height)>8*thin || width*height>w*h*0.25 ||
       pixels<width*height*0.68 || Math.max(Math.abs(blue),Math.abs(green),Math.abs(red))<0.9*pixels) return
    if(this.found.some(r=>r.pixels>=pixels)) return
    // Overlapping interior rectangles can describe one rounded surface.
    // Accept only the independently measured, direction-consistent union.
    this.ambiguous=false
    this.found.length=0
    this.found[0]={bounds:rect(xMin,yMin,width,height),fill:0,after:true,pixels,sampled}
  }

  check(a:Uint32Array,b:Uint32Array,w:number,h:number,x:number,y:number,after:boolean,shift:number,
    requireBoth=false) {
    if (this.limited) return
    if(this.visits+w+h>MAX_VISITS) { this.limited=true; return }
    const fillImage=after ? b : a
    const start=y*w+x, fill=fillImage[start]
    let left=x,right=x+1,top=y,bottom=y+1
    while(left>0 && fillImage[y*w+left-1]===fill) left--
    while(right+1<w && fillImage[y*w+right+1]===fill) right++
    while(top>0 && fillImage[(top-1)*w+x]===fill) top--
    while(bottom+1<h && fillImage[(bottom+1)*w+x]===fill) bottom++
    const width=right-left+1, height=bottom-top+1, area=width*height
    this.visits+=width+height
    if(width<3 || height<3 || area<12 || area>Math.min(MAX_AREA,w*h*0.25) ||
       Math.max(width,height)>Math.min(width,height)*8) return
    const bounds=rect(left,top,width,height)
    if(!isolated(this.rows,top,height,width) && !isolated(this.cols,left,width,height)) {
      if(!opponent(a[start],b[start])) return
      requireBoth=true
    }
    const other=after?a:b, c=other[start]
    // A covered or newly exposed patch of a larger surface is not
    // registered. A single isolated footprint still has its own verifier.
    const extendsOutside=(left>0 && other[y*w+left-1]===c) || (right+1<w && other[y*w+right+1]===c) ||
      (top>0 && other[(top-1)*w+x]===c) || (bottom+1<h && other[(bottom+1)*w+x]===c)
    if(requireBoth && extendsOutside) return
    if(this.found.some(r=>same(bounds,r.bounds))) return
    if(++this.seeds>MAX_SEEDS || this.visits+area>MAX_VISITS) { this.limited=true; return }
    this.visits+=area
    let pixels=0,sampled=0,uniform=true
    for(let row=top;row<=bottom;row++) {
      const off=row*w
      for(let col=left;col<=right;col++) {
        const i=off+col
        if(fillImage[i]!==fill || other[i]===fill) return
        if(other[i]!==c) {
          if(requireBoth) return
          uniform=false
        }
        if(different(a[i],b[i],shift)) {
          if(changed(a[i],b[i])) pixels++
          if(!((row|col)&1)) sampled++
        }
      }
    }
    // Reject the edge of a sliding solid panel. A fully disjoint translation
    // is also ambiguous when the same fill disappears and reappears nearby.
    if((uniform && extendsOutside) || pixels<Math.max(12,area*0.72)) return
    if(this.found.some(r=>overlaps(bounds,r.bounds))) this.ambiguous=true
    if(this.found.length>=MAX_EVENTS) { this.limited=true; return }
    this.found.push({bounds,pixels,fill,after,sampled})
  }
}

export class LocalChanges {
  private previous?:Uint32Array
  private readonly rows=new Uint16Array(960)
  private readonly cols=new Uint16Array(1280)
  private readonly proposals=new Uint32Array(MAX_PROPOSALS)
  private readonly guard=new DriftGuard()
  private width=0
  private height=0
  clear() { this.previous=undefined; this.guard.clear() }

  inspect(frame: Preview): ChangeSet {
    const {width:w,height:h}=frame, next=wordView(frame)
    const old=this.previous
    if(!old || w!==this.width || h!==this.height) {
      this.width=w
      this.height=h
      this.previous=retain(next)
      this.guard.clear()
      return {kind:'baseline',events:empty,residual:0,visits:0,limited:false,drift:false}
    }
    // Identity here proves byte equality. The drift guard still
    // advances, and outer layers still process time, gaps and holds.
    if(old===next){
      const drift=this.guard.check(old,next,w,h)
      return {kind:drift?'inspect':'quiet',events:empty,residual:0,visits:0,limited:false,drift}
    }
    const shift=brightness(old,next,w,h)
    const rows=this.rows, cols=this.cols, proposals=this.proposals
    rows.fill(0,0,h)
    cols.fill(0,0,w)
    const regions=new Regions(rows,cols)
    let residual=0,first=-1,left=w,right=-1,top=h,bottom=-1,count=0
    for(let y=0;y<h;y+=2) for(let x=0,i=y*w;x<w;x+=2,i+=2) {
      const a=old[i], b=next[i]
      if(!different(a,b,shift)) continue
      if(!residual) first=i
      residual++
      if(regions.limited) continue
      const strong=changed(a,b)
      if(!strong && !opponent(a,b)) continue
      left=Math.min(left,x); right=Math.max(right,x)
      top=Math.min(top,y); bottom=y
      if(!strong) continue
      rows[y]++
      cols[x]++
      if(x+1===w || y+1===h) continue
      const after=solid(next,i,w,b) && origin(next,i,x,y,w,b)
      const before=solid(old,i,w,a) && origin(old,i,x,y,w,a)
      if(!(after||before)) continue
      if(count===MAX_PROPOSALS) { regions.limited=true; continue }
      proposals[count++]=i*4+Number(after)*2+Number(before)
    }
    for(let n=0;n<count && !regions.limited;n++) {
      const tag=proposals[n],i=tag>>>2,x=i%w,y=(i/w)|0
      if(!margin(rows,y) && !margin(cols,x)) {
        // Inside scrolling content there is no quiet row or column. Only
        // accept two registered solid surfaces with opposing color deltas.
        if((tag&3)===3 && opponent(old[i],next[i]))
          regions.check(old,next,w,h,x,y,true,shift,true)
        continue
      }
      if(tag&2) regions.check(old,next,w,h,x,y,true,shift)
      if(tag&1) regions.check(old,next,w,h,x,y,false,shift)
    }
    regions.translations(old,next,proposals,count,shift)
    regions.footprint(old,next,w,h,shift,left,top,right,bottom)
    regions.registered(old,next,w,h,first,residual,shift)
    const thin=!residual && thinEdge(old,next,w,h,shift)
    const drift=!residual && this.guard.check(old,next,w,h)
    if(residual) this.guard.clear()
    this.previous=retain(next,old)
    // A truncated candidate set could have lost a matching exit at the
    // boundary. Preserve uncertainty rather than reporting a partial result.
    const uncertain=regions.limited || regions.ambiguous || regions.moved
    const events: Repaint[]=[]
    if(!uncertain) for(const r of regions.found) {
      residual-=r.sampled
      const {bounds,pixels,registeredOnly}=r
      events.push(Object.freeze(registeredOnly?{bounds,pixels,registeredOnly}:{bounds,pixels}))
    }
    // Multiple disconnected pieces may belong to a partially hidden
    // object. Retain each observed footprint and request a wider review.
    const review=uncertain || residual>0 || drift || thin || events.length>1 || events[0]?.registeredOnly
    const kind=review?'inspect':events.length?'local':'quiet'
    return {kind,events:Object.freeze(events),residual,visits:regions.visits,limited:regions.limited,drift}
  }
}
