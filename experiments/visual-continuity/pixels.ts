import {Buffer} from 'node:buffer'
import {Segments} from '../visual-local/regions.ts'
import {rank} from '../visual-local/rank.ts'
import {affinity,type Box,type Focus,type Shape} from '../visual-local/task.ts'

export type Site=Readonly<{bounds:Box;shape:Shape}>
export const identical=(a:Uint8Array,b:Uint8Array)=>Buffer.compare(a,b)===0
const words=(p:Uint8Array)=>new Uint32Array(p.buffer,p.byteOffset,p.byteLength/4)
function delta(a:number,b:number){
  return Math.max(Math.abs((a&255)-(b&255)),Math.abs((a>>8&255)-(b>>8&255)),
    Math.abs((a>>16&255)-(b>>16&255)))
}

// A late cue is eligible only at its original coordinates. Compare each
// step with the frozen support, never with a moving average. Changed
// alpha, conspicuous edges anywhere or coherent weak edits veto renewal.
export function stable(a:Uint8Array,b:Uint8Array,width:number,r:Box){
  if(identical(a,b))return 'exact'
  const start=words(a),end=words(b),height=start.length/width
  const left=Math.max(r.x-3,0),right=Math.min(r.x+r.w+3,width)
  const top=Math.max(r.y-3,0),bottom=Math.min(r.y+r.h+3,height)
  const columns=Math.ceil((right-left)/8)
  const mass=new Uint16Array(columns*Math.ceil((bottom-top)/8))
  // These native ranges are private Reader views, not shared ring
  // cells. A skip requires a full byte comparison, never a sampled hash.
  const original=Buffer.from(a.buffer,a.byteOffset,a.byteLength)
  const fresh=Buffer.from(b.buffer,b.byteOffset,b.byteLength)
  let energy=0,local=0,edges=0
  for(let y=0;y<height;y++){
    const line=y*width,startByte=line*4,endByte=startByte+width*4
    if(original.compare(fresh,startByte,endByte,startByte,endByte)===0)continue
    let first=0,last=width-1
    while(first<width&&start[line+first]===end[line+first])first++
    while(last>first&&start[line+last]===end[line+last])last--
    for(let x=first;x<=last;x++){
      const p=start[line+x],q=end[line+x]
      if(p===q)continue
      const d=delta(p,q)
      if((p>>>24)!==(q>>>24)||d>=24)return
      if(d>=11&&++edges>8)return
      energy+=d
      if(x<left||x>=right||y<top||y>=bottom)continue
      if(d>=11)return
      const col=(x-left)>>3,row=(y-top)>>3
      const cell=col+columns*row
      mass[cell]+=d
      local+=d
      if(mass[cell]>3*Math.min(8,right-left-8*col)*Math.min(8,bottom-top-8*row))return
    }
  }
  if(energy<=start.length&&local<=(right-left)*(bottom-top))return 'residual'
}

// The large-motion veto stays intact. A task asking for a panel or a
// button can independently show a bounded new surface with its own ink.
// Ignore low contrast dimming of the content behind it. Reject scene cuts,
// scattered changes, flat rectangles, pointer travel and tiny structures.
function surface(a:Uint32Array,b:Uint32Array,lens:Focus,rows:Uint16Array,cols:Uint16Array,count:number):Site|undefined{
  const {width:w,height:h}=lens
  if(count<128||count>a.length*.64)return
  const row=(n:number)=>n>=Math.max(4,w*.08),col=(n:number)=>n>=Math.max(4,h*.08)
  const x=cols.findIndex(col),y=rows.findIndex(row)
  const right=cols.findLastIndex(col),bottom=rows.findLastIndex(row)
  const bw=right-x+1,bh=bottom-y+1,size=bw*bh
  if(x<1||y<1||right>=w-1||bottom>=h-1||bw<32||bh<24||size>a.length*.68)return
  let inside=0,edges=0,novel=0,flat=0,lines=0
  for(let j=y;j<=bottom;j++){
    let ink=0
    for(let k=x;k<=right;k++){
      const i=j*w+k
      if(delta(a[i],b[i])>=24)inside++
      if(j===y||k===x)continue
      const d=Math.max(delta(b[i],b[i-1]),delta(b[i],b[i-w]))
      if(d<=3)flat++
      if(d<=30)continue
      edges++
      if(delta(a[i],a[i-1])<20&&delta(a[i],a[i-w])<20){novel++;ink++}
    }
    if(ink>=4)lines++
  }
  if(inside<count*.94||inside<size*.12||flat<=size*.5||novel<edges*.75||
      novel<size*.025||lines<6)return
  const bounds={x,y,w:bw,h:bh}
  const button=bh<=h*.32&&bw>=bh*1.7&&size<=a.length*.18
  if(button&&lens.surface&&!lens.motion)return {bounds,shape:'surface'}
  if(lens.panel)return {bounds,shape:'panel'}
}

export function resumeSite(before:Uint8Array,after:Uint8Array,lens:Focus):Site|undefined{
  if(lens.omitted||identical(before,after))return
  const a=words(before),b=words(after)
  const rows=new Uint16Array(lens.height),cols=new Uint16Array(lens.width)
  let count=0
  for(let i=0;i<a.length;i++){
    if(a[i]===b[i])continue
    if((a[i]>>>24)!==(b[i]>>>24))return
    if(delta(a[i],b[i])<24)continue
    rows[Math.floor(i/lens.width)]++;cols[i%lens.width]++;count++
  }
  if(lens.panel||lens.surface){
    const site=surface(a,b,lens,rows,cols,count)
    if(site)return site
  }
  // Do not start the more expensive local search for an unanchored,
  // widely scattered redraw that failed the enclosed-surface check.
  if(!lens.subjects.length&&count>=a.length*.025&&
     rows.filter(n=>n>=lens.width*.035).length>=lens.height*.2)return
  // A single, fresh pair may also support the existing task filter.
  // Never carry pointer, weak or pending state over a reference gap.
  if(lens.motion||!(lens.subjects.length||lens.icon||lens.text||lens.surface))return
  const segments=new Segments(lens.width,lens.height)
  const features=segments.analyse(a,b,[],lens.subjects,lens,true)
  if(segments.limited||segments.pruned||segments.diffuse||segments.moved)return
  const {winner}=rank(features,lens,'local',{recentPointer:true,diffuse:false})
  if(!winner||winner.wait||winner.requireStill)return
  const {x,y,w,h,shape}=winner.feature,bounds={x,y,w,h}
  if(shape==='panel'||winner.feature.count<32||winner.feature.edge<6)return
  if(lens[shape]||affinity(lens,bounds,shape).weight)return {bounds,shape}
}
