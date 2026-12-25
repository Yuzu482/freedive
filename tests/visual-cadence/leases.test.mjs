import assert from 'node:assert/strict'
import test from 'node:test'
import {identity} from '../../experiments/visual-evidence/inbox.ts'
import {displayMs} from '../../experiments/visual-ingress/capture.ts'
import {Reader,spool,erase} from '../../experiments/visual-ingress/spool.ts'
import {attach,Publisher,releaseExtras,pages} from '../../experiments/visual-cadence/exchange.ts'
import {pipes,lender,subscribe,surface} from '../../experiments/visual-cadence/leases.ts'

const domain=identity({scope:'bounded',revision:0,width:4,height:3},'a')
const bytes=48
const page=k=>new Uint8Array(new SharedArrayBuffer(bytes)).fill(k)
const view={slots:40,endMs:displayMs(40)}

const sample=(slot,pixels=page(slot))=>({scope:domain.scope,revision:0,slot,sourceMs:displayMs(slot),capturedMs:displayMs(slot)+1,
  raw:{epoch:'a',width:4,height:3,breaks:0,coalesced:0,sample:slot+1,pixels}})
function setup(t){
  const s=attach(spool(domain,2),true),bus=pipes(s)
  const [a,b]=bus.senders.map(v=>lender(v,s))
  const sockets=[structuredClone(s),structuredClone(s)]
  const stop=sockets.map((v,i)=>subscribe(bus.readers[i],v,i))
  const [left,right]=sockets.map(v=>new Reader(v))
  const [primary,spare]=[a,b].map((v,i)=>new Publisher(s,i,view,v.offer))
  t.after(()=>{
    for(const f of stop)f()
    for(const lender of [a,b])lender.stop()
    for(const r of [left,right])r.stop()
    releaseExtras(s)
    erase(s)
  })
  return {left,right,s,sockets,bus,a,b,primary,spare,stop}
}
const send=(agent,slot,pixels)=>{
  assert.ok(agent.stage(sample(slot,pixels)))
  const receipt=agent.commit(()=>displayMs(slot)+3)
  assert.equal(receipt.slot,slot)
  return receipt.serial
}
test('both independent readers get the real immutable handle, with separate private output',t=>{
  const {left,right,primary,spare,s}=setup(t)
  for(let n=0;n<30;n++){
    const src=page(n+1)
    send(n%2?primary:spare,n,src)
    const a=left.take()
    assert.equal(a.frame.slot,n)
    assert.ok(a.frame.raw.pixels.every(x=>x===n+1))
    a.frame.raw.pixels.fill(255)
    assert.ok(right.take().frame.raw.pixels.every(x=>x===n+1))
    assert.ok(src.every(x=>x===n+1))
  }
  assert.ok(s.pixels.every(x=>x===0)&&s.exchange.spares.every(x=>x===0))
})
test('an unresponsive recipient bounds queued handles and forces the ordinary copy fallback',t=>{
  const {primary,spare,a,b,left,right,bus,s}=setup(t)
  for(let i=0;i<30;i++){
    send(i%2?spare:primary,i)
    assert.ok(left.take().frame.raw.pixels.every(x=>x===i))
  }
  const first=a.stop(),second=b.stop()
  assert.equal(first.sent+second.sent,s.depth+2)
  assert.equal(first.blocked+second.blocked,30-s.depth-2)
  assert.equal(bus.ledger.length,4*(s.depth+2))
  const item=right.take()
  assert.equal(item.serial,29)
  assert.equal(right.overwritten,28)
  assert.ok(item.frame.raw.pixels.every(x=>x===28))
})
test('ordinary memory and slices cannot escape via a handle or expose adjacent bytes',t=>{
  const {primary,left,right,a}=setup(t)
  for(const [i,src] of [new Uint8Array(bytes).fill(74),new Uint8Array(new SharedArrayBuffer(bytes+2),1,bytes).fill(74)].entries()){
    send(primary,i,src)
    src.fill(0)
    assert.equal(left.take().frame.raw.pixels[0],74)
    assert.equal(right.take().frame.raw.pixels.at(-1),74)
  }
  assert.deepEqual(a.stop(),{sent:0,blocked:0,privateCopies:2})
})
test('an old staging message cannot substitute for a different serial or a cancelled generation',t=>{
  const {primary,spare,left,right,sockets,stop,s}=setup(t)
  primary.stage(sample(0,page(144)))
  assert.equal(left.take(),undefined)
  send(spare,0,page(17))
  assert.equal(primary.commit(()=>10),'superseded')
  assert.ok(left.take().frame.raw.pixels.every(x=>x===17))
  assert.ok(right.take().frame.raw.pixels.every(x=>x===17))
  send(primary,1,page(96))
  assert.equal(left.take().frame.raw.pixels.at(-1),96)
  assert.equal(right.take().frame.raw.pixels.at(-1),96)
  primary.abort()
  assert.throws(()=>right.take(),/unavailable/)
  stop[0]()
  assert.throws(()=>surface(sockets[0],pages(s),0),/Unbound/)
})

test('slow and fast readers stay byte-exact across alternating loan and copy generations',t=>{
  const {left,right,primary,spare,bus,s}=setup(t)
  const check=reader=>{
    const item=reader.take()
    if(item)assert.ok(item.frame.raw.pixels.every(x=>x===item.frame.slot+1))
    return !!item
  }
  for(let i=0;i<38;i++){
    const pixels=i%7? page(i+1):new Uint8Array(bytes).fill(i+1)
    send(i%4<2?primary:spare,i,pixels)
    if(!(pixels.buffer instanceof SharedArrayBuffer))pixels.fill(200)
    if(i%3!==2)check(left)
    if(i%5===0)check(right)
    for(let k=0;k<4*(s.depth+2);k+=4)for(const j of [2,3]){
      const pending=bus.ledger[k]-bus.ledger[k+j]
      assert.ok(pending===0||pending===1)
    }
  }
  primary.finish()
  spare.finish()
  for(const r of [left,right]){
    while(check(r)){}
    assert.equal(r.position,38)
    assert.ok(r.finished&&r.current(38)&&r.overwritten>0)
  }
})
