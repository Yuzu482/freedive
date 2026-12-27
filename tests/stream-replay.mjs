// The replay and the detector exchange only capture metadata and pixels.
// Score the resulting alerts afterwards. Never pass labels or target positions.
import {sourceHooks} from './source-hooks.mjs'
import {measureRaw} from '../src/core/motion.ts'
import {thumbnail} from '../src/core/thumbnail.ts'
const hooks=sourceHooks()
const {createVisualStream}=await import('../src/core/index.ts')
hooks.deregister()

export const modes=['raw','motion','learning']
const key={runId:'offline',scope:'replay',epoch:'one'}

export function inputs(frames,format='gray8'){
  return frames.map(({seq,atMs,width,height,pixels})=>({...key,seq,atMs,width,height,pixels,format}))
}

// The raw control shares the sampling, four-slot limit, onset bonus and
// threshold. It has no camera search, event ledger, learning or cut detector.
function rawControl(fps){
  let prev=thumbnail(new Set()),next=thumbnail(new Set()),lastSeq=-1,time=-1
  let previous
  function push({seq,atMs,width,height,format,pixels}){
    next.sample({width,height,format,pixels})
    let alerts=[],kind='baseline'
    if(lastSeq>=0 && seq===lastSeq+1 && atMs-time<=Math.max(100,1500/fps)){
      const raw=measureRaw(prev.luma,next.luma,160,90,10,6)
      for(let cell=0;cell<raw.length;cell++){
        if(raw[cell]>=.25)alerts.push({cell,score:raw[cell]+(previous?.[cell]>=.25?0:.25)})
      }
      alerts.sort((a,b)=>b.score-a.score)
      alerts=alerts.slice(0,4)
      previous=raw
      kind='raw'
    }else{
      previous=undefined
      if(lastSeq>=0)kind='gap'
    }
    const swap=prev
    prev=next
    next=swap
    lastSeq=seq
    time=atMs
    return {alerts,kind}
  }
  return {push,close(){}}
}

export function replay(mode,frames,sourceFps=30){
  if(!modes.includes(mode))throw Error('unknown mode')
  const stream=mode==='raw'?rawControl(sourceFps):createVisualStream({...key,sourceFps,learning:mode==='learning'})
  const updates=[],times=[]
  const start=process.cpuUsage()
  for(const frame of frames){
    const t=performance.now()
    const update=stream.push(frame)
    times.push(performance.now()-t)
    updates.push(update)
  }
  const {user,system}=process.cpuUsage(start)
  stream.close()
  return {updates,times,cpuMs:(user+system)/1000}
}

export function grade(labels,updates){
  const seen=new Set(),hits=new Set()
  const counts={events:0,hits:0,firstHits:0,hudHits:0,actorHits:0,visible:0,localized:0,
    negative:0,falseFrames:0,unknown:0,correctShift:0,comparable:0,cuts:0,gaps:0}
  for(let i=0;i<labels.length;i++){
    const {stage,targets,negative,dx,dy,gap,cut}=labels[i]
    if(stage!=='eval')continue
    const u=updates[i]
    if(u.kind==='unknown')counts.unknown++
    if(u.kind==='gap'&&gap)counts.gaps++
    if(u.kind==='cut'&&cut)counts.cuts++
    if(!cut&&!gap){
      counts.comparable++
      if((u.kind==='still'||u.kind==='pan')&&u.dx===dx&&u.dy===dy)counts.correctShift++
    }
    if(negative){
      counts.negative++
      if(u.alerts.length)counts.falseFrames++
    }
    for(const {id,kind,x,y,w,h} of targets){
      counts.visible++
      const cell=Math.floor((x+w/2)/16)+10*Math.floor((y+h/2)/15)
      if(u.alerts.some(a=>a.cell===cell)){
        counts.localized++
        if(!seen.has(id))counts.firstHits++
        if(!hits.has(id))counts[kind+'Hits']++
        hits.add(id)
      }
      seen.add(id)
    }
  }
  counts.events=seen.size
  counts.hits=hits.size
  return counts
}
