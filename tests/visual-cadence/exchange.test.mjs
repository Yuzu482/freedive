import {merge} from './team.mjs'
import assert from 'node:assert/strict'
import test from 'node:test'
import {Reader,spool,erase} from '../../experiments/visual-ingress/spool.ts'
import {displayMs,Grid} from '../../experiments/visual-ingress/capture.ts'
import {identity} from '../../experiments/visual-evidence/inbox.ts'
import {Handoff} from '../../experiments/visual-ingress/relay.ts'
import {Publisher,attach,current,pages,physical,preparing,releaseExtras} from '../../experiments/visual-cadence/exchange.ts'
import {due} from '../../experiments/visual-cadence/clock.ts'
import {plan,outages,loads} from './plan.mjs'

const domain=identity({width:8,height:4,revision:3,scope:'only-here'},'generation_4')
const window={slots:10000,endMs:displayMs(9999)+10}
function capture(slot,attempt=.2,mark=slot){
  const {scope,revision,epoch,width,height}=domain
  return {slot,capturedMs:displayMs(slot)+attempt,sourceMs:displayMs(slot),scope,revision,
    raw:{epoch,width,height,breaks:0,coalesced:0,displayUs:Math.round(displayMs(slot)*1000),
      sample:slot+1,pixels:new Uint8Array(width*height*4).fill(mark)}}
}
function prepare(t,depth=8){
  const s=attach(spool(domain,depth)),a=new Publisher(s,0,window),b=new Publisher(s,1,window)
  const reader=new Reader(s)
  t.after(()=>{reader.stop();releaseExtras(s);erase(s)})
  return {s,a,b,reader}
}
function commit(w,slot,ms=1){
  return w.commit(()=>displayMs(slot)+ms)
}
const write=(w,n)=>{
  assert.ok(w.stage(capture(n)))
  const r=commit(w,n)
  assert.equal(r.slot,n)
  return r.serial
}

test('fractional 30 Hz edges agree with the original Grid including the shortened last slot',()=>{
  const grid=new Grid(window.slots,window.endMs)
  assert.equal(current(-1,window),undefined)
  for(let i=0;i<window.slots;i++){
    const t=displayMs(i)
    assert.equal(current(t,window),grid.due(t))
    if(i)assert.equal(current(t-.00001,window),i-1)
    assert.equal(current(t+.00001,window),i)
    assert.ok(due(i,1,true)>t&&due(i,1,false)>due(i,1,true))
    assert.equal(due(i,0,true),t)
  }
  assert.equal(current(window.endMs,window),undefined)
  assert.equal(current(window.endMs-.00001,window),window.slots-1)
  assert.throws(()=>current(NaN,window))
})

test('a paused main copy cannot hold back current frames or reappear after many wraps',t=>{
  const {a,b,s,reader}=prepare(t,2)
  write(a,0)
  reader.take()
  const gate=new Handoff(reader,()=>4)
  assert.ok(reader.current(1))
  assert.ok(a.stage(capture(1)))
  assert.ok(preparing(s)&&reader.writing&&!reader.current(1))
  assert.equal(gate.claim(),undefined)
  for(let n=1;n<50;n++){
    assert.equal(write(b,n),n+1)
    const next=reader.take()
    assert.equal(next.frame.slot,n)
    assert.ok(next.frame.raw.pixels.every(x=>x===n))
    assert.ok(reader.current(n+1)&&!preparing(s))
  }
  assert.equal(commit(a,49,2),'superseded')
  assert.equal(reader.published,50)
  assert.equal(write(a,50),51)
  reader.take()
  a.finish()
  assert.equal(reader.finished,false)
  b.finish()
  assert.ok(reader.finished)
  assert.throws(()=>a.stage(capture(51)),/Inactive/)
})

test('the losing clock never blocks, steals or rewrites an open commit',t=>{
  const {s,a,b,reader}=prepare(t)
  assert.ok(a.stage(capture(0))&&b.stage(capture(0,1,99)))
  let entered=false
  const result=a.commit(()=>{
    if(!entered){
      entered=true
      assert.equal(commit(b,0,3),'busy')
      assert.ok(reader.writing)
      assert.equal(reader.take(),undefined)
    }
    return 3.5
  })
  assert.equal(result.serial,1)
  assert.ok(reader.take().frame.raw.pixels.every(x=>x===0))
  assert.equal(b.stage(capture(0,4)),false)
  assert.equal(write(b,1),2)
  assert.equal(new Set(Array.from({length:s.depth},(_,i)=>physical(s,i))).size,s.depth)
})

test('an in-progress transfer does not reserve the publication fence or the other page',t=>{
  const s=attach(spool(domain,3))
  const reader=new Reader(s),b=new Publisher(s,1,window)
  t.after(()=>{reader.stop();releaseExtras(s);erase(s)})
  const a=new Publisher(s,0,window,()=>{
    assert.ok(reader.writing)
    for(let i=0;i<16;i++){
      write(b,i)
      assert.ok(reader.current(reader.take().serial))
    }
    return false
  })
  assert.ok(a.stage(capture(0)))
  assert.equal(commit(a,15,4),'superseded')
  assert.ok(reader.current(16))
})

test('a late staging page is discarded, never relabelled to cover a hole',t=>{
  const {a,b,reader}=prepare(t)
  assert.ok(a.stage(capture(0)))
  assert.equal(commit(a,5),'expired')
  assert.equal(reader.published,0)
  assert.equal(reader.writing,false)
  assert.equal(write(b,5),1)
  assert.equal(reader.take().frame.slot,5)
  assert.throws(()=>a.stage(capture(3)),/slot/)
  assert.throws(()=>a.stage(capture(6,34)),/slot/)
  assert.ok(a.stage(capture(window.slots-1)))
  assert.equal(a.commit(()=>window.endMs),'expired')
  assert.equal(reader.published,1)
})

test('two lagging readers retain eight logical images, not the two unpublished pages',t=>{
  const {a,b,s,reader}=prepare(t)
  const fast=new Reader(s)
  t.after(()=>fast.stop())
  for(let n=0;n<1800;n++){
    const [left,right]=n%3?[a,b]:[b,a]
    const image=capture(n)
    left.stage(image)
    image.raw.pixels.fill(5)
    if(n%5===0)right.stage(capture(n,.6,211))
    const r=commit(left,n)
    assert.equal(r.serial,n+1)
    if(n%5===0)assert.equal(commit(right,n,3),'superseded')
    const value=fast.take()
    assert.equal(value.frame.slot,n)
    assert.ok(value.frame.raw.pixels.every(x=>x===(n&255)))
    if(n===1799){
      fast.stop()
      assert.ok(value.frame.raw.pixels.every(x=>x===0))
    }
  }
  for(let i=1792;i<1800;i++){
    const r=reader.take()
    assert.equal(r.frame.slot,i)
    assert.ok(r.frame.raw.pixels.every(x=>x===(i&255)))
  }
  assert.equal(reader.overwritten,1792)
  assert.equal(reader.take(),undefined)
  assert.equal(pages(s).length,10)
})

test('a pooled reader rejects overwritten publications even if the page has not moved yet',t=>{
  const {s,a,b,reader}=prepare(t,2)
  write(a,0)
  write(b,1)
  Atomics.store(s.control,3,-3)
  assert.equal(reader.take(),undefined)
  assert.equal(reader.position,0)
  write(b,2)
  assert.equal(reader.take().frame.slot,1)
  assert.equal(reader.overwritten,1)
  assert.ok(reader.take().frame.raw.pixels.every(x=>x===2))
})

test('fresh store, task identity, serial and cancellation are shared by both producers',t=>{
  const {a,b,s,reader}=prepare(t)
  assert.throws(()=>attach(s))
  assert.throws(()=>new Publisher(s,0,window))
  for(const bad of [{scope:'foreign'},{revision:88},{raw:{...capture(0).raw,epoch:'past'}}])
    assert.throws(()=>a.stage({...capture(0),...bad}),/capture/)
  write(a,0)
  assert.ok(b.stage(capture(1)))
  a.abort()
  assert.throws(()=>commit(b,1),/Inactive/)
  assert.throws(()=>reader.take(),/unavailable/)
  releaseExtras(s)
  erase(s)
  assert.ok([s.pixels,s.meta,s.exchange.spares,s.exchange.state].every(v=>v.every(n=>n===0)))
})
test('invalid sample lineage aborts the store; an old receipt cannot be used afterwards',t=>{
  const {a,b,reader}=prepare(t)
  write(b,3)
  reader.take()
  const c=capture(4)
  c.raw.sample=1
  assert.ok(a.stage(c))
  assert.throws(()=>commit(a,4),/order/)
  assert.ok(!reader.current(1))
  assert.throws(()=>b.stage(capture(5)))
})

test('trace merge requires unique serials, not just distinct real time',()=>{
  const x={trace:[[1,3,100000,101000,101001,8]],published:1,copies:1,busy:0,superseded:0,expired:0,cpu:8,waits:1}
  const v=merge(x,{...x,trace:[[2,6,200000,200111,200222,8]]},8,1024)
  assert.deepEqual(v.owners,[0,1])
  assert.deepEqual(v.times.map(q=>q[0]),[3,6])
  assert.equal(v.lost,6)
  assert.throws(()=>merge(x,x,8,1024))
  assert.throws(()=>merge(x,{...x,trace:[[2,2,200000,200111,200222,8]]},8,1024))
})
test('all loads cover every recording in both orders, using no labels for the outage schedule',()=>{
  const blocks=plan()
  assert.equal(blocks.length,96)
  for(const load of loads){
    const rows=blocks.filter(b=>b.load===load)
    const counts=new Map()
    for(let i=0;i<rows.length;i+=2){
      const a=rows[i],b=rows[i+1]
      assert.deepEqual(a.items,b.items)
      assert.notEqual(a.arm,b.arm)
      for(const {id} of a.items)counts.set(id,(counts.get(id)??0)+(a.arm==='base'?1:-1))
      const periods=outages(load,a.round,30000)
      if(load==='normal')assert.deepEqual(periods,[[],[]])
      for(const lane of periods)for(const [j,[l,r]] of lane.entries())
        assert.ok(l<r&&r<=30000&&(!j||lane[j-1][1]<l))
    }
    assert.equal(counts.size,12)
    assert.ok([...counts.values()].every(x=>x===0))
  }
})
