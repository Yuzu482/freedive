import {Buffer} from 'node:buffer'
import {patch,distance,FLOOR,MAX_PIXELS,type Patch} from '../visual-overlap/patch.ts'

// Preserve all the overlap detector's limits and thresholds. The byte
// comparison is only a proof of equality. Even one different alpha byte
// sends its entire band through the original RGB comparison.
export type ScanCount={frames:number;possible:number;compared:number;skipped:number;guaranteed:number;probes:number;wide:number}
export const counts=():ScanCount=>({frames:0,possible:0,compared:0,skipped:0,guaranteed:0,probes:0,wide:0})

// Probe from both ends to disqualify a nonlocal transition early.
// Only actual RGB changes over the frozen floor count. Extrema of a
// subset can prove the full box is too large, never that it is local.
// Any inconclusive search goes through the complete original scan.
function tooWide(a:Uint32Array,b:Uint32Array,width:number,height:number,meter?:ScanCount) {
  let left=width,right=-1,top=height,bottom=-1,n=0
  for(let row=0;row<height;row+=7) {
    const y=row%2?height-1-(row>>1):row>>1
    for(let x=0,k=y*width;x<width;x+=8,k+=8) {
      n++
      if(a[k]===b[k]||distance(a[k],b[k])<FLOOR)continue
      left=Math.min(x,left);right=Math.max(x,right)
      top=Math.min(y,top);bottom=Math.max(y,bottom)
      if(right-left>=288||bottom-top>=112||(right-left+1)*(bottom-top+1)>MAX_PIXELS) {
        if(meter){meter.probes+=n;meter.wide++}
        return true
      }
    }
  }
  if(meter)meter.probes+=n
  return false
}

export function boundedPatch(a:Uint32Array,b:Uint32Array,width:number,height:number,
                             meter?:ScanCount):Patch|undefined {
  if(a.length!==width*height||b.length!==a.length)throw RangeError('Invalid raster')
  const before=Buffer.from(a.buffer,a.byteOffset,a.byteLength)
  const after=Buffer.from(b.buffer,b.byteOffset,b.byteLength)
  let first=0,last=height
  const stride=width*4
  const rows=8
  const equal=(start:number,end:number)=>{
    if(meter)meter.compared+=(end-start)*width
    return before.compare(after,start*stride,end*stride,start*stride,end*stride)===0
  }
  while(first<last && equal(first,Math.min(last,first+rows)))first=Math.min(last,first+rows)
  while(last-first>rows && equal(last-rows,last))last-=rows
  if(meter) {
    meter.frames++
    meter.possible+=width*height
    meter.skipped+=(height-last+first)*width
    // The old scan may exit early. Only the equal prefix is guaranteed
    // to have been visited unless a complete patch was returned.
    meter.guaranteed+=first*width
  }
  if(first===last)return
  const start=first*width,end=last*width
  const left=a.subarray(start,end),right=b.subarray(start,end)
  if(last-first>112 && tooWide(left,right,width,last-first,meter))return
  const p=patch(left,right,width,last-first)
  if(p) {
    if(meter)meter.guaranteed+=(height-last)*width
    return {...p,y:p.y+first}
  }
}
