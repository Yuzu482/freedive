import type {Box} from '../visual-local/task.ts'

// Never rescale the observation or consult a display setting. Coordinates
// here and in the emitted cue are half-open rectangles in decoded pixels.
export const MAX_PIXELS=24576
export const FLOOR=7
export const channel=(p:number,c:number)=>(p>>>c)&255
export const tone=(p:number)=>((p&255)+2*channel(p,8)+channel(p,16))>>2
export const distance=(a:number,b:number)=>Math.max(Math.abs((a&255)-(b&255)),
  Math.abs(channel(a,8)-channel(b,8)),Math.abs(channel(a,16)-channel(b,16)))

export interface Patch extends Box {
  // One bounded copy of a local transition, no reference to a source buffer.
  a:Uint32Array
  b:Uint32Array
  d:Uint8Array
}
export function patch(before:Uint32Array,after:Uint32Array,width:number,height:number):Patch|undefined {
  if(before.length!==width*height||after.length!==before.length) throw RangeError('Invalid raster')
  let left=width,right=-1,top=height,bottom=-1,n=0
  // Abort as soon as this ceases to be a local explanation. Codec grain
  // below FLOOR and alpha changes alone do not expand the search window.
  for(let y=0,i=0;y<height;y++) {
    for(let x=0;x<width;x++,i++) {
      if(before[i]===after[i] || distance(before[i],after[i])<FLOOR) continue
      if(++n>16384) return
      if(x<left) left=x
      if(x>right) right=x
      if(y<top) top=y
      bottom=y
      if(right-left>=288||y-top>=112) return
    }
  }
  const w=right-left+1,h=bottom-top+1
  if(n<12 || h<3 || w*h>MAX_PIXELS) return
  const a=new Uint32Array(w*h),b=new Uint32Array(w*h),d=new Uint8Array(w*h)
  for(let j=0,k=0;j<h;j++) for(let i=(top+j)*width+left,end=i+w;i<end;i++,k++) {
    a[k]=before[i];b[k]=after[i]
    d[k]=distance(a[k],b[k])
  }
  return {x:left,y:top,w,h,a,b,d}
}

export function span(values:Uint16Array,minimum:number) {
  let start=0,end=values.length
  while(start<end&&values[start]<minimum) start++
  while(end>start&&values[end-1]<minimum) end--
  return {start,end,length:end-start}
}

export function profile(p:Patch,floor:number) {
  const rows=new Uint16Array(p.h),cols=new Uint16Array(p.w)
  let count=0
  for(let v=0,k=0;v<p.h;v++) for(let u=0;u<p.w;u++,k++) if(p.d[k]>=floor) {
    rows[v]++;cols[u]++;count++
  }
  return {rows,cols,count}
}
