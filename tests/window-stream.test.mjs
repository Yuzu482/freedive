import assert from 'node:assert/strict'
import { test } from 'node:test'
import { setImmediate as settle } from 'node:timers/promises'
import { FrameHub, TileCache, streamWindow } from '../src/host/window-stream.ts'

const tile = (x, w, value) => ({ x, y: 0, w, h: 1, data: Buffer.alloc(w * 4, value).toString('base64') })
const frame = (seq, tiles = [tile(64, 1, seq)]) => ({ seq, width: 65, height: 1, tiles })
const first = () => frame(1, [tile(0, 64, 0), tile(64, 1, 1)])

test('keyframe, bounds, payload and sequence checks are atomic', () => {
  const cache = new TileCache()
  assert.throws(() => cache.accept(frame(1)))
  assert.ok(cache.accept(first()).full)
  for (const bad of [frame(3), frame(2, [tile(1, 64, 1)]), frame(2, [tile(64, 2, 1)]),
    frame(2, [tile(64, 1, 2), tile(64, 1, 3)]), frame(2, [{ ...tile(64, 1, 2), data: '!!!!!!!!' }])])
    assert.throws(() => cache.accept(bad))
  assert.equal(cache.snapshot().seq, 1)
  assert.equal(cache.accept(frame(2)).full, false)
  assert.deepEqual(cache.snapshot().tiles, [tile(0, 64, 0), tile(64, 1, 2)])
  assert.throws(() => streamWindow({ pid: 1, window_id: 1 }, 31), RangeError)
})

test('slow reader resynchronizes without stalling fast reader, late join gets a full image', async () => {
  const fast = [], slow = [], late = []
  let resume, empty = 0
  const hub = new FrameHub(() => empty++, assert.fail)
  const a = hub.subscribe(p => fast.push(p))
  const b = hub.subscribe(p => {
    slow.push(p)
    if (p.seq === 1) return new Promise(resolve => { resume = resolve })
  })
  hub.publish(first())
  await settle()
  hub.publish(frame(2, [tile(0, 64, 2)]))
  await settle()
  hub.publish(frame(3))
  const c = hub.subscribe(p => late.push(p))
  resume()
  await settle()
  assert.deepEqual(fast.map(p => p.seq), [1, 2, 3])
  assert.deepEqual(slow.map(p => p.seq), [1, 3])
  assert.ok(slow[1].full && late[0].full)
  assert.deepEqual(slow[1].tiles, [tile(0, 64, 2), tile(64, 1, 3)])
  assert.deepEqual(slow[1], late[0])
  assert.throws(() => { fast[0].tiles[0].x = 1 }, TypeError)
  a(); b(); c(); c()
  assert.equal(empty, 1)
})

test('cancellation drops pending updates and a failed reader is isolated', async () => {
  const seen = []
  let failures = 0
  const hub = new FrameHub(() => {}, () => failures++)
  hub.subscribe(() => { throw Error('failed reader') })
  const cancel = hub.subscribe(p => seen.push(p.seq))
  hub.publish(first())
  hub.publish(frame(2))
  cancel()
  await settle()
  assert.equal(failures, 1)
  assert.deepEqual(seen, [1])
})
