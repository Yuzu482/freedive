import assert from 'node:assert/strict'
import {MessageChannel} from 'node:worker_threads'
import {focus} from '../../experiments/visual-local/task.ts'
import {doorbell,cancel} from '../../experiments/visual-ingress/capture.ts'
import {spool,erase} from '../../experiments/visual-ingress/spool.ts'
import {identity} from '../../experiments/visual-evidence/inbox.ts'
import {meter} from '../visual-dispatch/meter.mjs'
import tasks from '../visual-local/tasks.json' with {type:'json'}

const epoch='local-replay'
function context({info:{id,width,height}}){
  return focus({scope:'offline',revision:1,width,height,query:tasks[id]})
}

export async function playback(input,workers,{last=true,level='normal'}={}){
  assert.ok(['normal','limited'].includes(level))
  const {clip}=input
  const timer=meter()
  const signal=doorbell(),stopSignal=doorbell()
  const lens=context(clip)
  const shared=spool(identity(lens,epoch))
  const {samples,frames,until,finishAt}=clip
  const ports={},jobs={}
  for(const lane of ['history','urgent','reserve']){
    const {port1,port2}=new MessageChannel()
    ports[lane]=port1
    jobs[lane]={data:{port:port2,lens,epoch,signal,...(lane==='reserve'?{spool:shared}:{})},ports:[port2]}
  }
  const data={samples,frames,until,finishAt,spool:shared}
  jobs.relay={data:{...data,ports,signal,floor:level==='limited'?45:0},ports:Object.values(ports)}
  jobs.collector={data:{...data,stopSignal,consumerSignal:signal}}
  let result
  try{
    result=await workers.run(jobs,finishAt+35000,timer.begin)
  }finally{
    timer.stop()
    cancel(signal)
    cancel(stopSignal)
    if(last||!result)await workers.close()
    erase(shared)
  }
  const cost=timer.finish()
  const {relay:run,collector:camera}=result
  const {times,...meta}=camera
  run.relay.delivered=run.source
  run.camera={...meta,setup:cost.ready[0],depth:shared.depth,bytes:shared.pixels.byteLength,
    thread:times.map(row=>row[3])}
  run.source=times.map(([s,t,end])=>[s,t,end,0])
  assert.equal(camera.captured,run.source.length)
  assert.equal(camera.captured+camera.lost,until)
  return {...run,elapsed:cost.closed[0],cost,generation:workers.generation,last}
}
