// One coarse, repeatable pattern per screen cell. Nothing here identifies
// the capture, describes a control, or contains pixels from an observation.
export type Pattern=Readonly<{
  cell:number,level:number,sites:number,support:number,preference:number,lastMs:number
}>
const cells=60
export const retentionMs=14*24*60*60*1000
const integer=(n:number,max:number)=>Number.isSafeInteger(n)&&n>=0&&n<=max

export function validPattern(value:unknown):value is Pattern{
  if(!value||typeof value!=='object'||Object.keys(value).length!==6)return false
  const p=value as Pattern
  return integer(p.cell,cells-1)&&integer(p.level,16)&&p.level>=1&&integer(p.sites,15)&&
    integer(p.support,4)&&p.support>=1&&[-1,0,1].includes(p.preference)&&
    integer(p.lastMs,Number.MAX_SAFE_INTEGER)
}

/** The observations below are pre-ranking measurements. A recalled pattern
 * cannot train itself by suppressing its own alerts. */
export function collectPatterns(previous:readonly Pattern[]){
  const prior=new Map(previous.map(p=>[p.cell,p]))
  const samples=new Uint32Array(cells),hits=new Uint32Array(cells)
  const levels=new Float64Array(cells),quadrants=new Uint32Array(cells*4)
  const votes=new Int8Array(cells)
  const matched=new Uint8Array(cells),pending=new Uint8Array(cells)
  let disabled=false

  function calibrate(cell:number,value:number,sites:number,score:number){
    if(disabled)return score
    samples[cell]++
    pending[cell]=0
    if(matched[cell])matched[cell]--
    if(value<.25)return score
    hits[cell]++
    levels[cell]+=value
    for(let q=0;q<4;q++)if(sites&(1<<q))quadrants[cell*4+q]++
    const p=prior.get(cell)
    // No localizable cluster or a new quadrant means the match is ambiguous.
    if(!p||!sites||p.sites!==sites||Math.abs(p.level-value*16)>3)return score
    if(votes[cell]>0||(!votes[cell]&&p.preference===1))return Math.max(score,value)
    if(p.support<2)return score
    // A familiar location can change its meaning. Let the first matching
    // change through and require recurrence in this task before discounting.
    if(!matched[cell]){pending[cell]=1;return score}
    matched[cell]=12
    return Math.min(score,value*(p.preference<0 ? .12 : .2))
  }
  function published(cell:number){
    // A change losing the four-slot competition was never delivered.
    if(!disabled&&pending[cell])matched[cell]=12
  }
  function feedback(cell:number,verdict:'important'|'noise'){
    if(!disabled)votes[cell]=verdict==='important'?1:-1
  }
  function merge(current:readonly Pattern[],nowMs:number){
    if(disabled)return current
    const table=new Map(current.map(row=>[row.cell,row]))
    for(let cell=0;cell<cells;cell++){
      const n=samples[cell],count=hits[cell],old=table.get(cell)
      if(!votes[cell]&&n<12)continue
      if(!votes[cell]&&(count<5||count<n*.28)){
        // A quiet task is contrary evidence, never a refresh of an old rule.
        if(old&&!old.preference){
          if(old.support<=1)table.delete(cell)
          else table.set(cell,{...old,support:old.support-1})
        }
        continue
      }
      if(!count)continue
      const level=Math.round(levels[cell]*16/count)
      let sites=0
      for(let q=0;q<4;q++)if(quadrants[cell*4+q]>=count*.4)sites|=1<<q
      if(!sites)continue
      const consistent=old&&old.sites===sites&&Math.abs(old.level-level)<=3
      const support=consistent?Math.min(4,old.support+1):1
      const preference=votes[cell]||0
      // Explicit votes expire independently of later automatic observations.
      if(!preference&&old?.preference===1)continue
      table.set(cell,{cell,sites,level,support,preference,lastMs:nowMs})
    }
    return [...table.values()]
  }
  function resetSegment(){
    prior.clear()
    for(const a of [samples,hits,levels,quadrants,votes,matched,pending])a.fill(0)
  }
  function disable(){disabled=true;resetSegment()}
  return {calibrate,published,feedback,merge,resetSegment,disable}
}
export type PatternCollector=ReturnType<typeof collectPatterns>
