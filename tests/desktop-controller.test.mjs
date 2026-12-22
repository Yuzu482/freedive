import test from 'node:test'
import assert from 'node:assert/strict'
import {setTimeout as wait} from 'node:timers/promises'
import {desktopController} from '../src/host/desktop-controller.ts'

function fixture(run,settings={}){
  const events=[]
  const controller=desktopController({
    async openDesktop(policy,signal){
      events.push('open')
      return {preload:async()=>true,submitTask:text=>run(text,policy,signal),async close(){await wait(1);events.push('close')}}
    },
  },{allow:()=>true,allowApp:()=>true,allowWindow:()=>true},settings)
  return {events,controller}
}
const cancelled=signal=>new Promise(resolve=>signal.addEventListener('abort',()=>resolve('stale'),{once:true}))
test('correction freezes writes synchronously and only opens after drain',async()=>{
  let old
  const {controller:c,events}=fixture(async(text,p,s)=>{
    if(text==='new')return 'new'
    old=p
    p.onDispatch('dispatch')
    return cancelled(s)
  })
  const a=c.submit('old')
  await wait(5)
  assert.throws(()=>c.submit('other'),/busy-controller/)
  const b=c.replace('new')
  assert.equal(old.allow(),false)
  const r=await a
  assert.equal(r.status,'replaced')
  assert.equal(r.dispatched,1)
  assert.equal(r.receipts,0)
  assert.equal(r.reply,undefined)
  assert.equal((await b).reply,'new')
  assert.deepEqual(events,['open','close','open','close'])
  await c.close()
  assert.throws(()=>c.submit('again'),/closed-controller/)
})
test('timeout, cancellation before creation and an unverified write do not claim success',async()=>{
  const {controller:c}=fixture(async(text,p,s)=>{
    if(text==='timeout')return cancelled(s)
    p.onDispatch('dispatch')
    p.onDispatch('receipt')
    return 'success'
  },{timeoutMs:30})
  const a=c.submit('cancel')
  await c.stop()
  assert.equal((await a).status,'stopped')
  assert.equal((await c.submit('timeout')).status,'timeout')
  assert.equal((await c.submit('write')).status,'unverified')
})

test('a failed child drain cannot be reported as a clean controller shutdown',async()=>{
  const c=desktopController({async openDesktop(){
    return {preload:async()=>true,submitTask:async()=>'ok',async close(){throw Error('failed drain')}}
  }},{allow:()=>true,allowApp:()=>true,allowWindow:()=>true})
  assert.equal((await c.submit('test')).status,'failed')
  await assert.rejects(c.close(),/desktop-session-cleanup-failed/)
  assert.throws(()=>c.submit('new'),/closed-controller/)
})
