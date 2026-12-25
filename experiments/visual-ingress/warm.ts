import {focus} from '../visual-local/task.ts'
import {Inspector} from '../visual-channels/observation.ts'

// Optional one-time CPU preparation, suitable only on an idle, local
// worker. No frame, query, label, task identity or retained user state
// participates. Throw away the entire inspector before real observation.
export function prepareInspector(){
  const width=288,height=162,scope='synthetic',revision=1,epoch='self-test'
  const reader=new Inspector(focus({scope,revision,width,height,query:'编辑文字，展开菜单，选择按钮'}),epoch,'history')
  const pixels=new Uint32Array(width*height)
  const fill=(x:number,y:number,w:number,h:number,color:number)=>{
    for(let j=y;j<y+h;j++)pixels.fill(color,j*width+x,j*width+x+w)
  }
  let cues=0
  try{
    for(let slot=0;slot<24;slot++){
      pixels.fill(0xffe7e4e1)
      fill(2,7,54,151,0xff313131)
      for(let k=0;k<7;k++)for(let j=0;j<16;j++)
        fill(73+8*j,17+19*k,3+(j+k)%4,7+(3*k+j)%4,0xff48413e)
      if(slot%4>=2)fill(180,71,96,75,0xffcfcfcf)
      if(slot%6<3)fill(196,33,55,16,0xff0055de)
      if(slot%5>=2)fill(107,52,73,12,0xffb13a12)
      fill(13,22+slot*4,3,14,0xffd1c3ae)
      const sourceMs=slot*33
      const frame={scope,revision,sourceMs,capturedMs:sourceMs,slot,raw:{
        width,height,epoch,sample:slot+1,displayUs:slot*33000,breaks:0,coalesced:0,
        pixels:new Uint8Array(pixels.buffer)}}
      const reply=reader.inspect({frame,lane:'history',token:slot+1,reset:false},()=>sourceMs)
      cues+=reply.result.cues.length
    }
    return cues
  }finally{
    reader.stop()
    pixels.fill(0)
  }
}
