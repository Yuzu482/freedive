import {test} from 'node:test'
import assert from 'node:assert/strict'
import {setImmediate as tick} from 'node:timers/promises'
import {observeButton} from '../src/host/early-button.ts'
import {buttonChannel,startFocus} from '../src/host/focus.ts'
import {mkdtempSync,writeFileSync,rmSync} from 'node:fs'
import {join} from 'node:path'
import {tmpdir} from 'node:os'
import {setTimeout as wait} from 'node:timers/promises'

function setup(t,options={}){
  t.mock.timers.enable({apis:['setTimeout']})
  const target={pid:3,window_id:8,title:'One'}
  let ticket=target,revision=4,valid=true
  const events=[],calls=[],releases=[],listeners=new Set()
  const stop=new AbortController()
  const pending={plan:{titles:['View'],content:true,marker:{label:'View active',checked:false},direct:false,...options.plan}}
  const port={
    async read(id,n,signal){
      calls.push({id,n,signal})
      if(options.read)return options.read(n,signal)
      return 'linked-state'
    },
    forget:id=>releases.push(id),
  }
  const focus={button:port,current:()=>ticket,subscribe:listener=>{
    listeners.add(listener)
    return ()=>listeners.delete(listener)
  },revision:(p,w)=>p===target.pid&&w===target.window_id?revision:undefined}
  const end=observeButton({focus,target,id:'qid',pending,signal:stop.signal,current:()=>valid,
    publish:row=>events.push(row)})
  const change=(value=revision+1)=>{revision=value;for(const fn of [...listeners])fn()}
  const advance=async ms=>{t.mock.timers.tick(ms);await tick()}
  t.after(()=>{end();assert.equal(listeners.size,0);assert.deepEqual(releases,['qid'])})
  return {end,change,pending,events,calls,releases,advance,focus,listeners,
    replace(){ticket={...target}},cancel(){stop.abort()},revoke(){valid=false}}
}

test('only two equal read-only proofs of the same post-dispatch revision are publishable',async t=>{
  const s=setup(t)
  s.change(4)
  await s.advance(100)
  assert.equal(s.calls.length,0)
  for(let i=0;i<12;i++)s.change()
  await s.advance(12)
  assert.equal(s.calls.length,1)
  assert.deepEqual(s.events,[])
  await s.advance(24)
  assert.deepEqual(s.calls.map(c=>[c.id,c.n]),[['qid',1],['qid',2]])
  assert.deepEqual(s.events,[{phase:'observed',effect:'linked-state',samples:2}])
  assert.deepEqual(s.releases,['qid'])
  s.change(16)
  assert.equal(s.events.length,1)
  s.change()
  s.change()
  assert.equal(s.pending.invalidated,true)
  assert.deepEqual(s.events[1],{phase:'invalidated',effect:'linked-state',samples:2})
  assert.equal(s.events.length,2)
  assert.equal(s.listeners.size,0)
})
test('new revision resets the first reading, with three total native reads at most',async t=>{
  const s=setup(t)
  s.change()
  await s.advance(12)
  s.change()
  await s.advance(12)
  assert.equal(s.events.length,0)
  await s.advance(24)
  assert.deepEqual(s.events,[{phase:'observed',effect:'linked-state',samples:3}])
})
test('AX notification storms run out of budget without an unbounded poll',async t=>{
  const s=setup(t)
  for(let i=0;i<40;i++){s.change();await s.advance(12)}
  assert.equal(s.calls.length,3)
  assert.equal(s.events.length,0)
  assert.equal(s.listeners.size,0)
})
test('nothing readable without a window event and no monitor leaking after the deadline',async t=>{
  const s=setup(t)
  await s.advance(801)
  s.change()
  assert.equal(s.calls.length,0)
  assert.equal(s.listeners.size,0)
})
for(const [name,alter] of [
  ['receipt',s=>s.end()],['cancellation',s=>s.cancel()],['new ticket',s=>s.replace()],
  ['revocation',s=>s.revoke()],['lost helper',s=>{s.focus.button=undefined}],
  ['new revision',s=>s.change()],['timeout',s=>s.advance(111)]
])test(name+' beats a pending second read',async t=>{
  const late=Promise.withResolvers()
  const s=setup(t,{read:n=>n===1?'overlay':late.promise})
  s.change()
  await s.advance(12)
  await s.advance(24)
  assert.equal(s.calls.length,2)
  await alter(s)
  late.resolve('overlay')
  await tick()
  await s.advance(850)
  assert.equal(s.listeners.size,0)
  assert.ok(s.calls[1].signal.aborted)
  assert.equal(s.events.length,0)
})
for(const [note,read,plan] of [
  ['contradictory',n=>n===1?'overlay':'content'],
  ['unknown',()=>undefined],['provider error',()=>{throw Error('timed out')}],
  ['no indicator',()=>'linked-state',{marker:undefined}],
  ['no direct binary state',()=>'button-state',{direct:undefined}],
  ['preexisting heading',()=>'content',{content:false}],
  ['invalid enum',()=>'yes']
])test('no provisional progress for '+note,async t=>{
  const s=setup(t,{read,plan})
  s.change()
  await s.advance(12)
  await s.advance(24)
  assert.equal(s.events.length,0)
  assert.equal(s.listeners.size,0)
})

test('button channel binds attempts, ignores stale replies, rejects non-evidence and drains on disconnect',async()=>{
  const sent=[],c=buttonChannel(q=>sent.push(q))
  const a=new AbortController(),b=new AbortController()
  const one=c.port.read('id',1,a.signal)
  assert.equal(await c.port.read('id',2,a.signal),undefined)
  c.accept('other',1,'content')
  c.accept('id',2,'content')
  c.accept('id',1,'overlay')
  assert.equal(await one,'overlay')
  const two=c.port.read('id',2,a.signal)
  c.accept('id',1,'overlay')
  a.abort()
  assert.equal(await two,undefined)
  const three=c.port.read('new',1,b.signal)
  c.accept('id',2,'content')
  c.accept('new',1,'unchecked')
  assert.equal(await three,undefined)
  const last=c.port.read('last',1,b.signal)
  c.close()
  assert.equal(await last,undefined)
  assert.equal(await c.port.read('late',1,b.signal),undefined)
  assert.equal(sent.length,4)
  assert.ok(sent.every(q=>q.index===0 && q.forget===false))
})

test('press notification can precede an in-flight change, without interval polling',async t=>{
  const s=setup(t,{read:n=>n===1?'unchanged':'content'})
  s.change()
  await s.advance(12)
  await s.advance(200)
  assert.equal(s.calls.length,1)
  s.change()
  await s.advance(12)
  await s.advance(24)
  assert.deepEqual(s.events,[{phase:'observed',effect:'content',samples:3}])
})

for(const supports of [false,true])test('resident helper channel, capability '+supports,
  {skip:process.platform==='win32'},async t=>{
    const dir=mkdtempSync(join(tmpdir(),'fd-native-probe-'))
    const path=join(dir,'observer')
    writeFileSync(path,`#!${process.execPath}
const readline=require('node:readline')
if(process.argv[2]!=='--resident')process.exit(1)
let init=false
const send=(event,data={})=>console.log(JSON.stringify({generation:1,event,...data}))
readline.createInterface({input:process.stdin}).on('line',line=>{
 if(!init){
  init=true
  send('ready',{launches:[123],buttonWatch:${supports}})
  send('observed',{index:0})
 }else if(line==='check')send('checked',{index:0})
 else {
  const q=JSON.parse(line)
  if(q.sample){
    if(q.forget)return
    const reply=(id,n,effect)=>send('button',{index:0,sample:id,attempt:n,effect})
    reply('wrong',q.button,'overlay')
    reply(q.sample,0,'content')
    setTimeout(()=>reply(q.sample,q.button,'linked-state'),35)
  }else send(Boolean(q.button)===${supports}?'matched':'denied',{index:0})
 }
})
`,{mode:0o700})
    const scope={pid:12,window_id:89,title:'A'}
    const focus=startFocus(path,[scope],undefined,123)
    t.after(()=>{focus.close();rmSync(dir,{recursive:true,force:true})})
    for(let i=0;i<100&&!focus.current();i++)await wait(10)
    const ticket=focus.current()
    assert.ok(ticket)
    const q={id:'one',role:'AXButton',label:'Open',button:{titles:['Open'],content:true}}
    assert.equal(await focus.probe(12,89,q,false),true)
    assert.equal(await focus.probe(12,89,q,true),true)
    if(!supports){
      assert.equal(focus.button,undefined)
      return
    }
    const early=focus.button.read('one',1,AbortSignal.timeout(600))
    assert.equal(await focus.confirm(ticket),true)
    assert.equal(await early,'linked-state')
    const late=focus.button.read('one',2,AbortSignal.timeout(600))
    focus.button.forget('one')
    assert.equal(await late,undefined)
    await wait(70)
    assert.ok(await focus.confirm(ticket))
    const closing=focus.button.read('two',1,AbortSignal.timeout(600))
    focus.close()
    assert.equal(await closing,undefined)
    assert.equal(focus.current(),undefined)
  })
