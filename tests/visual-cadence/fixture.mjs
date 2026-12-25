import {at} from '../visual-recorded/clips.mjs'

export function fixture(n,id='pw',width=160,height=96){
  const samples=Array.from({length:n},(_,slot)=>({slot,pts:at(slot),index:slot}))
  const frames=samples.map(({slot})=>{
    const pixels=new Uint32Array(new SharedArrayBuffer(width*height*4)).fill(0xffd0d0d0+slot)
    if(slot%4>=2)for(let j=12;j<28;j++)pixels.fill(0xff126bc3,j*width+20,j*width+58)
    return Buffer.from(pixels.buffer)
  })
  const info={id,width,height,durationMs:at(n)}
  return {src:{info,samples},truth:{events:[],negatives:[]},
    clip:{info,samples,frames,until:n,finishAt:at(n),frame:i=>frames[i]}}
}
