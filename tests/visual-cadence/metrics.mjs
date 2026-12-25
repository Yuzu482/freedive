import assert from 'node:assert/strict'
const sum=(arr,fn)=>arr.reduce((n,r)=>n+fn(r),0)

export function intervals(owned){
  const spans=[]
  for(const slot of owned){
    const last=spans.at(-1)
    if(last&&last[0]+last[1]===slot)last[1]++
    else spans.push([slot,1])
  }
  return spans
}

// Episodes are maximal and never bridge clip boundaries. A missed tick
// may be a held image; count wholly absent source timestamps separately.
export function loss(slots,pts,got){
  const bursts=[]
  const seen=new Set()
  for(let i=0;i<slots;){
    if(got.has(i)){seen.add(pts[i]);i++;continue}
    const start=i
    while(i<slots&&!got.has(i))i++
    bursts.push([start,i-start])
  }
  const distinct=new Set(pts).size
  return {bursts,distinct,unseen:distinct-seen.size}
}

// Frequency matters even if one wall-clock outlier dominates the maximum.
// Thresholds count 30 Hz slots. A final partial slot is still a slot.
export function severity(bursts){
  return Object.fromEntries([2,3,8,15,30].map(k=>{
    const long=bursts.filter(n=>n>=k)
    return [k,{count:long.length,slots:sum(long,n=>n)}]
  }))
}

// One vote per matched clip and round. Repetitions share the same images.
export function pairedBursts(runs){
  const pairs=Map.groupBy(runs,r=>r.round+'/'+r.id)
  const counts={fewer:0,same:0,more:0}
  for(const group of pairs.values()){
    assert.equal(group.length,2)
    const slots=arm=>group.find(r=>r.arm===arm).metrics.loss.consecutiveSlots
    const delta=slots('both')-slots('base')
    counts[delta<0?'fewer':delta>0?'more':'same']++
  }
  return counts
}
