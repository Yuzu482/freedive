// The frequency table estimates how often activity at least this strong has
// occurred in each cell. A rare peak can stand out even on a busy background.
const levels=16
const memory=31/32
const preferenceDecay=2**(-1/180)

/** Per-stream ranker. Score before observing each trusted sample, including
 * zeros. The host owns scene boundaries and any explicit region protection.
 * No frames, labels or identifiers are retained. */
export function createActivityLearner(cells:number){
  if(!Number.isInteger(cells)||cells<1||cells>4096)throw RangeError('invalid-cell-count')
  const hits=new Float32Array(cells*levels)
  const preferences=new Float32Array(cells)
  const sites=new Uint8Array(cells*4)

  function check(index:number,value:number,mask=0){
    if(!Number.isInteger(index)||index<0||index>=cells)throw RangeError('invalid-cell-index')
    if(!Number.isFinite(value)||value<0||value>1)throw RangeError('invalid-activity')
    if(!Number.isInteger(mask)||mask<0||mask>15)throw RangeError('invalid-sites')
  }

  function score(index:number,value:number,mask=0){
    check(index,value,mask)
    if(value===0)return 0
    // Interpolate adjacent thresholds so a small fluctuation near a bin
    // boundary cannot turn a familiar animation into a novel event.
    // Strength saturates as more pixels change. Allow a wider jitter band
    // for weak, partial-cell activity (for example a scrolling HUD edge)
    // than for a strong peak. The band narrows to zero at full strength.
    const position=Math.max(0,value*levels-1-3*(1-value))
    const level=Math.floor(position),fraction=position-level
    const offset=index*levels+level
    let count=hits[offset]
    if(fraction>0)count+=fraction*(hits[offset+1]-count)
    // A strong change beside a familiar animation can have the same total
    // energy. Give a previously quiet quadrant its own first observation.
    if(mask)for(let i=0;i<4;i++)if((mask&(1<<i))&&!sites[index*4+i])count=0
    // Two equivalent observations are free (a flash and its return).
    const familiarity=Math.min(1,Math.max(0,(count-2)/2))
    const rank=value*(1-0.84*familiarity)
    const preference=preferences[index]
    // Even saturated negative feedback leaves at least 8% of real activity.
    if(preference<=0)return rank*(1+0.5*preference)
    return rank+preference*(Math.min(1,1.5*value)-rank)
  }

  function observe(index:number,value:number,mask=0){
    check(index,value,mask)
    for(let i=0;i<4;i++){
      const k=index*4+i
      if(mask&(1<<i))sites[k]=32
      else if(sites[k])sites[k]--
    }
    const start=index*levels,energy=value*levels
    for(let i=0;i<levels;i++){
      const weight=Math.min(1,Math.max(0,energy-i))
      hits[start+i]=memory*hits[start+i]+weight
    }
    preferences[index]*=preferenceDecay
  }

  function feedback(index:number,verdict:'important'|'noise'){
    check(index,0)
    if(verdict!=='important'&&verdict!=='noise')throw RangeError('invalid-feedback')
    preferences[index]=(preferences[index]+(verdict==='important'?1:-1))/2
  }

  function reset(){
    hits.fill(0)
    sites.fill(0)
    preferences.fill(0)
  }

  return {score,observe,feedback,reset}
}
