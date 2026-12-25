import { changed, intersect, rect, type Canvas, type Rect } from '../visual-p2/canvas.ts'
import type { ScrollReport } from '../visual-p2/scroll.ts'
import type { Reference } from './regions.ts'
import type { Cloud } from './flow.ts'

export interface Appearance {
  readonly bounds:Rect
  readonly pixels:number
  readonly fromSample:number
  readonly updates:number
  readonly recurring:boolean
}

// A compact region can repaint without providing any usable point
// correspondences. Describe the affected footprint, never its contents.
// Restrict this cue to an anchored surround without competing motion.
export function appearance(a:Canvas,b:Canvas,frame:ScrollReport,cloud:Cloud,base:Reference,
  prior?:Appearance):Appearance|undefined {
  if (cloud.rejected.ambiguous>=Math.max(5,cloud.corners*0.05)) return
  const {width,height}=b
  let box:Rect, count=0
  // A fully repainted tile can lose every interior correspondence. When
  // nearly half the window is byte-identical outside the dirty tiles, we
  // can still report a compact colour change without inferring a motion.
  const unchangedSurround=base.kind==='unresolved' && b.dirtyArea<=width*height*0.55 &&
    !frame.motion && frame.reason!=='bounds'
  if (base.kind==='stationary'||unchangedSurround) {
    let x0=width,y0=height,x1=-1,y1=-1
    for (let i=0;i<b.dirty.length;i++) {
      if (!b.dirty[i]) continue
      const x=i%b.tileColumns*64,y=Math.floor(i/b.tileColumns)*64
      const endX=Math.min(x+64,width),endY=Math.min(y+64,height)
      for (let row=y;row<endY;row++) for (let col=x,p=row*width+x;col<endX;col++,p++) {
        if (!changed(a.pixels[p],b.pixels[p])) continue
        x0=Math.min(x0,col); y0=Math.min(y0,row)
        x1=Math.max(x1,col); y1=Math.max(y1,row)
        if (++count>width*height*0.30) return
      }
    }
    if (!count) return
    box=rect(x0,y0,x1-x0+1,y1-y0+1)
  } else if (base.kind==='scroll' && frame.motion?.fixedDelta.bounds) {
    box=frame.motion.fixedDelta.bounds
    count=frame.motion.fixedDelta.pixels
  } else return
  if (box.w*box.h>width*height*0.3 || count<Math.max(24,box.w*box.h*0.20)) return
  const overlap=prior && intersect(box,prior.bounds)
  const same=prior && overlap && overlap.w*overlap.h>=0.68*Math.max(box.w*box.h,prior.bounds.w*prior.bounds.h)
  const updates=same?prior.updates+1:1
  return Object.freeze({bounds:box,pixels:count,updates,
    fromSample:same?prior.fromSample:frame.original.source.sample,
    recurring:updates>=3 && count>=384 && Math.min(box.w,box.h)>=16})
}
