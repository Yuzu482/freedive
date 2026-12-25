import assert from 'node:assert/strict'

// Continuity.capture() can add ONE undrawn, still-fresh repeat between
// a displayed raster and the first stale callback. Its PTS was already
// expired after relay admission, even though it was fresh at capture.
// The outer validator also checks every serial, equal source timestamps,
// the missing receipt, the real shown baseline and the new visible head.
// The independent pixel pass checks all held bytes, including this slot.
export function checkHeldRepeat(run,pts,first,s,from,reset){
  const {source,relay}=run,t=run.trials[0]
  const deadline=pts[first]+250000
  const index=source.findIndex(q=>q[0]===s)
  assert.ok(index>=0)
  const captured=source[index][1]
  if(captured>=deadline-1)return
  assert.ok(!reset&&first+1===s&&s<from)
  assert.ok(source[index-1]?.[0]===first&&source[index+1]?.[0]===s+1)
  assert.ok(source[index+1][1]>=deadline-1&&pts[s+1]===pts[s]&&pts[s]===pts[first])
  const previous=t.pictures.find(row=>row[0]===first)
  assert.ok(previous&&previous[1]<deadline+1)
  assert.ok(!t.pictures.some(row=>row[0]===s)&&!t.history.some(row=>row[0]===s))
  const read=relay.taken.find(row=>row[0]===s)
  const admitted=relay.delivered.find(row=>row[0]===s)
  assert.ok(read&&read[1]===index+1&&admitted&&admitted[1]===captured)
  assert.ok(captured<=read[2]&&read[2]<=admitted[2]&&admitted[2]>=deadline)
}
