/** Integer displacement of the previous thumbnail in current screen pixels.
 * All change maps use the current frame's row-major grid. */
export interface MotionSample {
  kind:'still'|'pan'|'cut'|'unknown'
  dx:number
  dy:number
  confidence:number
  /** Screen-space activity, including illumination and newly exposed strips. */
  raw:Float32Array
  /** Activity after brightness and camera compensation in the overlap. */
  residual:Float32Array
  /** Overlap activity unexplained by either the scene or a stationary HUD. */
  local:Float32Array
  /** Four quadrant bits per cell, set only by clustered local change. */
  sites:Uint8Array
}

// Ignore small codec fluctuations and bound the influence of single hot
// pixels. On a 16×15 cell one impulse reaches at most .2, four pixels with
// contrast 80 reach .34. These are change strengths, not probabilities.
const energy=(d:number)=>Math.min(128,Math.max(0,d-14))
const strength=(sum:number)=>sum/(sum+512)

/** Identical screen-space baseline without the displacement search. */
export function measureRaw(prev:Uint8Array,next:Uint8Array,width:number,height:number,
  cols:number,rows:number):Float32Array{
  if(![width,height,cols,rows].every(n=>Number.isSafeInteger(n)&&n>0)
    ||width*height>65536||cols>width||rows>height
    ||!(prev instanceof Uint8Array)||!(next instanceof Uint8Array)
    ||prev.length!==width*height||next.length!==prev.length)throw Error('invalid-motion-grid')
  const raw=new Float32Array(cols*rows)
  for(let r=0;r<rows;r++)for(let c=0;c<cols;c++){
    const right=Math.ceil((c+1)*width/cols),bottom=Math.ceil((r+1)*height/rows)
    let sum=0
    for(let y=Math.ceil(r*height/rows);y<bottom;y++){
      for(let x=Math.ceil(c*width/cols),p=y*width+x;x<right;x++,p++){
        sum+=energy(Math.abs(next[p]-prev[p]))
      }
    }
    raw[r*cols+c]=strength(sum)
  }
  return raw
}

// Fit a robust additive exposure change on the whole overlap. Moving HUD
// and actor pixels should not set the brightness of the entire picture.
function alignment(prev:Uint8Array,next:Uint8Array,w:number,h:number,dx:number,dy:number){
  const histogram=new Uint32Array(511)
  const left=Math.max(0,dx),right=w+Math.min(0,dx)
  const top=Math.max(0,dy),bottom=h+Math.min(0,dy)
  const count=(right-left)*(bottom-top),offset=dy*w+dx
  for(let y=top;y<bottom;y++){
    for(let p=y*w+left,end=y*w+right;p<end;p++)histogram[255+next[p]-prev[p-offset]]++
  }
  let median=0,below=0
  while(below+histogram[median]<count/2)below+=histogram[median++]
  let matched=0,deviation=0
  for(let i=0;i<histogram.length;i++){
    const delta=Math.abs(i-median)
    if(delta<=12)matched+=histogram[i]
    deviation+=delta*histogram[i]
  }
  // Compression often shimmers on moving edges. Estimate its floor from
  // the bulk of the overlap, with a cap so small bright cues still survive.
  let spread=0,inside=histogram[median]
  while(inside<count*.9&&spread<15){
    spread++
    inside+=(histogram[median-spread]??0)+(histogram[median+spread]??0)
  }
  return {drift:median-255,support:matched/count,deviation:deviation/count,
    noise:Math.max(0,spread-6)*2}
}

// Search every integer shift on a sparse, staggered grid. Paired horizontal
// and vertical contrasts cancel global brightness. Clip outliers and keep
// the runner-up, so a repeating pattern cannot win by enumeration order.
function estimate(prev:Uint8Array,next:Uint8Array,w:number,h:number){
  const direct=alignment(prev,next,w,h,0,0)
  const fallback={dx:0,dy:0,drift:direct.drift,noise:direct.noise}
  if(direct.support>=.82)return {...fallback,kind:'still' as const,confidence:direct.support}
  if(w<16||h<12)return {...fallback,kind:'unknown' as const,confidence:0}
  const rx=Math.min(24,Math.floor(w/6)),ry=Math.min(14,Math.floor(h/6))
  const n=48,points=new Int32Array(n),gx=new Int16Array(n),gy=new Int16Array(n)
  for(let i=0;i<n;i++){
    const x=rx+Math.floor(((i%8)+(i*7%13+.5)/13)*(w-2*rx-3)/8)
    const y=ry+Math.floor(((i>>3)+(i*5%11+.5)/11)*(h-2*ry-3)/6)
    const p=points[i]=y*w+x
    gx[i]=next[p+3]-next[p]
    gy[i]=next[p+3*w]-next[p]
  }
  let dx=0,dy=0,altX=0,altY=0,best=Infinity,second=Infinity,limit=Infinity
  // Visit small shifts first. Costs only grow, and no runner-up above
  // twice the best cost can change confidence or the uniqueness test.
  const centered=(i:number)=>i%2?(i+1)/2:0-i/2
  for(let j=0;j<=2*ry;j++)for(let k=0;k<=2*rx;k++){
    const x=centered(k),y=centered(j)
    const offset=y*w+x
    let cost=0
    for(let i=0;i<n&&cost<limit;i++){
      const q=points[i]-offset
      cost+=Math.min(32,Math.abs(prev[q+3]-prev[q]-gx[i]))
        +Math.min(32,Math.abs(prev[q+3*w]-prev[q]-gy[i]))
    }
    if(cost>=limit)continue
    if(cost<best){
      altX=dx;altY=dy
      dx=x;dy=y;second=best;best=cost
    }else if(cost<second){
      altX=x;altY=y;second=cost
    }
    limit=Math.min(second,Math.max(best*2,best+n*2)+1)
  }
  const shifted=dx||dy?alignment(prev,next,w,h,dx,dy):direct
  const margin=(second-best)/Math.max(1,second)
  if((dx||dy)&&margin>.15&&second-best>n*2&&shifted.support>.58
    &&shifted.support>direct.support+.18){
    return {dx,dy,drift:shifted.drift,noise:shifted.noise,kind:'pan' as const,
      confidence:shifted.support*Math.min(1,margin*2)}
  }
  // Quantized video can erase most of the differences at the 48 probes.
  // Resolve a close pair only when the complete overlap clearly separates
  // the hypotheses. Repeated textures with two good fits stay unknown.
  if((dx||dy)&&shifted.support>.65&&shifted.support>direct.support+.18&&
     (margin<=.15||second-best<=n*2)){
    const alt=altX||altY?alignment(prev,next,w,h,altX,altY):direct
    const better=alt.deviation<shifted.deviation
    const winner=better?alt:shifted
    const gap=1-winner.deviation/Math.max(1,alt.deviation,shifted.deviation)
    if(gap>.18&&winner.support>.78&&winner.support>direct.support+.18&&
       Math.abs(alt.deviation-shifted.deviation)>1){
      return {dx:better?altX:dx,dy:better?altY:dy,drift:winner.drift,noise:winner.noise,
        kind:'pan' as const,confidence:winner.support*Math.min(1,gap*2)}
    }
  }
  const support=Math.max(direct.support,shifted.support)
  if(support<.35&&direct.deviation>26&&best>n*22)
    return {...fallback,kind:'cut' as const,confidence:1-support}
  return {...fallback,drift:0,noise:0,kind:'unknown' as const,confidence:0}
}

// A fixed overlay hides a patch of the old scene. Its translated copy
// should not become a second alert when that patch reappears. Retain the
// complete compensated channel for cases where both explanations fit.
function fixedSource(prev:Uint8Array,next:Uint8Array,w:number,q:number){
  if(Math.abs(next[q]-prev[q])>4)return false
  let matches=0
  if(q%w&&Math.abs(next[q-1]-prev[q-1])<=4)matches++
  if(q%w!==w-1&&Math.abs(next[q+1]-prev[q+1])<=4)matches++
  if(q>=w&&Math.abs(next[q-w]-prev[q-w])<=4)matches++
  if(q+w<prev.length&&Math.abs(next[q+w]-prev[q+w])<=4)matches++
  return matches>=2
}

// With noisy inter-frame compression, an edge often shifts by one sample
// around the fitted displacement. Check the four neighbours only for weak
// residuals. Keep a small contribution and never discount a strong change.
function nearMatch(prev:Uint8Array,w:number,q:number,value:number){
  if(q<w||q+w>=prev.length||q%w===0||q%w===w-1)return false
  return Math.abs(value-prev[q-1])<=12||Math.abs(value-prev[q+1])<=12||
    Math.abs(value-prev[q-w])<=12||Math.abs(value-prev[q+w])<=12
}

/** No frame data or mutable state is retained between calls. */
export function measureMotion(prev:Uint8Array,next:Uint8Array,width:number,height:number,
  cols:number,rows:number):MotionSample{
  const raw=measureRaw(prev,next,width,height,cols,rows)
  const {kind,dx,dy,confidence,drift,noise}=estimate(prev,next,width,height)
  const sites=new Uint8Array(raw.length)
  const direct=!dx&&!dy&&!drift&&!noise
  if(direct&&(kind!=='still'||!raw.some(v=>v>=.4)))
    return {kind,dx,dy,confidence,raw,residual:raw.slice(),local:raw.slice(),sites}
  const residual=new Float32Array(raw.length),local=new Float32Array(raw.length)
  const offset=dy*width+dx
  const parts=new Float32Array(4)
  for(let r=0;r<rows;r++)for(let c=0;c<cols;c++){
    const cell=r*cols+c
    if(direct&&raw[cell]<.4){residual[cell]=local[cell]=raw[cell];continue}
    const midX=(c+.5)*width/cols,midY=(r+.5)*height/rows
    parts.fill(0)
    // Never wrap a row or assume an unseen strip was previously empty.
    const left=Math.max(dx,Math.ceil(c*width/cols))
    const right=Math.min(width+dx,Math.ceil((c+1)*width/cols))
    const top=Math.max(dy,Math.ceil(r*height/rows))
    const bottom=Math.min(height+dy,Math.ceil((r+1)*height/rows))
    let scene=0,unexplained=0
    for(let y=top;y<bottom;y++)for(let x=left,p=y*width+x;x<right;x++,p++){
      const aligned=Math.abs(next[p]-Math.min(255,Math.max(0,prev[p-offset]+drift)))
      const fixed=next[p]-prev[p]
      scene+=energy(aligned)
      let changed=energy(Math.min(aligned,Math.abs(fixed),Math.abs(fixed-drift))-noise)
      if(!changed||offset&&Math.abs(prev[p]-prev[p-offset])>14&&fixedSource(prev,next,width,p-offset))continue
      if(offset&&noise&&changed<80&&nearMatch(prev,width,p-offset,next[p]-drift))changed/=8
      unexplained+=changed
      parts[(x>=midX?1:0)+(y>=midY?2:0)]+=changed
    }
    for(let q=0;q<4;q++)if(parts[q]>=384)sites[cell]|=1<<q
    residual[cell]=strength(scene)
    local[cell]=strength(unexplained)
  }
  return {kind,dx,dy,confidence,raw,residual,local,sites}
}
