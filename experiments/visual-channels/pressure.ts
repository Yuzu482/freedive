import {MAX_FRAMES,MAX_CONFIRM_MS,FRESH_MS,type Capture} from '../visual-evidence/inbox.ts'
import {SLOT_MS} from '../visual-adaptive/cadence.ts'
import {marker} from '../visual-evidence/evidence.ts'
import {adjacent} from './observation.ts'

// An admission hint, never a detector. Reuse the same spatial budget and
// channel threshold as the independent capture trail. Unknown gets the
// highest protection. Even an apparently quiet skip is a real gap.
function activity(a:Capture,b:Capture){
  const {width,height,pixels:v}=b.raw,u=a.raw.pixels
  const dx=Math.ceil(width/160),dy=Math.ceil(height/120)
  if(!adjacent(marker(a),marker(b)))return Infinity
  let sites=0
  for(let y=0;y<height;y+=dy)
    for(let x=0,i=y*width*4;x<width;x+=dx,i+=4*dx){
      if(Math.abs(u[i]-v[i])>=24||Math.abs(u[i+1]-v[i+1])>=24||
         Math.abs(u[i+2]-v[i+2])>=24||u[i+3]!==v[i+3]){
        if(++sites>=64)return sites
      }
    }
  return sites
}
export class Pressure {
  private marks:{slot:number;sites:number}[]=[]
  private readonly preferQuiet:boolean
  constructor(preferQuiet=true){this.preferQuiet=preferQuiet}
  sample(a:Capture|undefined,b:Capture,slow:boolean){
    if(!this.preferQuiet||!a||!slow)return
    this.marks.push({slot:b.slot,sites:activity(a,b)})
    if(this.marks.length>MAX_FRAMES)this.marks.shift()
  }
  retire(slow:number,estimate:number,start:number,oldest:Capture,waiting:number){
    if(slow<3||waiting<2)return 0
    const age=start-oldest.sourceMs
    const budget=Math.max(SLOT_MS,Math.min(MAX_CONFIRM_MS,FRESH_MS-2*estimate))
    if(!this.preferQuiet)return age>=budget?waiting:0
    // Dropping k frames also loses the edge to the next baseline.
    // Protect that edge, too. Never infer continuity after a cut.
    const first=oldest.slot
    const value=(j:number)=>this.marks.find(m=>m.slot===first+j)?.sites??Infinity
    if(age>=2*SLOT_MS&&value(0)<3){
      let n=0
      while(n<waiting&&value(n+1)<3)n++
      if(n)return n
    }
    if(age<budget)return 0
    // At the hard threshold the tail must advance. Where possible keep
    // one real predecessor for the largest change in the newer half.
    let keep=waiting,best=2
    for(let j=waiting;j>=Math.max(2,Math.ceil(waiting/2));j--){
      const score=value(j)
      if(Number.isFinite(score)&&score>best){keep=j-1;best=score}
    }
    return keep
  }
}
