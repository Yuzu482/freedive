// Public SDK contract with a private BGRA producer and an independent fake
// AX device. No GUI, network, timer-driven capture or model is needed.
import assert from 'node:assert/strict'
import {test} from 'node:test'
import {createVisualKernel,openDesktop} from '@freedive/core/desktop'

const goal = 'Press Inspector and verify Preview is checked'
function image(width,height) {
  const pixels = new Uint8Array(4*width*height)
  for (let i=3; i<pixels.length; i+=4) pixels[i]=255
  return {width,height,pixels}
}
const icon = image(16,12)
for (let i=0; i<192; i++) {
  const n = (i*79+Math.floor(i/17)*31)%197
  icon.pixels.set([n,230-n,160,255],4*i)
}
function draw(frame,x=20,y=16,scale=1) {
  for (let i=0; i<12*scale; i++) for (let j=0; j<16*scale; j++) {
    const k = 4*(Math.floor(i/scale)*16+Math.floor(j/scale))
    frame.pixels.set(icon.pixels.subarray(k,k+4),4*((i+y)*frame.width+x+j))
  }
  return frame
}
async function fixture(t) {
  const button = {ref:'private-button',role:'button',label:'Inspector',enabled:true}
  const marker = {ref:'private-check',role:'check',label:'Preview',checked:false,enabled:true}
  const rect = {ref:button.ref,x:12,y:8,width:44,height:28}
  const proof = {ref:marker.ref,x:28,y:48,width:52,height:24}
  const geometry = {width:128,height:80,rects:[rect,proof]}
  const reads=[], writes=[], questions=[], reports=[], events=[]
  const revocation = new AbortController()
  const app = {button,marker,rect,proof,geometry,controls:[button,marker],reads,writes,questions,reports,events,
    revocation,now:10,seq:0,granted:true,panel:false,scale:1}
  const session = await openDesktop({pid:42,transport:{
    async request(c) {
      const ack = {id:c.id,ok:true}
      if (c.op==='list') return {...ack,windows:[{window:'1',title:'Garden'},{window:'2',title:'Garden'}]}
      if (c.op==='read') {
        reads.push(c)
        app.read?.(reads.length)
        const snapshot = {revision:reads.length,controls:app.controls,panel:app.panel}
        if (c.observeGeometry) snapshot.geometry = app.geometry
        return {...ack,...structuredClone(snapshot)}
      }
      writes.push(c)
      if (app.write) app.write()
      else marker.checked = true
      return {...ack,delivered:true}
    },
    close(){},
  }})
  const options = {
    session,window:'1',epoch:'private-epoch',label:button.label,templateLabel:'Blue badge',template:structuredClone(icon),
    expect:{label:marker.label,checked:true},clock:()=>app.now,invalidated:revocation.signal,
    authorize:t=>app.granted && t.pid===42 && t.window==='1' && t.title==='Garden',
    async capture(target,signal) {
      app.target = target
      const s = app.scale
      const frame = {pid:42,window:'1',epoch:'private-epoch',seq:++app.seq,atMs:app.now+=20,
        format:'bgra8',...draw(image(128*s,80*s),20*s,16*s,s)}
      await app.frame?.(frame,signal)
      return frame
    },
    async approve(q,signal) {
      questions.push(q)
      return await app.approve?.(q,signal) ?? {id:q.id,outcome:'allowed-once'}
    },
    audit(e) { events.push(e); return app.audit?.(e) },
    onEffect:r=>reports.push(r),
  }
  let kernel
  app.options = options
  app.start = (extra={})=>kernel=createVisualKernel({...options,...extra})
  app.run = (extra={})=>app.start(extra).submit(goal)
  t.after(async()=>{
    await kernel?.close()
    await session.close()
    assert.doesNotMatch(JSON.stringify({events,reports}),/Inspector|Preview|Blue|Garden|AXPress|private-|pixels|geometry/)
    assert.ok(writes.length<=1)
    assert.ok(writes.every(c=>c.action==='visualPress' && c.ref==='private-button' &&
      c.revision===2 && !('x' in c || 'y' in c || 'pixels' in c || 'value' in c)))
  })
  return app
}

test('two matching frames, human approval, new frame and stable independent AX result',async t=>{
  const a = await fixture(t)
  const steps=[]
  a.read = n=>steps.push('read'+n)
  a.frame = f=>steps.push('frame'+f.seq)
  a.approve = q=>{
    steps.push(q.kind)
    a.options.template.pixels.fill(0)
    a.options.expect.checked=false
    a.now += 3000 // human review does not expire the fresh recheck
  }
  a.write = ()=>{ steps.push('write'); a.marker.checked=true; a.now+=1000 }
  const r = await a.run()
  assert.deepEqual([r.status,r.dispatched,r.receipts,r.verified],['done',1,1,1])
  assert.deepEqual(steps,['read1','frame1','frame2','action','read2','frame3','write','read3','read4','read5','done','read6'])
  assert.ok(a.reads.every(c=>c.observeGeometry===true && c.window==='1'))
  assert.equal(a.reports[0].reads,2)
  assert.equal(a.reports[0].verdict,'success')
  assert.deepEqual(a.target,{pid:42,window:'1',title:'Garden'})
  assert.ok(Object.isFrozen(a.target))
  const [q,done] = a.questions
  assert.equal(q.detail,'PID 42 · "Garden" [1] · Must Press Inspector → Preview = true\n'+
    'Visual match "Blue badge" (20, 16) 16×12 / 128×80 px. AXPress on the named button only.')
  assert.deepEqual(a.events.filter(e=>e.id===q.id).map(e=>e.phase),
    ['asked','allowed','released','dispatch','receipt','verified'])
  assert.deepEqual(a.events.filter(e=>e.id===done.id).map(e=>e.phase),['asked','allowed'])
  assert.doesNotMatch(JSON.stringify(q),/private-|pixels|geometry/)
})

test('logical AX geometry works at fractional and Retina scales, including uncheck',async t=>{
  for (const scale of [1.25,2]) {
    const a = await fixture(t)
    a.scale = scale
    a.marker.checked = true
    a.write = ()=>{ a.marker.checked = false }
    const r = await a.run({approvalLanguage:'zh',expect:{label:'Preview',checked:false}})
    assert.equal(r.status,'done')
    assert.match(a.questions[0].detail,/必须点击「Inspector」，核验「Preview」未勾选/)
    assert.match(a.questions[0].detail,/图样 "Blue badge"/)
  }
})

test('only an explicit low-risk named press and a separate checkbox may bind',async t=>{
  const a = await fixture(t)
  for (const opts of [
    {label:''},{label:undefined},{label:'Delete'},{label:'ＤＥＬＥＴＥ'},{templateLabel:'Confirm'},
    {templateLabel:'private\ntext'},{templateLabel:undefined},{expect:undefined},
    {expect:{label:'Inspector',checked:true}},{expect:{label:'Password',checked:false}},
    {expect:{label:'Preview',checked:1}},{template:image(16,12)},{template:{...icon,pixels:new Uint8Array(4)}},
    {scales:[0]},{epoch:''},{epoch:'x\n'},{model:async()=>''},{planner:async()=>''},{actions:[]},{capture:null},
  ]) assert.throws(()=>a.start(opts),{code:'invalid'})
  const template = structuredClone(icon)
  template.pixels[3]=0
  assert.throws(()=>a.start({template}),{code:'invalid'})
  assert.equal(a.reads.length,0)
  assert.equal(a.seq,0)
})

test('absent AX authority, modal, namesakes or untrustworthy geometry stop before capture',async t=>{
  for (const alter of [
    a=>a.granted=false, a=>a.panel=true, a=>a.geometry=undefined, a=>a.button.enabled=false,
    a=>a.button.label='INSPECTOR', a=>a.button.role='tab', a=>a.marker.checked=true,
    a=>a.controls.pop(), a=>a.proof.ref='foreign', a=>a.rect.x=-1, a=>a.proof.y=75,
    a=>a.rect.width=Infinity, a=>a.rect.y=NaN, a=>a.geometry.rects.pop(), a=>a.rect.y=30,
    a=>{a.controls.push({...a.button,label:'ＩＮＳＰＥＣＴＯＲ',ref:'third',enabled:false})
        a.geometry.rects.push({ref:'third',x:88,y:28,width:16,height:20})},
    a=>{a.controls.push({...a.button,label:'Other',ref:'third'})
        a.geometry.rects.push({ref:'third',x:25,y:17,width:4,height:4})},
  ]) {
    const a = await fixture(t)
    alter(a)
    const r = await a.run()
    assert.notEqual(r.status,'done',String(alter))
    assert.deepEqual([a.seq,a.questions.length,a.writes.length],[0,0,0],String(alter))
  }
})

test('foreign source and stale frame metadata fail before touching pixels',async t=>{
  for (const changes of [{pid:17},{window:'2'},{epoch:'another'},{format:'rgba8'},{seq:-1},{seq:NaN},
    {atMs:Infinity},{atMs:31},{atMs:9},{discontinuity:true},{discontinuity:'false'}]) {
    const a = await fixture(t)
    let touched=false
    a.frame = f=>{ Object.assign(f,changes); Object.defineProperty(f,'pixels',{get(){ touched=true }}) }
    const r = await a.run()
    assert.equal(r.status,'blocked')
    assert.deepEqual([touched,a.seq,a.questions.length,a.writes.length],[false,1,0,0])
  }
})

test('first two frames must agree and contain exactly one intact visible match within the named button',async t=>{
  for (const alter of [
    f=>f.seq++, f=>f.seq--, f=>f.atMs-=20, (f,a)=>a.now-=21, (f,a)=>a.now+=101,
    f=>draw(f,64,14), f=>draw(f,38,16), f=>f.pixels.fill(0),
    f=>{f.pixels.fill(0);draw(f,19,16)}, f=>{f.pixels.fill(0);draw(f,80,42)},
    f=>f.pixels[4*(16*128+20)+3]=0, f=>f.pixels[4*(16*128+20)]++,
    f=>Object.assign(f,draw(image(128,81))),f=>Object.assign(f,draw(image(256,160),40,32,2)),
    f=>f.pixels=f.pixels.subarray(1),f=>f.pixels=new Uint8Array(new SharedArrayBuffer(f.pixels.length)),
    ()=>{throw Error('private-camera-error')},
  ]) {
    const a = await fixture(t)
    a.frame = f=>{ if (f.seq===2) alter(f,a) }
    assert.equal((await a.run()).status,'blocked',String(alter))
    assert.deepEqual([a.questions.length,a.writes.length],[0,0])
  }
})

test('cropped window, translucent template hit and persistent partial occlusion never become actions',async t=>{
  for (const alter of [
    f=>Object.assign(f,draw(image(128,83))), f=>f.pixels[4*(16*128+20)+3]=0,
    f=>f.pixels.fill(255,4*(18*128+27),4*(18*128+28)),
    f=>{f.pixels.fill(0);draw(f,46,16)},
    f=>{f.pixels.fill(0);draw(f,32,52)},
  ]) {
    const a = await fixture(t)
    a.frame = alter
    assert.equal((await a.run()).status,'blocked',String(alter))
    assert.deepEqual([a.questions.length,a.writes.length],[0,0])
  }
})

test('denial, expiry, wrong question IDs and audit failure cannot release a visual press',async t=>{
  for (const alter of [
    a=>a.approve=q=>({id:q.id,outcome:'rejected'}),
    a=>a.approve=()=>({id:'other',outcome:'allowed-once'}),
    a=>a.audit=e=>e.phase!=='asked',a=>a.audit=e=>e.phase!=='released',a=>a.audit=e=>e.phase!=='dispatch',
    a=>a.audit=e=>{ if(e.phase==='released') a.now+=121 },
    a=>a.audit=e=>{ if(e.phase==='dispatch') a.now+=121 },
    a=>a.audit=e=>{ if(e.phase==='released') a.granted=false },
    a=>a.audit=e=>{ if(e.phase==='dispatch') a.revocation.abort() },
    a=>a.frame=f=>{ if(f.seq===3) a.granted=false },
  ]) {
    const a = await fixture(t)
    alter(a)
    const r = await a.run()
    assert.notEqual(r.status,'done',String(alter))
    assert.deepEqual([a.writes.length,r.verified],[0,0])
  }
})

test('the approved reference cannot survive replacement, movement, a modal or a changed indicator',async t=>{
  for (const alter of [
    a=>a.panel=true, a=>a.button.enabled=false,a=>a.button.label='Other',a=>a.marker.checked=true,
    a=>a.rect.x++,a=>a.proof.y--,a=>a.geometry.height++,a=>a.marker.enabled=false,
    a=>{a.button.ref=a.rect.ref='new-button'},a=>{a.marker.ref=a.proof.ref='new-check'},
    a=>{a.controls.push({...a.button,ref:'other'}); a.geometry.rects.push({...a.rect,x:72,ref:'other'})},
  ]) {
    const a = await fixture(t)
    a.approve = ()=>{ alter(a) }
    const r = await a.run()
    assert.notEqual(r.status,'done',String(alter))
    assert.deepEqual([a.questions.length,a.seq,a.writes.length],[1,2,0],String(alter))
    assert.ok(a.events.every(e=>e.phase!=='released'))
  }
})

test('postapproval capture must be new, timely, in sequence and at exactly the approved location',async t=>{
  for (const alter of [
    f=>f.seq++,f=>f.seq--,f=>f.epoch+='-restart',f=>f.window='2',f=>f.pid++,
    f=>f.atMs-=21, (f,a)=>a.now+=121, f=>f.discontinuity=true,
    f=>draw(f,74,16),f=>{f.pixels.fill(0);draw(f,21,16)},
    f=>f.pixels[4*(17*128+22)]++,f=>Object.assign(f,draw(image(256,160),40,32,2)),
  ]) {
    const a = await fixture(t)
    a.approve = ()=>{a.now+=2000}
    a.frame = f=>{ if (f.seq===3) alter(f,a) }
    assert.equal((await a.run()).status,'stale',String(alter))
    assert.deepEqual([a.questions.length,a.seq,a.writes.length],[1,3,0])
    assert.deepEqual(a.events.filter(e=>e.id===a.questions[0].id).map(e=>e.phase),['asked','allowed'])
  }
})

test('a receipt, disappearing badge or short-lived indicator is insufficient, and never causes a retry',async t=>{
  for (const alter of [
    a=>a.write=()=>{},a=>a.read=n=>{ if (n===4) a.marker.checked=false },
    a=>a.read=n=>{ if (n===4) a.proof.x++ },a=>a.read=n=>{ if (n===4) a.marker.ref=a.proof.ref='other' },
  ]) {
    const a = await fixture(t)
    alter(a)
    const r = await a.run()
    assert.deepEqual([r.status,r.dispatched,r.receipts,r.verified],['unverified',1,1,0])
    assert.deepEqual([a.questions.length,a.seq,a.writes.length],[1,3,1])
    assert.equal(a.events.some(e=>e.phase==='verified'),false)
    assert.equal(a.reports.length,1)
    assert.notEqual(a.reports[0].verdict,'success')
  }
})

test('late withdrawal after completion approval fails the final independent AX read',async t=>{
  const a = await fixture(t)
  a.approve = q=>{ if(q.kind==='done') a.marker.checked=false }
  const r = await a.run()
  assert.notEqual(r.status,'done')
  assert.deepEqual([r.verified,a.questions.length,a.seq,a.writes.length],[1,2,3,1])
})

test('replacing, stopping or revoking a task while capture is pending cannot release a late frame',async t=>{
  for (const mode of ['replace','stop','abort']) {
    const a = await fixture(t)
    const waiting = Promise.withResolvers(), late = Promise.withResolvers()
    a.frame = (f,signal)=>{
      if (f.seq===3) { waiting.resolve(signal); return late.promise }
    }
    const kernel = a.start()
    const pending = kernel.submit(goal)
    const signal = await waiting.promise
    const replacement = mode==='replace' ? kernel.replace('Another instruction') :
      mode==='stop' ? kernel.stop() : a.revocation.abort()
    late.resolve()
    assert.notEqual((await pending).status,'done')
    const next = await replacement
    if (mode==='replace') assert.notEqual(next.status,'done')
    assert.ok(signal.aborted || mode==='abort')
    assert.deepEqual([a.seq,a.questions.length,a.writes.length],[3,1,0])
  }
})

test('stopping before the first read cannot transfer the unused template to another task',async t=>{
  const a=await fixture(t)
  const kernel=a.start()
  const first=kernel.submit(goal)
  await kernel.stop()
  assert.notEqual((await first).status,'done')
  assert.notEqual((await kernel.submit('Another instruction')).status,'done')
  assert.deepEqual([a.seq,a.questions.length,a.writes.length],[0,0,0])
})

test('one capture epoch cannot be reused, and closing the kernel preserves host ownership of its session',async t=>{
  const a = await fixture(t)
  const kernel = a.start()
  assert.equal((await kernel.submit(goal)).status,'done')
  a.marker.checked=false
  assert.notEqual((await kernel.submit('Repeat')).status,'done')
  assert.deepEqual([a.seq,a.writes.length],[3,1])
  await kernel.close()
  const tree = await a.options.session.inspect('1',a.options.authorize)
  assert.equal(tree.controls.length,2)
  assert.doesNotMatch(JSON.stringify(tree),/private-|geometry|rects|ref/)
})
