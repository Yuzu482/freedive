import {performance} from 'node:perf_hooks'
import {loadavg} from 'node:os'

// Process counters include all workers (plus logging and GC). No FFmpeg
// process runs during the window. Save absolute wall and CPU deltas so
// both normalized recording cost and single-core share can be rebuilt.
function sample(){
  const wall=Math.round(performance.now()*1000)
  const {user,system}=process.cpuUsage()
  return [wall,user,system]
}
export function meter(){
  const zero=sample()
  const point=()=>sample().map((v,i)=>v-zero[i])
  const env={load:loadavg()[0],rssStart:process.memoryUsage.rss()}
  const ticks=[]
  let ready,ended,interval
  return {
    begin(){
      if(ready)throw Error('Already ready')
      ready=point()
      interval=setInterval(()=>ticks.push(point()),1000)
      return performance.now()+12
    },
    stop(){
      clearInterval(interval)
      ended=point()
    },
    finish(){
      if(!ready||!ended)throw Error('Incomplete CPU measurement')
      return {ready,ticks,ended,closed:point(),...env,rssEnd:process.memoryUsage.rss()}
    }
  }
}
