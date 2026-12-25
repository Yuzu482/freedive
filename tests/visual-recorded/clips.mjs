// Decode licensed/public demo recordings supplied locally. No downloads,
// screen capture, user profiles, plug-in runtime, audio or model access.
import { execFileSync,spawn } from 'node:child_process'
import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import assert from 'node:assert/strict'
import { resolve } from 'node:path'
import { once } from 'node:events'

export const files=JSON.parse(readFileSync(new URL('./media.json',import.meta.url),'utf8'))
export const at=slot=>Math.round(slot*1e6/30)/1000
export const digest=buf=>createHash('sha256').update(buf).digest('hex')
const runOpts={encoding:'utf8',maxBuffer:2*1024*1024}
const toUs=value=>Math.round(Number(value)*1e6)

// A 30 Hz display never sees the future. Repeated ticks use the *same*
// Buffer and original PTS. In raw mode, no source holds are submitted.
export function timeline(times,end) {
  assert.ok(Number.isSafeInteger(end) && end>times.at(-1))
  assert.equal(times[0],0)
  assert.ok(times.every((n,i)=>Number.isSafeInteger(n) && (!i || n>times[i-1])))
  const samples=[]
  for(let s=0,i=0;Math.round(at(s)*1000)<end;s++) {
    const now=Math.round(at(s)*1000)
    while(i+1<times.length && times[i+1]<=now) i++
    const previous=samples.at(-1)?.index??-1
    samples.push({slot:s,index:i,pts:times[i]/1000,hold:i===previous,omitted:Math.max(0,i-previous-1)})
  }
  return samples
}

function metadata(spec,path) {
  assert.equal(digest(readFileSync(path)),spec.sha256,spec.file+' recording changed')
  const result=JSON.parse(execFileSync('ffprobe',['-v','error','-protocol_whitelist','file,pipe',
    '-show_entries','stream=codec_type,width,height,duration:packet=pts_time,duration_time',
    '-of','json',path],runOpts))
  const {streams,packets}=result
  assert.deepEqual(streams.map(s=>s.codec_type),['video'])
  assert.deepEqual([streams[0].width,streams[0].height],spec.sourceSize)
  // These GIF / MP4 inputs have one video frame per packet. The decoder
  // emits frames in presentation order, including B frames.
  const order=packets.map(p=>toUs(p.pts_time)).sort((a,b)=>a-b)
  const origin=order[spec.first]
  const times=order.slice(spec.first,spec.end).map(t=>t-origin)
  assert.equal(times.length,spec.end-spec.first)
  const end=(order[spec.end]??(order[0]+toUs(streams[0].duration)))-origin
  const samples=timeline(times,end)
  return {samples,times,origin,end}
}

// One clip at a time, one decoder thread. Retain only source frames that
// can reach at least one display opportunity. Never interpolate pixels.
export async function loadClip(spec) {
  assert.ok(files.some(f=>f.id===spec.id && f.file===spec.file))
  const path=resolve('.build/visual-recorded/media',spec.file)
  const {width,height}=spec
  const {samples,times,end,origin}=metadata(spec,path)
  const take=samples.filter(s=>!s.hold).map(s=>s.index)
  const filter='trim=start_frame='+spec.first+':end_frame='+spec.end+
    ',scale='+width+':'+height+':flags=area,format=bgra'
  const child=spawn('ffmpeg',['-v','error','-nostdin','-protocol_whitelist','file,pipe','-threads','1','-i',path,
    '-an','-sn','-dn','-filter_threads','1','-vf',filter,'-enc_time_base','demux',
    '-fps_mode','passthrough','-f','rawvideo','-pix_fmt','bgra','-threads','1','pipe:1'],
    {stdio:['ignore','pipe','inherit']})
  const done=once(child,'close')
  const pixels=width*height*4
  const unique=new Map(),source=new Map(),decoded=createHash('sha256')
  let n=0,index=0,buf,used=0
  for await(const chunk of child.stdout) {
    for(let p=0;p<chunk.length;) {
      if(!buf) buf=Buffer.allocUnsafe(pixels)
      const len=chunk.copy(buf,used,p,p+Math.min(chunk.length-p,pixels-used))
      p+=len; used+=len
      if(used===pixels) {
        if(index++!==take[n]) { used=0; continue }
        const key=digest(buf)
        decoded.update(key)
        if(!unique.has(key)) unique.set(key,buf)
        source.set(take[n++],unique.get(key))
        used=0;buf=undefined
      }
    }
  }
  const [status]=await done
  assert.equal(status,0,'decode '+spec.id)
  assert.equal(used,0)
  assert.equal(index,times.length)
  assert.equal(n,take.length)
  const frame=slot=>source.get(samples[slot].index)
  const info={id:spec.id,app:spec.app,width,height,sourceStartMs:origin/1000,durationMs:end/1000,
    sourceFrames:times.length,displaySlots:samples.length,received:take.length,holds:samples.length-take.length,
    unpresented:times.length-take.length,unique:unique.size,decoded:decoded.digest('hex'),
    timing:digest(JSON.stringify({origin,times,end}))}
  return {info,samples,frame}
}

export function rawFrame(clip,slot,mode='display') {
  const {index,pts,hold}=clip.samples[slot]
  if(mode==='source' && hold) return
  const {width,height}=clip.info
  return {width,height,epoch:'local-replay',sample:(mode==='source'?index:slot)+1,breaks:0,coalesced:0,
    displayUs:1e12+Math.round((mode==='source'?pts:at(slot))*1000),pixels:clip.frame(slot)}
}
