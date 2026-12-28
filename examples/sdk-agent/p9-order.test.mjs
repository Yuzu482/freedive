import {test} from 'node:test'
import assert from 'node:assert/strict'
import {createDesktopExperience,createDesktopHost,openDesktop} from '@freedive/core/desktop'
const {practice}=await import(new URL('../bin/practice.mjs',import.meta.resolve('@freedive/core')))

const goals='目标：网格已勾选；标尺已勾选'
const order='先勾选标尺，然后勾选网格'

function sample(adaptive=false) {
  let now=0
  const memory=createDesktopExperience({halfLifeMs:1000,adaptive,now:()=>now})
  const experience={memory,application:'demo/1'}
  const advance=ms=>{ now+=ms }
  async function visit(goal,wait=()=>{}) {
    const session=await openDesktop(practice())
    const asked=[]
    const host=createDesktopHost({experience,session,window:'1',authorize:t=>t.pid===42 && t.window==='1',
      audit(){},async approve(q){
        asked.push(q)
        wait(q,advance)
        return {id:q.id,outcome:'allowed-once'}
      }})
    try {
      const r=await host.submit(goal)
      assert.equal(r.dispatched,r.verified)
      assert.equal(r.receipts,r.verified)
      return {status:r.status,writes:r.dispatched,first:asked[0]?.orderHint?.index,
        rest:asked.slice(1).filter(q=>q.orderHint).length}
    } finally { await host.close();await session.close() }
  }
  return {visit,advance}
}

const done=(first=undefined,writes=2)=>({status:'done',writes,first,rest:0})

test('P9 age starts at the verified first edit, even before a delayed final confirmation',async()=>{
  const {visit}=sample()
  assert.deepEqual(await visit(order,(q,advance)=>{if(q.kind==='done') advance(5000)}),done())
  assert.deepEqual(await visit(order),done())
  assert.deepEqual(await visit(goals),done())
  assert.deepEqual(await visit(order),done())
  assert.deepEqual(await visit(goals),done(1))
})

test('P9 a live order hint cannot authorize an edit after its evidence expires',async()=>{
  const {visit}=sample()
  for(let i=0;i<2;i++) assert.deepEqual(await visit(order),done())
  assert.deepEqual(await visit(goals,(q,advance)=>{if(q.orderHint) advance(1000)}),
    {status:'stale',writes:0,first:1,rest:0})
  assert.deepEqual(await visit(goals),done())
})

test('P9 repeated verified preferences extend only future evidence with adaptive decay',async()=>{
  for(const adaptive of [false,true]) {
    const {visit,advance}=sample(adaptive)
    for(let i=0;i<8;i++) assert.deepEqual(await visit(order),done())
    advance(1600)
    assert.deepEqual(await visit(goals),done(adaptive?1:undefined))
    advance(1400)
    assert.deepEqual(await visit(goals),done())
  }
})

test('P9 concurrent clauses cannot teach and three-way ranking changes only the first eligible edit',async()=>{
  const {visit}=sample()
  for(let i=0;i<2;i++) assert.deepEqual(await visit('勾选标尺和网格'),done())
  assert.deepEqual(await visit(goals),done())
  for(let i=0;i<2;i++) assert.deepEqual(await visit('勾选标尺，然后勾选网格，然后勾选网格颜色'),done(undefined,3))
  assert.deepEqual(await visit(goals),done())
  assert.deepEqual(await visit(goals+'；网格颜色已勾选'),done(1,3))
  assert.deepEqual(await visit('勾选网格颜色，然后勾选网格，然后勾选标尺'),done(undefined,3))
  assert.deepEqual(await visit(goals+'；网格颜色已勾选'),done(undefined,3))
})
