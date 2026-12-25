import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import { setImmediate as settle } from 'node:timers/promises'
import { FrameHub, TileCache } from '../../experiments/visual-p1/protocol.ts'
import { gapReplay } from './gaps.mjs'

const source = (sample, extra) => ({
  epoch: 's', displayUs: sample * 33333, sample, coalesced: 0, unchanged: 0, breaks: 0, ...extra
})
const tile = {x:0, y:0, w:1, h:1, data:Buffer.alloc(4).toString('base64')}
const packet = (seq, sample, extra) => ({seq, width:1, height:1, tiles:[tile], source:source(sample,extra)})

test('real Swift overwrites and independent reader stalls match the known source schedule',
  {skip:!process.env.P1_GAPS && 'run tests/visual-p1/check.sh for Swift gap traces'}, () => {
    const {counts,hiddenWithInventedChanges}=gapReplay(process.env.P1_GAPS)
    for(const [kind,row] of Object.entries(counts))
      assert.equal(row.p1,['same','normal'].includes(kind)?0:row.pairs,kind)
    assert.equal(hiddenWithInventedChanges,0)
  })

test('source metadata is atomic and gap-only packets cannot pretend to be idle', () => {
  const cache = new TileCache()
  const first = cache.accept(packet(1,1))
  assert.ok(Object.isFrozen(first.source))
  assert.throws(() => { first.source.sample = 9 }, TypeError)
  for (const bad of [
    {...packet(2,2), source:undefined}, packet(2,2,{epoch:'different'}), packet(2,3),
    packet(2,2,{displayUs:NaN}), packet(2,2,{coalesced:-1,unchanged:1}),
    packet(2,2,{breaks:1.5}), {...packet(2,2), tiles:[]},
    {...packet(2,3,{coalesced:1,breaks:1}),tiles:[]}
  ]) assert.throws(() => cache.accept(bad))
  assert.deepEqual(cache.snapshot(),first)
  const gap = cache.accept({...packet(2,3,{coalesced:1}),tiles:[]})
  assert.equal(gap.tiles.length,0)
  assert.equal(cache.snapshot().tiles.length,1)
  assert.equal(cache.snapshot().source.sample,3)
  assert.throws(() => cache.accept(packet(3,4,{unchanged:1})))
  assert.equal(cache.accept(packet(3,4,{coalesced:1,breaks:1})).full,true)
  assert.throws(() => cache.accept(packet(4,5,{coalesced:1})))
})

test('reader backlog preserves cumulative source counts and the latest display time', async () => {
  const hub = new FrameHub(()=>{},assert.fail)
  const read = [], fast = []
  let resume
  hub.subscribe(f=>{fast.push(f)})
  hub.subscribe(f=>{
    read.push(f)
    if (f.seq===1) return new Promise(done=>{resume=done})
  })
  hub.publish(packet(1,1))
  await settle()
  hub.publish(packet(2,4,{coalesced:1,unchanged:1}))
  await settle()
  hub.publish(packet(3,6,{coalesced:2,unchanged:1}))
  resume()
  await settle()
  assert.deepEqual(fast.map(f=>f.seq),[1,2,3])
  assert.deepEqual(read.map(f=>f.seq),[1,3])
  assert.equal(read[1].full,true)
  assert.deepEqual(read[1].source,source(6,{coalesced:2,unchanged:1}))
  assert.ok(Object.isFrozen(read[1].source))
  hub.clear()
})

test('Swift ACK queue, identical suppression, A-B-A gap and interruption round-trip through TileCache',
  {skip: !process.env.P1_PACKETS && 'run tests/visual-p1/check.sh for Swift replay'}, () => {
    const lines=readFileSync(process.env.P1_PACKETS,'ascii').trim().split('\n')
    const cache=new TileCache()
    const frames=lines.map(line=>cache.accept(JSON.parse(line)))
    assert.deepEqual(frames.map(f=>[f.seq, f.source.sample, f.source.displayUs, f.source.coalesced,
      f.source.unchanged, f.source.breaks, f.full, f.tiles.map(t=>t.x)]),[
      [1,1,10,0,0,0,true,[0,64]],
      [2,3,30,1,0,0,false,[]],
      [3,5,50,1,1,0,false,[64]],
      [4,7,70,2,1,0,false,[0]],
      [5,9,undefined,3,1,1,true,[0,64]],
      [6,10,100,3,1,1,false,[0,64]]
    ])
    assert.ok(frames.every(f=>f.source.epoch==='fixture'))
    assert.equal(Buffer.from(frames[2].tiles[0].data,'base64')[0],99)
    assert.equal(Buffer.from(frames[3].tiles[0].data,'base64')[0],22)
  })
