import {test} from 'node:test'
import assert from 'node:assert/strict'
import {sourceHooks} from './source-hooks.mjs'
import {streamFixture} from './stream-fixtures.mjs'
import {inputs,grade,replay,modes} from './stream-replay.mjs'
const hooks=sourceHooks()
const {createKernel,createVisualStream,withVisualContext}=await import('../src/core/index.ts')
hooks.deregister()

const key={runId:'private-task',scope:'private-window',epoch:'private-source'}
function frame(seq,cells=[],edits={}){
  const pixels=new Uint8Array(160*90)
  for(const cell of cells){
    const offset=Math.floor(cell/10)*15*160+cell%10*16
    pixels.fill(240,offset,offset+6)
  }
  return {...key,seq,atMs:seq*10,width:160,height:90,format:'gray8',pixels,...edits}
}

test('no foreign frame, non-monotone clock or expired view can resurrect an alert',()=>{
  const s=createVisualStream(key)
  const first=frame(1)
  assert.equal(s.push(first).kind,'baseline')
  first.pixels.fill(255)
  const u=s.push(frame(2,[3]))
  assert.deepEqual(u.alerts.map(a=>a.cell),[3])
  assert.ok(Object.isFrozen(u)&&Object.isFrozen(u.alerts)&&Object.isFrozen(u.alerts[0]))
  for(const name of ['runId','scope','epoch']){
    assert.equal(s.push(frame(3,[],{[name]:'other'})),undefined)
    assert.equal(s.read({...key,[name]:'other'},1000),undefined)
  }
  assert.equal(s.push(frame(2)),undefined)
  assert.equal(s.push(frame(3,[],{atMs:19})),undefined)
  assert.equal(s.read(key,19),undefined)
  assert.equal(s.read(key,20).latest,u)
  assert.equal(s.read(key,141),undefined)
  assert.equal(s.read(key,31),undefined)
  assert.equal(s.feedback(u.alerts[0],'important',31),false)
  s.close()
  assert.equal(s.push(frame(4)),undefined)
  assert.equal(s.read(key,150),undefined)
})

test('a delivered flash survives busy frames and protected history takes precedence',()=>{
  const s=createVisualStream({...key,protectedCells:[0]})
  s.push(frame(1))
  s.push(frame(2,[0]))
  s.push(frame(3,[0,2,4,5,6]))
  const all=[0,2,4,5,6,7,8,9,10]
  s.push(frame(4,all))
  s.push(frame(5,all))
  const snapshot=s.read(key,50)
  assert.equal(snapshot.latest.alerts.length,0)
  assert.equal(snapshot.recent.length,8)
  assert.equal(snapshot.recent[0].cell,0)
  assert.equal(snapshot.recent[0].atMs,20)
  for(let n=6;n<=55;n++)s.push(frame(n,all))
  assert.equal(s.read(key,550).recent.length,0)
})

test('feedback is local, single-use, reversible by reset and cannot mute a protected cell',()=>{
  const s=createVisualStream({...key,protectedCells:[3]})
  const other=createVisualStream(key)
  s.push(frame(1))
  const u=s.push(frame(2,[3,4,5]))
  const [p,a,b]=u.alerts
  assert.equal(p.cell,3)
  assert.ok(p.protected)
  assert.equal(s.feedback(p,'noise',20),false)
  assert.equal(other.feedback(a,'important',20),false)
  assert.equal(s.feedback({...a},'important',20),false)
  assert.equal(s.feedback(a,'noise',20),true)
  assert.equal(s.feedback(a,'noise',20),false)
  assert.equal(s.feedback(b,'important',20),true)
  const next=s.push(frame(3)).alerts
  assert.ok(next.find(e=>e.cell===a.cell).score<a.score)
  assert.ok(next.find(e=>e.cell===b.cell).score>b.score)
  let latest
  for(let i=4;i<24;i++)latest=s.push(frame(i,i%2?[]:[3,4]))
  assert.deepEqual(latest.alerts.map(a=>a.cell),[3])
  s.invalidate()
  assert.equal(s.read(key,230),undefined)
  assert.equal(s.push(frame(22)),undefined)
  assert.equal(s.push(frame(24)).kind,'gap')
  assert.equal(s.push(frame(25,[4])).alerts[0].score,a.score)
})

test('discontinuities, ambiguous motion and hard cuts never accept an old vote',()=>{
  for(const [kind,next] of [
    ['gap',frame(4)],['gap',frame(3,[],{atMs:130})],['gap',frame(3,[],{discontinuity:true})],
    ['gap',frame(3,[],{width:320,pixels:new Uint8Array(320*90)})],
    ['unknown',frame(3,[],{pixels:new Uint8Array(14400).fill(255,7200)})],
    ['cut',frame(3,[],{pixels:Uint8Array.from({length:14400},(_,i)=>Math.imul(i^111,0xa3d125df)>>>24)})]
  ]){
    const s=createVisualStream(key)
    s.push(frame(1))
    const alert=s.push(frame(2,[1])).alerts[0]
    const u=s.push(next)
    assert.equal(u.kind,kind)
    assert.equal(u.scene,2)
    assert.deepEqual(u.alerts,[])
    assert.equal(s.feedback(alert,'noise',next.atMs),false)
    assert.deepEqual(s.read(key,next.atMs).recent,[])
    const after=s.push({...next,seq:next.seq+1,atMs:next.atMs+10,discontinuity:false})
    assert.equal(after.kind,'still')
    assert.deepEqual(s.read(key,after.atMs).recent,[])
  }
})

test('slow sources are comparable while delivery freshness remains independent',()=>{
  const s=createVisualStream({...key,sourceFps:5})
  s.push(frame(1))
  assert.equal(s.read(key,150),undefined)
  const u=s.push(frame(2,[4],{atMs:210}))
  assert.equal(u.kind,'still')
  assert.equal(u.alerts[0].cell,4)
  assert.equal(s.read(key,331),undefined)
  assert.equal(s.push(frame(4,[],{atMs:410})).kind,'gap')
})

test('small HD details and equal-luma colour changes survive protected sampling',()=>{
  const width=1920,height=1080
  for(const format of ['gray8','rgba8','bgra8']){
    const gray=format==='gray8'
    const pixels=format==='rgba8'?new Uint8ClampedArray(width*height*4):new Uint8Array(width*height*(gray?1:4))
    const setPatch=(red,green)=>{
      for(let x=4;x<9;x++)for(let y=4;y<9;y++){
        const i=y*width+x
        if(gray)pixels[i]=red
        else pixels.set(format==='rgba8'?[red,green,0,255]:[0,green,red,255],4*i)
      }
    }
    const s=createVisualStream({...key,protectedCells:[0]})
    const push=n=>s.push(frame(n,[],{pixels,format,width,height}))
    if(!gray)setPatch(0,131)
    push(1)
    setPatch(255,0)
    const u=push(2)
    assert.equal(u.alerts.length,1)
    assert.equal(u.alerts[0].cell,0)
    assert.ok(u.alerts[0].protected)
    s.close()
  }
})

test('invalid frame shapes cannot train the stream or revive it during close',()=>{
  for(const options of [{sourceFps:0},{epoch:''},{protectedCells:[60]},{protectedCells:[1,2,3,4,5]}])
    assert.throws(()=>createVisualStream({...key,...options}),RangeError)
  const s=createVisualStream(key)
  s.push(frame(1))
  for(const patch of [{pixels:new Uint8Array(20)},{width:0},{format:'bgr24'},{seq:NaN},{atMs:Infinity}])
    assert.throws(()=>s.push(frame(2,[],patch)),RangeError)
  assert.equal(s.push(frame(2,[3])).alerts[0].cell,3)
  const f=frame(3)
  assert.equal(s.push({...f,get pixels(){s.close();return f.pixels}}),undefined)
  assert.equal(s.read(key,30),undefined)
})

test('the same pixels yield more continuous localization with fewer nuisance frames',()=>{
  const labels=Array.from(streamFixture({seed:31,fps:120}))
  const data=inputs(labels)
  const [raw,motion,adaptive]=modes.map(mode=>grade(labels,replay(mode,data,120).updates))
  assert.ok(motion.firstHits>raw.firstHits)
  assert.equal(adaptive.hits,adaptive.events)
  assert.equal(adaptive.hudHits,7)
  assert.ok(adaptive.localized>motion.localized)
  assert.ok(adaptive.falseFrames<motion.falseFrames*.4)
  assert.equal(adaptive.correctShift,adaptive.comparable)
  assert.equal(adaptive.gaps,1)
  assert.equal(adaptive.cuts,1)
})

test('the adapter skips stale, cross-scope or oversized hints and never truncates host text',async()=>{
  const s=createVisualStream(key)
  s.push(frame(1))
  s.push(frame(2,[3]))
  const signal=new AbortController().signal
  const step={runId:key.runId,step:1}
  let now=20,scope=key.scope,epoch=key.epoch,context='Host'
  const port=withVisualContext({
    async observe(){return {scope,revision:7,context,candidates:[],invalidated:signal}}
  },()=>({stream:s,epoch}),()=>now)
  const observe=(input=step)=>port.observe(input,'goal',signal)
  assert.match((await observe()).context,/^Host\nVisual hints/)
  assert.equal((await observe({...step,runId:'other'})).context,context)
  scope='other'
  assert.equal((await observe()).context,context)
  scope=key.scope
  epoch='other'
  assert.equal((await observe()).context,context)
  epoch=key.epoch
  context='x'.repeat(2048)
  assert.equal((await observe()).context,context)
  context='Host'
  now=141
  assert.equal((await observe()).context,context)
})

test('live frames do not trigger model calls, cancel a valid review or replace the receipt and readback',async()=>{
  for(const scenario of ['ok','denied','stale','unverified']){
    let stream,revision=0,seq=0,dispatches=0,reads=0,rechecks=0
    const requests=[],questions=[],events=[]
    function publish(runId){
      seq++
      stream.push(frame(seq,seq%2?[1]:[],{runId}))
    }
    class Device {
      async observe({runId}){
        if(!stream){
          stream=createVisualStream({...key,runId})
          publish(runId)
          publish(runId)
        }
        return {revision,scope:key.scope,context:'Host',candidates:revision?[]:[
          {key:'private-control',label:'Toggle map',detail:'local value'}
        ]}
      }
      current(ref){return ref.revision===revision&&ref.scope===key.scope}
      async revalidate(op){rechecks++;return this.current(op)}
      async dispatch(op){
        assert.ok(this.current(op))
        dispatches++
        revision++
        return {id:op.id,delivered:true,receipt:'private-result'}
      }
      async readback(op,receipt){
        reads++
        assert.equal(receipt,'private-result')
        return {id:op.id,revision,scope:key.scope,verified:scenario!=='unverified'}
      }
    }
    const port=withVisualContext(new Device(),()=>({stream,epoch:key.epoch}),()=>seq*10)
    const model=async req=>{requests.push(req);return req.choices.length?'1:1':'done'}
    const kernel=createKernel({
      port,model,planner:model,audit:e=>{events.push(e.phase)},
      approve:async question=>{
        questions.push(question.kind)
        for(let i=0;i<18;i++)publish(question.runId)
        if(scenario==='stale')revision++
        return {id:question.id,outcome:scenario==='denied'?'rejected':'allowed-once'}
      }
    })
    const result=await kernel.submit('Map')
    await kernel.close()
    stream.close()
    assert.equal(result.status,scenario==='ok'?'done':scenario)
    assert.deepEqual(questions,scenario==='ok'?['action','done']:['action'])
    assert.equal(requests.length,scenario==='ok'?4:2)
    assert.equal(requests[0].context,requests[1].context)
    assert.match(requests[0].context,/Changed 1\./)
    assert.doesNotMatch(JSON.stringify(requests),/private-|local value|pixels|epoch|feedback/)
    assert.deepEqual(requests[0].choices,['Toggle map'])
    const expected=Number(scenario==='ok'||scenario==='unverified')
    assert.equal(dispatches,expected)
    assert.equal(reads,expected)
    assert.equal(rechecks,expected)
    assert.equal(result.receipts,expected)
    assert.equal(result.verified,Number(scenario==='ok'))
    assert.equal(events.includes('verified'),scenario==='ok')
    assert.equal(events.includes('receipt'),!!expected)
    if(expected)assert.ok(events.indexOf('allowed')<events.indexOf('dispatch')&&events.includes('allowed'))
  }
})

test('a new quadrant survives familiar energy and exact overlap still needs protection',()=>{
  const watched=createVisualStream({...key,protectedCells:[0]}),ordinary=createVisualStream(key)
  for(let seq=1;seq<=32;seq++){
    const f=frame(seq,seq%2?[0]:[])
    ordinary.push(f)
    watched.push(f)
  }
  // A different mark at another spot, in the same 16 by 15 cell.
  const f=frame(33)
  f.pixels.fill(240,1600,1606)
  assert.equal(ordinary.push(f).alerts[0].cell,0)
  assert.equal(watched.push(f).alerts[0].cell,0)
  const repeat=frame(34)
  assert.equal(ordinary.push(repeat).alerts.length,0)
  assert.equal(watched.push(repeat).alerts[0].cell,0)
})
