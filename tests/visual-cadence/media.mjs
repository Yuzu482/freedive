import assert from 'node:assert/strict'
import {at,files,loadClip} from '../visual-recorded/clips.mjs'
import timings from '../visual-recorded/timings.json' with {type:'json'}
import {scaled} from '../visual-local/scale.mjs'

// Optional replay of one locally supplied public demo. Verify the file
// before decoding and verify both decoded pixels and presentation times.
// All materialization finishes before either arm starts its clock.
export async function recording(id){
  const spec=files.find(f=>f.id===id)
  if(!spec)throw Error('Choose a clip ID from tests/visual-recorded/media.json')
  const original=await loadClip(spec)
  const {decoded,timing}=original.info
  assert.deepEqual({decoded,timing},timings[id],'Decoded frames or timestamps differ from the study')
  const clip=scaled(original,1.15)
  const frames=[]
  let previous,cached
  for(const {slot} of clip.samples){
    const pixels=clip.frame(slot)
    if(previous!==pixels){
      cached=Buffer.from(new SharedArrayBuffer(pixels.byteLength))
      cached.set(pixels)
      previous=pixels
    }
    frames.push(cached)
  }
  const until=frames.length
  return {clip:{info:clip.info,samples:clip.samples,frames,until,finishAt:Math.min(clip.info.durationMs,at(until))}}
}
