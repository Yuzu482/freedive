// Public desktop API only. The device exposes no business controls. The host
// renders the whole window and derives the outcome from an independent patch.
import assert from 'node:assert/strict'
import {test} from 'node:test'
import {createCanvasKernel,openDesktop} from '@freedive/core/desktop'

const goal='Press Inspector and verify Preview'
function image(width,height) {
  const pixels=new Uint8Array(width*height*4)
  for (let i=3; i<pixels.length; i+=4) pixels[i]=255
  return {width,height,pixels}
}
function icon(seed) {
  const tile=image(16,16)
  for (let i=0; i<256; i++) {
    const n=(i*(47+seed*16)+Math.floor(i/17)*29)%193
    tile.pixels.set([n,230-n,seed*68,255],4*i)
  }
  return tile
}
const action=icon(1), off=icon(2), on=icon(3)
function draw(frame,tile,x,y,s=1) {
  const {width,height,pixels}=tile
  for (let i=0; i<height*s; i++) for (let j=0; j<width*s; j++) {
    const k=4*(Math.floor(i/s)*width+Math.floor(j/s))
    frame.pixels.set(pixels.subarray(k,k+4),4*((y+i)*frame.width+x+j))
  }
}
function change(frame,x,y,channel=0,value=1) {
  frame.pixels[4*(y*frame.width+x)+channel]^=value
}

async function fixture(t,s=1) {
  const clicks=[],questions=[],audit=[],unexpected=[]
  const app={clicks,questions,audit,commands:[],seq:0,now:50,x:44,y:88,mx:192,my:136}
  const frame=image(320*s,240*s)
  let revision=0
  const session=await openDesktop({pid:42,transport:{
    async request(c) {
      app.commands.push(c)
      const ack={id:c.id,ok:true}
      if (c.op==='list') return {...ack,windows:[{window:'1',title:'Garden'}]}
      if (c.op==='validateCanvas') return {...ack,valid:true,...app.validate?.(c)}
      if (c.op==='read' && c.observeCanvas) return {...ack,revision:++revision,panel:false,controls:[],
        canvas:{ref:'guard1',width:320,height:240,foreground:false},...app.observe?.(revision)}
      unexpected.push(c.op)
      throw Error('unexpected command')
    }, close(){},
  }})
  const area={x:176*s,y:120*s,width:48*s,height:48*s}
  const options=app.options={
    session,goal,window:'1',epoch:'private-epoch',mode:'host',timeoutMs:9000,
    button:{label:'Inspector',template:structuredClone(action),area:{x:32*s,y:72*s,width:64*s,height:48*s}},
    before:{label:'Idle',template:structuredClone(off),area:{...area}},
    after:{label:'Preview',template:structuredClone(on),area:{...area}},
    scales:[s],clock:()=>app.now,
    authorize:t=>t.pid===42 && t.window==='1' && t.title==='Garden',
    async capture() {
      // Reuse the buffer, just as a live producer would. A distant animation
      // is unrelated to both patches, even when the action never takes effect.
      const seq=++app.seq
      const active=clicks.length>0
      const pose={x:app.x,y:app.y,mx:app.mx,my:app.my,marker:active ? on : off}
      app.pose?.(pose,seq)
      frame.pixels.fill(0)
      for (let i=3; i<frame.pixels.length; i+=4) frame.pixels[i]=255
      draw(frame,action,pose.x*s,pose.y*s,s)
      if (pose.marker) draw(frame,pose.marker,pose.mx*s,pose.my*s,s)
      change(frame,300*s,160*s,0,seq)
      app.alter?.(frame,seq)
      return {...frame,pid:42,window:'1',epoch:'private-epoch',format:'bgra8',seq,atMs:app.now+=24}
    },
    async press(q) { clicks.push(q); return {id:q.id,seq:q.seq,delivered:true} },
    async approve(q) { questions.push(q); return {id:q.id,outcome:'allowed-once'} },
    audit(e) { audit.push(e);app.event?.(e) },
  }
  let kernel
  app.start=()=>kernel=createCanvasKernel(options)
  app.run=()=>app.start().submit(goal)
  t.after(async()=>{
    await kernel?.close()
    await session.close()
    assert.deepEqual(unexpected,[])
    assert.equal(clicks.length<=1,true)
    assert.doesNotMatch(JSON.stringify(audit),/private-|Garden|Inspector|Idle|Preview|pixels|guard1/)
  })
  return app
}

test('the actual unique match sets the point across native, fractional and Retina frames',async t=>{
  for (const [scale,x,y] of [[1,36,76],[1.25,64,96],[2,48,84]]) {
    const a=await fixture(t,scale)
    a.x=x
    a.y=y
    const r=await a.run()
    assert.deepEqual([r.status,r.dispatched,r.verified],['done',1,1])
    assert.ok(a.seq>=7)
    assert.deepEqual(a.clicks.map(q=>[q.x,q.y]),[[(x+8)*scale,(y+8)*scale]])
    assert.deepEqual(a.questions.map(q=>q.kind),['action','done'])
  }
})

test('copied templates and regions survive caller mutation and a shared capture buffer',async t=>{
  const a=await fixture(t)
  const kernel=a.start()
  for (const item of [a.options.button,a.options.before,a.options.after]) {
    item.template.pixels.fill(0)
    item.area.x=0
  }
  a.options.scales[0]=2
  assert.equal((await kernel.submit(goal)).status,'done')
})

test('malformed, overlapping and unusable templates cannot create a canvas binding',async t=>{
  const a=await fixture(t)
  const config=structuredClone({button:a.options.button,before:a.options.before,after:a.options.after})
  for (const alter of [
    p=>p.button.area={x:150,y:90,width:64,height:48},
    p=>p.after.area.y++,
    p=>p.before.area=p.after.area={x:0,y:64,width:NaN,height:64},
    p=>p.button.area.x=-1,
    p=>p.button.area.y=72.5,
    p=>p.button.area.height=8,
    p=>p.button.template.pixels[3]=254,
    p=>p.before.template=image(16,16),
    p=>p.after.template.pixels[7]=0,
    p=>p.after.template.pixels=new Uint8Array(0),
  ]) {
    const items=structuredClone(config)
    alter(items)
    Object.assign(a.options,items)
    assert.throws(()=>a.start(),{code:'invalid'},String(alter))
  }
  assert.equal(a.seq,0)
})

test('initial satisfaction, missing evidence, dual interpretations and off-region targets block approval',async t=>{
  for (const alter of [
    a=>a.pose=p=>p.marker=on,
    a=>a.pose=p=>p.marker=undefined,
    a=>a.x=20,
    a=>a.mx=214,
    a=>a.options.after.template=structuredClone(off),
    a=>{ a.options.after.template=structuredClone(off); change(a.options.after.template,4,4) },
    a=>{
      // Two different edge pixels are too little evidence for a new state,
      // even if both fast search probes happen to sample those pixels.
      a.options.after.template=structuredClone(off)
      const old=a.options.before.template
      change(old,0,0,0,64)
      change(old,14,15,0,64)
      a.pose=p=>p.marker=old
    },
    a=>a.alter=f=>change(f,48,90,3,1),
    a=>a.alter=f=>change(f,198,139,3,1),
    a=>a.alter=f=>change(f,49,96,0,200),
    a=>a.alter=f=>change(f,199,144,2,200),
  ]) {
    const a=await fixture(t)
    alter(a)
    const r=await a.run()
    assert.notEqual(r.status,'done',String(alter))
    assert.equal(a.questions.length+a.clicks.length,0,String(alter))
  }
})

test('a second near match elsewhere vetoes a local button, a status or a scaled variant',async t=>{
  for (const [tile,s] of [[action,1],[off,1],[on,1],[action,1.25],[off,2]]) {
    const a=await fixture(t)
    a.options.scales=[1,1.25,2]
    a.alter=f=>{
      draw(f,tile,244,160,s)
      change(f,247,163,2,200)
    }
    assert.notEqual((await a.run()).status,'done')
    assert.equal(a.clicks.length+a.questions.length,0)
  }
})

test('a second near copy with both edge probes covered cannot authorize an action',async t=>{
  for (const tile of [action,off]) {
    const a=await fixture(t)
    a.alter=f=>{
      draw(f,tile,240,120)
      change(f,240,120,0,64)
      change(f,254,135,0,64)
    }
    assert.notEqual((await a.run()).status,'done')
    assert.equal(a.questions.length+a.clicks.length,0)
  }
})

test('a moved target or altered local context invalidates a previously matched location',async t=>{
  for (const [seq,alter] of [
    [2,a=>a.pose=(p,n)=>{ if(n===2) p.x++ }],
    [2,a=>a.alter=(f,n)=>{ if(n===2) change(f,41,88) }],
    [3,a=>a.pose=(p,n)=>{ if(n===3) p.my-- }],
    [3,a=>a.alter=(f,n)=>{ if(n===3) change(f,50,96) }],
    [3,a=>a.alter=(f,n)=>{ if(n===3) change(f,200,143) }],
    [3,a=>a.alter=(f,n)=>{ if(n===3) change(f,198,154) }],
  ]) {
    const a=await fixture(t)
    alter(a)
    assert.notEqual((await a.run()).status,'done')
    assert.equal(a.seq,seq)
    assert.equal(a.questions.length,seq===3?1:0)
    assert.equal(a.clicks.length,0)
  }
})

test('one delayed update may settle with the original target and a new stable marker',async t=>{
  const a=await fixture(t)
  a.pose=(p,n)=>{ if(n===4) p.marker=off }
  const r=await a.run()
  assert.deepEqual([r.status,r.receipts,r.verified],['done',1,1])
  assert.ok(a.seq>=8)
})

test('a changing distant background with the old marker proves nothing',async t=>{
  const a=await fixture(t)
  a.pose=p=>p.marker=off
  const r=await a.run()
  assert.deepEqual([r.status,r.dispatched,r.receipts,r.verified],['unverified',1,1,0])
  assert.equal(a.questions.length,1)
})

test('a new marker cannot verify a shifted target, an overlay, a rollback or a second copy',async t=>{
  for (const alter of [
    a=>a.pose=(p,n)=>{ if(n>3) p.y++ },
    a=>a.pose=(p,n)=>{ if(n>3) p.mx++ },
    a=>a.pose=(p,n)=>{ if(n===5) p.marker=off },
    a=>a.alter=(f,n)=>{ if(n>3) change(f,62,100) },
    a=>a.alter=(f,n)=>{ if(n>3) change(f,205,134) },
    a=>a.alter=(f,n)=>{ if(n===5) change(f,200,144) },
    a=>a.alter=(f,n)=>{ if(n>3) draw(f,off,248,156) },
  ]) {
    const a=await fixture(t)
    alter(a)
    const r=await a.run()
    assert.deepEqual([r.dispatched,r.receipts,r.verified],[1,1,0],String(alter))
    assert.notEqual(r.status,'done')
    assert.equal(a.questions.length,1)
  }
})

test('one approved press with a bound goal, fresh native guard, correlated receipt and private audit',async t=>{
  const a=await fixture(t)
  const effects=[]
  a.options.onEffect=e=>effects.push(e)
  a.options.approvalLanguage='zh'
  const k=a.start()
  assert.throws(()=>createCanvasKernel(a.options),{code:'busy'})
  await assert.rejects(a.options.session.inspect('1',()=>true),{code:'busy'})
  const r=await k.submit(goal)
  assert.deepEqual([r.status,r.dispatched,r.receipts,r.verified],['done',1,1,1])
  const [q,finish]=a.questions
  assert.equal(q.goal,goal)
  assert.match(q.detail,/画布 "Inspector" \(52, 96\).*"Idle" → "Preview".*仅在此窗口单击一次/u)
  assert.notEqual(q.id,finish.id)
  const checks=a.commands.filter(c=>c.op==='validateCanvas')
  assert.deepEqual(checks.map(c=>c.revision),[1,2,3,4,5,6,7])
  assert.deepEqual(checks[2],{
    id:7,pid:42,op:'validateCanvas',window:'1',revision:3,ref:'guard1',frameWidth:320,frameHeight:240,
    box:{x:44,y:88,width:16,height:16},resultBox:{x:192,y:136,width:16,height:16},
  })
  assert.deepEqual(a.clicks,[{id:q.id,pid:42,window:'1',epoch:'private-epoch',seq:3,atMs:122,
    width:320,height:240,x:52,y:96}])
  assert.ok(Object.isFrozen(a.clicks[0]))
  assert.deepEqual(a.audit.filter(e=>e.id===q.id).map(e=>e.phase),
    ['asked','allowed','released','dispatch','receipt','verified'])
  assert.deepEqual(a.audit.filter(e=>e.id===finish.id).map(e=>e.phase),['asked','allowed'])
  assert.deepEqual(effects,[{action:'canvasPress',verdict:'success',reads:2}])
  assert.doesNotMatch(JSON.stringify(a.audit),/"(?:x|y|goal|title|label|pid|window|detail|ref)"/u)
  assert.notEqual((await k.submit(goal)).status,'done')
  assert.equal(a.clicks.length,1)
  assert.equal(effects.length,1)
  assert.equal(a.audit.at(-1).verdict,undefined)
})

test('a mismatched task, missing consent or invalid surface never triggers capture',async t=>{
  for (const setup of [
    a=>a.options.goal='A different request',
    a=>a.options.authorize=()=>false,
    a=>a.options.invalidated=AbortSignal.abort(),
    a=>a.observe=()=>({canvas:null}),
    a=>a.observe=()=>({panel:true}),
    a=>a.observe=()=>({regions:[]}),
    a=>a.observe=()=>({controls:[{ref:'ax',role:'button',label:'Inspector',enabled:true}]}),
    a=>a.observe=()=>({canvas:{ref:'wrong ref',width:320,height:240,foreground:false}}),
  ]) {
    const a=await fixture(t)
    setup(a)
    assert.notEqual((await a.run()).status,'done')
    assert.deepEqual([a.seq,a.clicks.length,a.questions.length],[0,0,0],String(setup))
  }
})

test('no raw point, alternate provider, unnamed or sensitive goal binding',async t=>{
  const a=await fixture(t)
  for (const extra of [{mode:'mouse'},{goal:''},{goal:undefined},{x:52},{point:{}},{actions:[]},
    {planner:async()=>1},{model:async()=>1},{epoch:''},{press:undefined},{timeoutMs:0},
    {button:{...a.options.button,label:'Delete'}},{after:{...a.options.after,label:'idle'}}])
    assert.throws(()=>createCanvasKernel({...a.options,...extra}),{code:'invalid'})
  assert.equal(a.seq,0)
})

test('two individually fresh images too far apart cannot be offered together',async t=>{
  const a=await fixture(t)
  const read=a.options.capture
  a.options.capture=async (...args)=>{
    if (a.seq===1) a.now+=100
    return read(...args)
  }
  const r=await a.run()
  assert.deepEqual([r.status,a.seq,a.questions.length,r.dispatched],['blocked',2,0,0])
})

test('source and freshness changes after approval cannot reach the receiver',async t=>{
  for (const change of [
    f=>f.pid++,f=>f.window='2',f=>f.epoch='new',f=>f.seq++,f=>f.seq--,f=>f.discontinuity=true,
    f=>f.atMs+=1,f=>f.atMs-=30,f=>f.width++,f=>f.format='rgba8',f=>f.pixels=new Uint8Array(0),
    (f,a)=>a.now+=121,(f,a)=>a.now-=1,
  ]) {
    const a=await fixture(t)
    const capture=a.options.capture
    a.options.capture=async (...args)=>{
      const frame=await capture(...args)
      if (frame.seq===3) change(frame,a)
      return frame
    }
    const r=await a.run()
    assert.deepEqual([r.status,a.questions.length,r.dispatched,a.clicks.length],['stale',1,0,0],String(change))
  }
})

test('recheck window identity, revision, foreground, approval ID, native bounds and lease at release',async t=>{
  const guard={ref:'guard1',width:320,height:240,foreground:false}
  for (const setup of [
    a=>a.observe=n=>n===3 && {canvas:{...guard,foreground:true}},
    a=>a.observe=n=>n===3 && {canvas:{...guard,ref:'guard2'}},
    a=>a.observe=n=>n===3 && {canvas:{...guard,width:319}},
    a=>a.observe=n=>n===3 && {revision:2},
    a=>a.validate=c=>c.revision===3 && {valid:false},
    a=>a.validate=c=>c.revision===3 && {valid:true,verified:true},
    a=>a.validate=c=>c.revision===3 && {id:9001},
    a=>a.options.approve=async()=>({id:'foreign',outcome:'allowed-once'}),
    a=>a.options.approve=async q=>({id:q.id,outcome:'rejected'}),
    a=>a.event=e=>{if(e.phase==='dispatch') a.now+=121},
    a=>a.event=e=>{if(e.phase==='released') throw Error('audit unavailable')},
  ]) {
    const a=await fixture(t)
    setup(a)
    const r=await a.run()
    assert.notEqual(r.status,'done',String(setup))
    assert.deepEqual([r.dispatched,r.receipts,a.clicks.length],[0,0,0])
  }
})

test('a lost, foreign or self-verifying receipt poisons the session and cannot trigger a retry',async t=>{
  for (const extra of [{seq:0},{id:'foreign'},{delivered:false},{verified:true},null]) {
    const a=await fixture(t)
    const press=a.options.press
    a.options.press=async (...args)=>{
      const receipt=await press(...args)
      if (!extra) throw Error('connection lost')
      return {...receipt,...extra}
    }
    const k=a.start(),r=await k.submit(goal)
    assert.equal(r.status,'unverified')
    assert.deepEqual([r.dispatched,r.receipts,r.verified,a.seq],[1,0,0,3])
    assert.equal(a.audit.at(-1).verdict,'unknown')
    await k.close()
    assert.throws(()=>createCanvasKernel(a.options),{code:'unverified'})
  }
})

test('loss before or during completion cannot convert an earlier positive reading to success',async t=>{
  for (const lost of [4,5,6,7]) {
    const a=await fixture(t)
    const effects=[]
    a.options.onEffect=e=>effects.push(e.verdict)
    a.pose=(p,n)=>{ if(n===lost) p.marker=off }
    // Before the first positive an old state is allowed, a dropped frame is not.
    if (lost===4) a.observe=n=>n===lost && {canvas:null}
    const k=a.start(),r=await k.submit(goal)
    assert.deepEqual([r.status==='done',r.dispatched,r.receipts,r.verified],[false,1,1,Number(lost>5)])
    assert.deepEqual(effects,['unknown'])
    assert.equal(a.audit.at(-1).verdict,'unknown')
    await k.close()
    assert.throws(()=>createCanvasKernel(a.options),{code:'unverified'})
  }
})

test('cancel, replace and revoke while awaiting a frame discard all late input',async t=>{
  for (const action of ['stop','replace','revoke']) {
    const a=await fixture(t)
    const entered=Promise.withResolvers(), pending=Promise.withResolvers(), invalid=new AbortController()
    a.options.invalidated=invalid.signal
    const read=a.options.capture
    a.options.capture=async (...args)=>{
      const frame=await read(...args)
      if (frame.seq===3) { entered.resolve(); await pending.promise }
      return frame
    }
    const k=a.start(),run=k.submit(goal)
    await entered.promise
    const next=action==='stop'?k.stop():action==='replace'?k.replace('Cancel this task'):invalid.abort()
    assert.notEqual((await run).status,'done')
    if (next) assert.notEqual((await next)?.status,'done')
    pending.resolve()
    await k.close()
    assert.equal(a.clicks.length,0)
    assert.equal(a.questions.length,1)
  }
})

test('a session close during a sent click waits for the receiver and forbids new evidence',async t=>{
  const a=await fixture(t)
  const enter=Promise.withResolvers(),reply=Promise.withResolvers()
  a.options.press=async (q,signal)=>{
    a.clicks.push(q)
    enter.resolve(signal)
    await reply.promise
    return {id:q.id,seq:q.seq,delivered:true}
  }
  const k=a.start(),run=k.submit(goal)
  const signal=await enter.promise
  let drained=false
  const closing=a.options.session.close().then(()=>{drained=true})
  assert.equal(signal.aborted,true)
  await Promise.resolve()
  assert.equal(drained,false)
  reply.resolve()
  const r=await run
  await closing
  assert.deepEqual([r.status==='done',r.dispatched,r.receipts,r.verified,a.seq],[false,1,1,0,3])
  assert.equal(drained,true)
})

test('a panel appearing inside any capture invalidates even a perfect fresh frame',async t=>{
  for (const n of [1,2,3,4,5,6,7]) {
    const a=await fixture(t)
    let panel=false
    const capture=a.options.capture
    a.options.capture=async (...args)=>{
      const f=await capture(...args)
      if (f.seq===n) panel=true
      return f
    }
    a.observe=()=>({panel})
    a.validate=()=>({valid:!panel})
    const r=await a.run()
    assert.notEqual(r.status,'done')
    assert.deepEqual([a.seq,r.dispatched,r.receipts,r.verified],[n,Number(n>3),Number(n>3),Number(n>5)])
    assert.equal(a.questions.length,Number(n>2)+Number(n>6))
    assert.equal(a.audit.at(-1).verdict,n>3 ? 'unknown' : undefined)
  }
})

test('a rejected effect observer cannot crash an already confirmed session',async t=>{
  const a=await fixture(t)
  a.options.onEffect=async()=>{throw Error('ignored advisory failure')}
  assert.equal((await a.run()).status,'done')
  await new Promise(resolve=>setImmediate(resolve))
})

test('replacement during an in-flight action retires the surface and isolates both audit trails',async t=>{
  const a=await fixture(t)
  const entered=Promise.withResolvers(),complete=Promise.withResolvers()
  a.options.press=async (q,signal)=>{
    a.clicks.push(q)
    entered.resolve(signal)
    await complete.promise
    return {id:q.id,seq:q.seq,delivered:true}
  }
  const k=a.start(),first=k.submit(goal)
  const signal=await entered.promise
  const second=k.replace('New intention')
  assert.equal(signal.aborted,true)
  complete.resolve()
  const [a1,a2]=await Promise.all([first,second])
  assert.deepEqual([a1.status,a1.dispatched,a1.receipts,a1.verified],['replaced',1,1,0])
  assert.notEqual(a2.status,'done')
  assert.equal(a2.dispatched,0)
  assert.deepEqual(a.audit.filter(e=>e.phase==='finished').map(e=>[e.runId,e.verdict]),
    [[a1.runId,'unknown'],[a2.runId,undefined]])
})
