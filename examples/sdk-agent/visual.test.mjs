// No GUI, screenshots or model calls. Simulate an authorized window and BGRA producer.
import assert from 'node:assert/strict'
import {test} from 'node:test'
import {createVisualFallback, DesktopError, openDesktop} from '@freedive/core/desktop'

function image(width,height) {
  const pixels = new Uint8Array(width*height*4)
  for (let i=3; i<pixels.length; i+=4) pixels[i] = 255
  return {width,height,pixels}
}
const icon = image(16,12)
for (let i=0; i<icon.width*icon.height; i++) {
  const n = (i*79+Math.floor(i/17)*31)%197
  icon.pixels.set([n,230-n,160,255],4*i)
}
function draw(frame,x=18,y=15,scale=1,phase=0) {
  const w = Math.round(icon.width*scale), h = Math.round(icon.height*scale)
  for (let row=0; row<h; row++) for (let col=0; col<w; col++) {
    const src = 4*(Math.floor((row+phase)/scale)*icon.width+Math.floor((col+phase)/scale))
    frame.pixels.set(icon.pixels.subarray(src,src+4),4*((y+row)*frame.width+x+col))
  }
  return frame
}
function picture(seq,changes={}) {
  return {...image(128,80),pid:17,window:'1',epoch:'capture-A',seq,atMs:seq*30,
    format:'bgra8',...changes}
}
async function setup(t,options={}) {
  const app = {now:0,panel:false,controls:[],granted:true,commands:[]}
  const session = await openDesktop({pid:17,transport:{
    async request(command) {
      app.commands.push(command)
      const {op,id} = command
      if (op==='list') return {id,ok:true,windows:[{window:'1',title:'Art'},{window:'2',title:'Art'}]}
      assert.equal(op,'read')
      assert.equal(command.window,'1')
      app.onRead?.()
      return {id,ok:true,revision:id,panel:app.panel,controls:app.controls}
    },
    close() {},
  }})
  const config = {session,window:'1',epoch:'capture-A',template:icon,clock:()=>app.now,
    authorize:target=>app.granted && target.pid===17 && target.window==='1' && target.title==='Art',
    ...options}
  const watcher = createVisualFallback(config)
  function observe(frame,signal) {
    app.now = frame.atMs
    return watcher.observe(frame,signal)
  }
  t.after(async ()=>{
    watcher.close()
    await session.close()
    assert.ok(app.commands.every(c=>c.op==='list' || c.op==='read'))
  })
  return {app,watcher,session,observe,config}
}

test('visual fallback locates unique window pixels at integer and fractional scale without handles',async t=>{
  const {observe} = await setup(t)
  for (const [i,scale] of [.75,1,1.25,1.5,2,.75,1.25,1.5].entries()) {
    const frame = draw(picture(i),18,15,scale,i<5 ? 0 : .5)
    // An occluded pixel cannot change the verdict or leak pixels into the hint.
    frame.pixels.fill(255,4*(15*frame.width+18),4*(15*frame.width+19))
    const hint = await observe(frame)
    assert.deepEqual(hint,{kind:'located',seq:i,atMs:i*30,revision:i+2,
      box:{x:18,y:15,width:16*scale,height:12*scale}})
    assert.ok(Object.isFrozen(hint) && Object.isFrozen(hint.box))
  }
})

test('controls and modal panels take precedence, including disabled and duplicated labels',async t=>{
  const {app,observe,config} = await setup(t)
  const button = {ref:'b',role:'button',label:'Other',enabled:true}
  app.controls = [button]
  assert.equal(await observe(draw(picture(1))),undefined)
  const target = createVisualFallback({...config,label:'Game UI'})
  t.after(()=>target.close())
  const read = i=>{ app.now = i*30; return target.observe(draw(picture(i))) }
  assert.equal((await read(2)).kind,'located')
  app.controls.push({...button,ref:'c',label:'ＧＡＭＥ   ui',enabled:false})
  assert.equal(await read(3),undefined)
  app.controls.push({...button,ref:'d',label:'Game UI'})
  assert.equal(await read(4),undefined)
  app.panel = true
  app.controls = []
  assert.equal(await read(5),undefined)
})

test('foreign window, process, generation, future and stale frames fail before pixel access',async t=>{
  const {app,watcher,config} = await setup(t)
  assert.throws(()=>createVisualFallback({...config,window:'2'}),
    e=>e instanceof DesktopError && e.code==='stale')
  for (const changes of [{window:'2'},{pid:18},{epoch:'capture-B'},{atMs:1},{atMs:-1},
    {seq:NaN},{format:'rgba8'}]) {
    const frame = picture(0,changes)
    Object.defineProperty(frame,'pixels',{get(){ throw Error('foreign pixel read') }})
    assert.equal(await watcher.observe(frame),undefined)
  }
  app.now = 121
  assert.equal(await watcher.observe(draw(picture(0))),undefined)
  app.granted = false
  assert.equal(await watcher.observe(draw(picture(4))),undefined)
  assert.equal(app.commands.length,1)
})

test('post-read expiry, grant withdrawal, abort and close suppress pending hints',async t=>{
  const invalidated = new AbortController()
  const {observe,app} = await setup(t,{invalidated:invalidated.signal})
  app.onRead = ()=>{ app.now += 121 }
  assert.equal(await observe(draw(picture(1))),undefined)
  app.onRead = ()=>{ app.granted = false }
  assert.equal(await observe(draw(picture(6))),undefined)
  app.granted = true
  const signal = new AbortController()
  app.onRead = ()=>signal.abort()
  assert.equal(await observe(draw(picture(7)),signal.signal),undefined)
  app.onRead = ()=>invalidated.abort()
  assert.equal(await observe(draw(picture(8))),undefined)
  assert.equal(await observe(draw(picture(9))),undefined)
  assert.equal(app.commands.length,5)
})

test('a reused buffer cannot substitute a frame, concurrent reads retire the old hint',async t=>{
  const {app,observe,session} = await setup(t)
  const frame = draw(picture(0))
  app.onRead = ()=>frame.pixels.fill(0)
  assert.equal((await observe(frame)).kind,'located')
  const old = observe(draw(picture(1)))
  assert.equal(await observe(draw(picture(2))),undefined)
  assert.equal(await old,undefined)
  assert.equal((await observe(draw(picture(3)))).kind,'located')
  await session.close()
  assert.equal(await observe(draw(picture(4))),undefined)
})

test('flat templates, malformed planes and competing hits across scales abstain',async t=>{
  const {config,observe} = await setup(t)
  const flat = createVisualFallback({...config,template:image(12,12)})
  assert.equal(await flat.observe(picture(0)),undefined)
  flat.close()
  assert.throws(()=>createVisualFallback({...config,scales:[.1]}),e=>e.code==='invalid')
  assert.equal(await observe(picture(1,{pixels:new Uint8Array(1)})),undefined)
  assert.equal(await observe(picture(2,{pixels:new Uint8Array(new SharedArrayBuffer(128*80*4))})),undefined)
  assert.equal(await observe(draw(draw(picture(3)),74,44)),undefined)
  assert.equal(await observe(draw(draw(picture(4)),74,44,1.5)),undefined)
  assert.equal(await observe(picture(5)),undefined)
})

test('only two stable post-change observations emit a single read-only difference hint',async t=>{
  const {observe} = await setup(t)
  assert.equal((await observe(draw(picture(1)))).kind,'located')
  assert.equal(await observe(picture(2)),undefined)
  assert.equal(await observe(picture(3,{atMs:61})),undefined)
  assert.deepEqual(await observe(picture(4)),{
    kind:'changed',seq:4,atMs:120,revision:5,box:{x:18,y:15,width:16,height:12}})
  assert.equal(await observe(picture(5)),undefined)
  assert.equal((await observe(draw(picture(6)))).kind,'located')
  assert.equal(await observe(picture(7)),undefined)
  assert.equal((await observe(draw(picture(8)))).kind,'located')
})

test('discontinuity, scene noise, old frames and ambiguity sever before/after evidence',async t=>{
  const {observe} = await setup(t)
  for (const [i,make] of [
    n=>picture(n,{discontinuity:true}),
    n=>picture(n+1),
    n=>picture(n,{width:120,pixels:image(120,80).pixels}),
    n=>picture(n-1),
    n=>draw(draw(picture(n)),64,50),
    n=>picture(n,{pixels:image(128,80).pixels.fill(220)}),
    n=>{ const f=picture(n); f.pixels.fill(255,4*(14*128+18),4*(14*128+34)); return f },
  ].entries()) {
    const n = i*10
    assert.equal((await observe(draw(picture(n)))).kind,'located')
    assert.equal(await observe(picture(n+1)),undefined)
    assert.equal(await observe(make(n+2)),undefined)
    assert.equal(await observe(picture(n+3)),undefined)
    assert.equal(await observe(picture(n+4)),undefined)
  }
})


test('a late inspection cannot combine a fresh after frame with an expired before frame',async t=>{
  const {observe,app} = await setup(t)
  assert.equal((await observe(draw(picture(1)))).kind,'located')
  assert.equal(await observe(picture(2)),undefined)
  app.onRead = ()=>{ app.now += 61 }
  assert.equal(await observe(picture(3)),undefined)
})

test('a nearby moving patch, unrelated activity, and a changing occluder cannot confirm the target',async t=>{
  const {observe} = await setup(t)
  assert.equal((await observe(draw(picture(1)))).kind,'located')
  // Keep the same unique icon, with an unrelated patch blinking in the corner.
  const unrelated = draw(picture(2))
  unrelated.pixels.fill(240,0,4*30)
  assert.equal((await observe(unrelated)).kind,'located')
  assert.equal((await observe(draw(picture(3),20,16))).box.x,20)
  assert.equal(await observe(picture(4)),undefined)
  const noise = picture(5)
  for (let y=16; y<21; y++) noise.pixels.fill(100,4*(y*noise.width+20),4*(y*noise.width+36))
  assert.equal(await observe(noise),undefined)
  assert.equal(await observe(picture(6)),undefined)
})

// Independently rasterize a fractional-scale icon with a direct 4 x 4
// convolution. Neither the SDK's two-pass sampler nor a native GUI is needed.
function interpolated(frame,scale,x=71,y=42) {
  const weight = n=>{
    const d = Math.abs(n)
    return d<1 ? 1-2.5*d*d+1.5*d**3 : d<2 ? 2-4*d+2.5*d*d-.5*d**3 : 0
  }
  const w = icon.width*scale, h = icon.height*scale
  for (let row=0; row<h; row++) for (let col=0; col<w; col++) {
    const u = (col+.5)/scale-.5, v = (row+.5)/scale-.5
    for (let ch=0; ch<3; ch++) {
      let value = 0
      for (let j=Math.floor(v)-1; j<=Math.floor(v)+2; j++) {
        for (let i=Math.floor(u)-1; i<=Math.floor(u)+2; i++) {
          const sx = Math.max(0,Math.min(icon.width-1,i)), sy = Math.max(0,Math.min(icon.height-1,j))
          value += icon.pixels[(sy*icon.width+sx)*4+ch]*weight(i-u)*weight(j-v)
        }
      }
      frame.pixels[4*((y+row)*frame.width+x+col)+ch] = Math.min(255,Math.max(0,Math.round(value)))
    }
  }
  return frame
}

test('an interpolated duplicate vetoes an exact hit across all scale variants',async t=>{
  const {observe,config} = await setup(t)
  for (const [i,scale] of [1.25,1.5,2].entries()) {
    const match = await observe(interpolated(picture(2*i),scale))
    assert.equal(match?.kind,'located')
    assert.deepEqual(match.box,{x:71,y:42,width:icon.width*scale,height:icon.height*scale})
    assert.equal(await observe(interpolated(draw(picture(2*i+1)),scale)),undefined)
  }
  assert.throws(()=>createVisualFallback({...config,template:image(129,12)}),e=>e.code==='invalid')
  assert.throws(()=>createVisualFallback({...config,scales:[.5,.75,1,1.25,1.5,2]}),e=>e.code==='invalid')
})
