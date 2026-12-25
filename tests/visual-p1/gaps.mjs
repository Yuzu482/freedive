import { readFileSync } from 'node:fs'
import assert from 'node:assert/strict'
import { TileCache } from '../../experiments/visual-p1/protocol.ts'
import { VisualTracker } from '../../experiments/visual-p1/tracker.ts'

// Labels and expected pixels follow the input schedule in FrameSenderFixture,
// never the encoded source counters. seq alone is a diagnostic baseline.
export function gapReplay(file) {
  const packets=readFileSync(file,'ascii').trim().split('\n').map(line=>JSON.parse(line))
  let ptr=0, hiddenWithInventedChanges=0
  const counts={}
  for(let i=0;i<32;i++) {
    const cache=new TileCache(), tracker=new VisualTracker()
    let prev
    const count=i%4+1
    const take=()=>{
      const frame=cache.accept(packets[ptr++])
      assert.equal(frame.source.epoch,'offline-'+i)
      return frame
    }
    function check(kind,value,native=0,reader=0,same=0) {
      for(let j=0;j<reader;j++) take()
      const current=take()
      const frame=reader?cache.snapshot():current
      const expected=Buffer.alloc(8*8*4,50+i+value)
      for(let p=3;p<expected.length;p+=4) expected[p]=255
      assert.deepEqual(Buffer.from(cache.snapshot().tiles[0].data,'base64'),expected)
      const r=tracker.accept(frame)
      const c=r.coverage
      assert.deepEqual([c.nativeSkipped,c.readerSkipped,c.unchanged],[native,reader,same])
      if(prev) {
        const row=counts[kind]??={pairs:0,seqOnly:0,p1:0}
        row.pairs++
        if(prev.seq+1!==frame.seq) row.seqOnly++
        if(c.gap) row.p1++
        if(kind==='hidden' && (r.appearance||r.structure)) hiddenWithInventedChanges++
        if(kind==='irregular') assert.ok(c.irregular && !c.reset)
        if(kind==='long') assert.equal(c.reset,'long-gap')
        if(kind==='interrupted') assert.equal(c.reset,'interrupted')
      }
      prev=frame
    }
    check('first',0)
    check('normal',1)
    check('same',2,0,0,count)
    check('native',3,count)
    check('hidden',3,1)
    check('reader',8,0,count)
    check('both',10,2,1)
    check('normal',11)
    check('irregular',12)
    check('long',13)
    check('interrupted',14)
    check('normal',15)
    tracker.stop()
  }
  assert.equal(ptr,packets.length)
  return {swiftPackets:ptr,counts,hiddenWithInventedChanges}
}
