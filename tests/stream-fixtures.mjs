// All geometry and texture are synthetic. Only pixels, dimensions, seq and
// atMs belong in the detector. The other fields are independent score labels.
const width=160, height=90

function mix(value){
  value=Math.imul(value^(value>>>16),0x7feb352d)
  value=Math.imul(value^(value>>>15),0x846ca68b)
  return (value^(value>>>16))>>>0
}

function camera(seq){
  if(seq<12 || seq>=77&&seq<88 || seq>=164&&seq<176)return [0,0]
  if(seq<33 || seq>=88&&seq<108)return [3,1]
  if(seq<77 || seq>=176)return [6,3]
  if(seq<136)return [-4,2]
  return [2,-3]
}

// A translated, non-periodic world with two scales of texture, a light
// pulse, and screen-space block noise independent of camera motion.
function render(seed,seq,ox,oy,light){
  const pixels=new Uint8Array(width*height)
  for(let y=0;y<height;y++){
    const wy=y-oy
    for(let x=0;x<width;x++){
      const wx=x-ox
      const coarse=mix(seed+Math.imul(wy>>3,4099)+(wx>>3))%94
      const fine=mix(seed+Math.imul(wy,8191)+wx)%49
      const noise=mix(seed+seq*971+(y>>2)*101+(x>>2))%7-3
      pixels[y*width+x]=28+coarse+fine+light+noise
    }
  }
  return pixels
}

function draw(pixels,{x,y,w,h},color){
  for(let j=0;j<h;j++)for(let i=0;i<w;i++)pixels[(y+j)*width+x+i]=color(i,j)
}

function events(seed){
  // No event spans the gap or cut. Every seed varies onset and position,
  // independently of the texture and of the scoring implementation.
  return [51,60,69,79,91,107,117,127,140,151,160,169,181,193].map((start,i)=>{
    const n=mix(seed^Math.imul(i+1,12347))
    const hud=i%2===0
    return {
      start:start+(n%3)-1, duration:hud?1:4,
      vx:hud?0:n&8?3:-3, vy:hud?0:n&16?1:-1,
      rect:{id:i+1,kind:hud?'hud':'actor',
        x:hud?20+(n>>>8)%109:58+(n>>>8)%36,
        y:hud?(n&32?4:78):22+(n>>>16)%40,
        w:5+(n>>>3)%4,h:5+(n>>>6)%3}
    }
  })
}

// 200 delivered frames. The same source timeline plays at either cadence,
// so fps controls the available processing time, not the ground truth.
export function* streamFixture({seed=1,fps=60}={}){
  if(!Number.isSafeInteger(seed)||!Number.isFinite(fps)||fps<=0)throw Error('invalid-fixture-options')
  const plan=events(seed)
  let ox=0,oy=0,prevX=0,prevY=0,prevSeq=0,recoverThrough=0
  for(let seq=1;seq<=203;seq++){
    const [vx,vy]=camera(seq)
    ox+=vx
    oy+=vy
    if(seq>=99 && seq<=101)continue
    const cut=seq===136, gap=seq>prevSeq+1
    const dx=cut?0:ox-prevX, dy=cut?0:oy-prevY
    const light=seq>=81&&seq<=85?32:seq>=163&&seq<=170?-18:0
    const pixels=render(seq<136?seed:mix(seed+1),seq,ox,oy,light)
    const distractors=[
      {kind:'hud',x:4,y:4,w:9,h:7},{kind:'hud',x:147,y:4,w:9,h:7},
      {kind:'ambient',x:35,y:49,w:10,h:8},{kind:'ambient',x:115,y:49,w:10,h:8}
    ]
    for(const [k,r] of distractors.entries()){
      draw(pixels,r,(x,y)=>r.kind==='hud'
        ? ((seq+k+(x>>2))%2?220:42)
        : ((x+y+seq*2+k)%6<3?191:22))
    }
    const targets=[]
    for(const {start,duration,rect,vx,vy} of plan){
      const t=seq-start
      if(t<0 || t>=duration)continue
      const target={...rect,x:rect.x+t*vx,y:rect.y+t*vy}
      draw(pixels,target,(x,y)=>x===y||x+y===target.w-1?212:248)
      targets.push(target)
    }
    const stage=seq<=48?'warmup':'eval'
    if(targets.length || cut || gap)recoverThrough=seq+2
    const negative=stage==='eval' && seq>recoverThrough
    yield {seq,atMs:(seq-1)*1000/fps,width,height,pixels,stage,targets,distractors,
      dx,dy,cut,gap,negative,light}
    prevSeq=seq
    prevX=ox
    prevY=oy
  }
}
