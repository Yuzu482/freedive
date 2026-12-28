// Script the two independent pipes. No native helper, real window or screen access.
import assert from 'node:assert/strict'
import {test} from 'node:test'
import {chmodSync,mkdtempSync,rmSync,writeFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {spawnSync} from 'node:child_process'
import {responseReader} from '../../packages/core/native/bridge.mjs'
import * as desktop from '../../packages/core/dist/desktop/index.js'
import {externalBinding} from '../../packages/core/dist/desktop/external.js'

const goal='Press Inspector and verify Preview'
function icon(seed) {
  const pixels=new Uint8Array(16*16*4)
  for (let i=0; i<256; i++) {
    const n=(i*(47+seed*16)+Math.floor(i/17)*29)%193
    pixels.set([n,230-n,seed*68,255],4*i)
  }
  return {width:16,height:16,pixels}
}
function frame(state,button=1,markerX=192,markerY=136) {
  const image=Buffer.alloc(320*240*4)
  for (let i=3; i<image.length; i+=4) image[i]=255
  for (const [seed,x,y] of [[button,44,88],[state,markerX,markerY]]) {
    const {pixels}=typeof seed==='number' ? icon(seed) : seed
    for (let i=0;i<16;i++) image.set(pixels.subarray(i*64,i*64+64),4*((i+y)*320+x))
  }
  return image
}
const off=frame(2), on=frame(3)

async function fixture(t,height=240) {
  const a={wire:[],questions:[],audit:[],effects:[],checks:[],seq:0,now:50,opens:0,closes:0,
    active:n=>n>3,grant:true,cancel:new AbortController()}
  let revision=0
  const projection=()=>({revision:++revision,controls:[],panel:false,
    canvas:{width:320,height,foreground:false,ref:revision===a.changed?'other':'guard1'}})
  const session=await desktop.openDesktop({pid:42,transport:{
    async request(q,signal) {
      const ack={ok:true,id:q.id}
      if (q.op==='list') return {...ack,windows:[{window:'1',title:'Garden'}]}
      if (q.op==='read' && q.observeCanvas) Object.assign(ack,projection())
      else if (q.op==='validateCanvas') {
        a.checks.push(q.revision)
        ack.valid=true
        if (q.nextCanvas===true) ack.next=projection()
      }
      else throw Error('unexpected AX operation')
      if (a.ax) await a.ax(q,ack,signal)
      return ack
    },close(){},
  }})
  const source={clock:()=>a.now,open(){
    a.opens++
    return {
      async request(q,signal) {
        a.wire.push(q)
        const r={ok:true,n:q.n}
        if (q.op==='bind') Object.assign(r,{number:10,width:320,height})
        if (q.op==='frame' || q.op==='review')
          Object.assign(r,{seq:++a.seq,at:String((a.now+=24)*1e6),pixels:a.active(a.seq)?on:off})
        if (q.op==='press') Object.assign(r,{id:q.id,seq:q.seq,posted:true})
        await a.mutate?.(q,r,signal)
        return r
      },
      async close(){ a.closes++; if (a.lost) throw Error('helper exited') },
    }
  }}
  const area={x:176,y:120,width:48,height:48}
  const options=a.options={session,window:'1',disposable:true,scope:'offscreen-child',goal,
    bundle:'local.freedive.P5Surface',number:10,executable:'/unused',scales:[1],invalidated:a.cancel.signal,
    button:{label:'Inspector',template:icon(1),area:{x:32,y:72,width:64,height:48}},
    before:{label:'Idle',template:icon(2),area},after:{label:'Preview',template:icon(3),area},
    authorize:p=>a.grant && p.pid===42 && p.window==='1' && p.title==='Garden',
    async approve(q) { a.questions.push(q); return {id:q.id,outcome:a.deny===q.kind?'rejected':'allowed-once'} },
    audit(e){ a.audit.push({...e,frame:a.seq}); a.event?.(e) },onEffect:e=>a.effects.push(e)}
  a.bind=()=>externalBinding(options,source)
  a.run=()=>{ a.kernel=a.bind(); return a.kernel.submit(goal) }
  t.after(async()=>{
    await a.kernel?.close()
    await session.close()
    assert.equal(a.closes,a.opens)
    assert.ok(a.wire.filter(q=>q.op==='press').length<=1)
    assert.doesNotMatch(JSON.stringify(a.audit),/Garden|Inspector|Idle|Preview|P5Surface|pixels|guard1|epoch|referenceFrames|buttonAfter/)
  })
  return a
}

test('public external entry refuses injected AX or event providers, even with a valid-looking path',async t=>{
  const a=await fixture(t)
  assert.equal('externalBinding' in desktop,false)
  const fake=()=>assert.fail('untrusted provider invoked')
  assert.throws(()=>desktop.createExternalCanvasKernel(a.options),{code:'invalid'})
  for (const key of ['press','capture','clock','channel','transport','mode','epoch']) {
    a.options[key]=fake
    assert.throws(()=>desktop.createExternalCanvasKernel(a.options),{code:'invalid'})
    assert.throws(a.bind,{code:'invalid'})
    delete a.options[key]
  }
  for (const invalid of [{disposable:false},{scope:'isolated-front'},{bundle:'*'},{number:0},
                         {motion:1},{motion:'true'},{motion:{margin:0}}]) {
    assert.throws(()=>externalBinding({...a.options,...invalid},{open:fake,clock:fake}),{code:'invalid'})
  }
  assert.equal(a.opens,0)
})

test('one approval arms its own point, then a fresh guard and frame bind exactly one post',async t=>{
  const a=await fixture(t)
  // The first sample after post is unchanged. Only the later transition counts.
  a.active=n=>n>=5
  const r=await a.run()
  assert.deepEqual([r.status,r.dispatched,r.receipts,r.verified],['done',1,1,1])
  assert.deepEqual(a.questions.map(q=>q.kind),['action','done'])
  const [q,finish]=a.questions
  assert.notEqual(q.id,finish.id)
  assert.match(q.detail,/PID 42.*Garden.*local\.freedive\.P5Surface.*#10.*\(52, 96\).*Idle.*Preview/)
  const [bind,,,,arm,,post]=a.wire
  assert.deepEqual(a.wire.map(m=>m.n),a.wire.map((_,i)=>i+1))
  assert.deepEqual(a.wire.slice(0,7).map(m=>m.op),['bind','warm','frame','frame','arm','frame','press'])
  assert.deepEqual([bind.pid,bind.number,bind.window,bind.title,bind.scope],[42,10,'1','Garden','offscreen-child'])
  assert.equal('motion' in bind,false)
  assert.equal('adaptive' in bind,false)
  assert.doesNotMatch(q.detail,/bounded background changes/)
  assert.deepEqual(arm,{op:'arm',n:5,id:q.id,x:52,y:96})
  assert.deepEqual(post,{op:'press',n:7,id:q.id,x:52,y:96,seq:3,at:'122000000'})
  assert.deepEqual([bind.dedicatedDesktop,bind.disposable],[false,true])
  assert.deepEqual(a.checks,[3,4,5,6,7,8,9,10,11])
  assert.deepEqual(a.audit.filter(e=>e.id===q.id).map(e=>[e.phase,e.frame]),
    [['asked',2],['allowed',2],['released',3],['dispatch',3],['receipt',5],['verified',7]])
  assert.deepEqual(a.effects,[{action:'canvasPress',reads:4,verdict:'success'}])
  assert.equal(a.audit.at(-1).verdict,'success')
  assert.notEqual((await a.kernel.submit(goal)).status,'done')
  assert.equal(a.opens,1)
})

// The fourth frame belongs to review, before any process-directed post.
async function moving(t,paint,height) {
  const a=await fixture(t,height)
  a.options.motion=true
  a.active=n=>n>=5
  if (paint) a.mutate=(_,r)=>{
    if (!r.pixels) return
    r.pixels=Buffer.from(r.pixels)
    paint(r.pixels,r.seq)
  }
  return a
}

function change(pixels,x,y,channel=0) {
  pixels[4*(y*320+x)+channel]^=1
}

test('motion review consumes the original grant and a fresh fourth frame before a single post',async t=>{
  const a=await moving(t,(pixels,n)=>{
    // Moving strip, blinking caret and repaint throughout both verification reads.
    for (let y=10;y<30;y++) {
      pixels[4*(y*320+8+n)]=200
      if (n%2) pixels[4*(y*320+160)]=255
      for (let x=244;x<268;x++) pixels[4*(y*320+x)+1]=20*n
    }
  })
  const r=await a.run()
  assert.deepEqual([r.status,r.dispatched,r.receipts,r.verified],['done',1,1,1])
  assert.deepEqual(a.questions.map(q=>q.kind),['action','done'])
  const [{id,detail}]=a.questions
  assert.match(detail,/\(52, 96\).*Idle.*Preview.* · bounded background changes$/)
  assert.deepEqual(a.wire.map(q=>q.op),['bind','warm','frame','frame','arm','frame','review','press',
    'frame','frame','frame','frame','frame'])
  const [bind,,,,arm,,review,press]=a.wire
  assert.equal(bind.motion,true)
  assert.equal('adaptive' in bind,false)
  assert.deepEqual(arm,{op:'arm',n:5,id,x:52,y:96,box:{x:44,y:88,width:16,height:16},
    marker:{x:192,y:136,width:16,height:16}})
  assert.deepEqual(review,{op:'review',n:7,id,x:52,y:96,seq:3,at:'122000000'})
  assert.deepEqual(press,{op:'press',n:8,id,x:52,y:96,seq:4,at:'146000000'})
  assert.deepEqual(a.checks,[3,4,5,6,7,8,9,10])
  assert.deepEqual(a.audit.filter(e=>e.id===id).map(e=>[e.phase,e.frame]),
    [['asked',2],['allowed',2],['released',3],['dispatch',3],['receipt',5],['verified',7]])
  assert.deepEqual(a.effects,[{action:'canvasPress',reads:3,verdict:'success'}])
  assert.equal(a.audit.at(-1).verdict,'success')
})

test('review fails closed on grant loss, stale evidence and incompatible helpers without a press',async t=>{
  for (const change of [
    a=>a.grant=false,a=>a.cancel.abort(),
    (a,r)=>r.ok=false,(a,r)=>r.n--,(a,r)=>r.seq++,(a,r)=>delete r.pixels,
    (a,r)=>r.at='122000000',(a,r)=>r.at='147000000',
    a=>a.now+=61,
    (a,r)=>{a.now=243;r.at=String(a.now*1e6)}, // Fresh review, but the third frame is 121 ms old.
  ]) {
    const a=await moving(t)
    a.mutate=(q,r)=>{if (q.op==='review') change(a,r)}
    const r=await a.run()
    assert.equal(a.wire.at(-1).op,'review',String(change))
    assert.equal(a.wire.some(q=>q.op==='press'),false)
    // Dispatch counts queue entry, not a native event. The uncertain session must retire.
    assert.deepEqual([r.dispatched,r.receipts,r.verified],[1,0,0])
    assert.equal(a.audit.at(-1).verdict,'unknown')
    assert.deepEqual(a.effects,[{action:'canvasPress',reads:0,verdict:'unknown'}])
    await a.kernel.close()
    assert.throws(a.bind,{code:'unverified'})
  }
})

test('review deadlines are inclusive and acknowledgement must name the reviewed frame',async t=>{
  for (const replay of [false,true]) {
    const a=await moving(t)
    a.options.approvalLanguage='zh'
    a.mutate=(q,r)=>{
      if (q.op==='review') { r.at='182000000'; a.now=242 }
      if (q.op==='press' && replay) r.seq=3
    }
    const r=await a.run()
    assert.match(a.questions[0].detail,/ · 允许有限的背景变化$/)
    assert.equal(a.wire.find(q=>q.op==='press')?.at,'182000000')
    assert.deepEqual([r.status,r.receipts,r.verified],replay?['unverified',0,0]:['done',1,1])
  }
})

test('the source clock limits the decision pair before approval, independently of AX completion',async t=>{
  for (const [stamp,delay,ok] of [
    ['194000000',0,true], // frame 1 was captured at 74 ms
    ['194000001',0,false],
    ['98000000',119,true], // late but valid second AX reply does not widen the source interval
    ['98000000',120.000001,false],
  ]) {
    const a=await moving(t)
    a.mutate=(q,r)=>{
      if (q.op==='frame' && r.seq===2) { r.at=stamp; a.now=Number(stamp)/1e6 }
    }
    a.ax=q=>{if (q.op==='validateCanvas' && q.revision===4) a.now+=delay}
    const r=await a.run()
    assert.deepEqual([a.questions.length,posts(a),r.verified],ok?[2,1,1]:[0,0,0],stamp)
    assert.equal(a.seq,ok?9:2)
  }
})

test('review cannot borrow time from the third frame or predate its own request',async t=>{
  // The third frame was captured at 122 ms. AX validation consumes 38 ms.
  // All failures here miss exactly one independent boundary by one nanosecond.
  for (const [stamp,end,ok] of [
    ['160000000',220,true],
    ['159999999',219,false], // captured before the review began
    ['181999999',242,false], // fourth age > 60 ms, third age = 120 ms
    ['182000001',242.000001,false], // fourth age = 60 ms, third age > 120 ms
  ]) {
    const a=await moving(t)
    a.ax=q=>{if (q.op==='validateCanvas' && q.revision===5) a.now+=38}
    a.mutate=(q,r)=>{if (q.op==='review') {r.at=stamp; a.now=end}}
    const r=await a.run()
    assert.equal(a.wire.find(q=>q.op==='review')?.at,'122000000')
    assert.deepEqual([r.dispatched,posts(a),r.receipts,r.verified],ok?[1,1,1,1]:[1,0,0,0],stamp)
    assert.equal(a.audit.at(-1).verdict,ok?'success':'unknown')
  }
})

test('a source clock that moves backwards or stops reporting time during validation invalidates the grant',async t=>{
  for (const clock of [122.999999,NaN,Infinity]) {
    const a=await moving(t)
    // Frame three has timestamp 122 ms and arrived at 123 ms. A rollback
    // still looks fresh if tested only against the frame timestamp.
    a.mutate=(q,r)=>{if (q.op==='frame' && r.seq===3) a.now=123}
    a.ax=q=>{if (q.op==='validateCanvas' && q.revision===5) a.now=clock}
    const r=await a.run()
    assert.deepEqual(a.checks,[3,4,5])
    assert.deepEqual([a.questions.length,r.dispatched,posts(a),r.receipts,r.verified],[1,0,0,0,0])
  }
})

// Hold one actual pipe reply. The other side may already have completed.
// Never infer whether a press was sent from the kernel dispatch counter.
async function pendingReply(a,match) {
  const entered=Promise.withResolvers(), release=Promise.withResolvers()
  a.ax=a.mutate=(q,r,signal)=>{
    if (!match(q,r)) return
    entered.resolve({q,r,signal})
    return release.promise
  }
  const run=a.run()
  const reply=await Promise.race([entered.promise,run.then(()=>undefined)])
  assert.ok(reply,'expected a pending reply')
  return {...reply,run,resume:release.resolve}
}

test('a pending third AX validation cannot be skipped, refreshed or accepted after cancellation',async t=>{
  for (const mode of ['late','withdrawn','cancelled','missing','negative','unexpected','stale-id']) {
    const a=await moving(t)
    const hold=await pendingReply(a,q=>q.op==='validateCanvas' && q.revision===5)
    assert.equal(hold.q.ref,'guard1')
    assert.deepEqual([a.questions.length,posts(a)],[1,0],mode)
    if (mode==='late') a.now+=120.000001
    if (mode==='withdrawn') a.grant=false
    if (mode==='cancelled') a.cancel.abort()
    if (mode==='missing') delete hold.r.valid
    if (mode==='negative') hold.r.valid=false
    if (mode==='unexpected') hold.r.partial=true
    if (mode==='stale-id') hold.r.id--
    hold.resume()
    const r=await hold.run
    assert.deepEqual([r.dispatched,posts(a),r.receipts,r.verified],[0,0,0,0],mode)
    assert.ok(!a.audit.some(e=>e.phase==='released' || e.phase==='dispatch'),mode)
    assert.equal(a.effects.length,0)
  }
})

test('review in flight cannot spend the grant after a stop, revocation or replacement',async t=>{
  for (const mode of ['stop','revoke','replace']) {
    const a=await moving(t)
    const hold=await pendingReply(a,q=>q.op==='review')
    assert.equal(hold.q.id,a.questions[0].id)
    assert.equal(posts(a),0)
    if (mode==='stop') a.kernel.stop()
    if (mode==='revoke') a.grant=false
    const next=mode==='replace'?a.kernel.replace('Cancel this task'):undefined
    hold.resume()
    if (mode!=='revoke') assert.ok(hold.signal.aborted,mode)
    const r=await hold.run
    if (next) assert.equal((await next).dispatched,0)
    assert.deepEqual([r.dispatched,posts(a),r.receipts,r.verified],[1,0,0,0],mode)
    assert.deepEqual(a.audit.filter(e=>e.phase==='finished' && e.runId===r.runId).map(e=>e.verdict),['unknown'])
    assert.equal(a.questions.length,1)
  }
})

test('a changed window or incomplete AX evidence invalidates even a matching visual result',async t=>{
  // Revision five protects the click. Six certifies delivery. Seven and
  // eight check stability. Nine and ten surround the final confirmation.
  for (const [at,op,mutate] of [
    [5,'read',r=>r.canvas.ref='replacement'],
    [5,'read',r=>r.panel=true],
    [5,'read',r=>delete r.canvas.foreground],
    [6,'validateCanvas',(_,a)=>a.now+=120.000001],
    [7,'validateCanvas',r=>delete r.valid],
    [8,'read',r=>r.canvas.ref='replacement'],
    [9,'read',r=>r.canvas.width++],
    [10,'validateCanvas',r=>r.valid=false],
  ]) {
    const a=await moving(t)
    const hold=await pendingReply(a,(q,r)=>q.op===op && (q.revision??r.revision)===at)
    mutate(hold.r,a)
    hold.resume()
    const r=await hold.run
    assert.notEqual(r.status,'done')
    const posted=Number(at>5)
    assert.deepEqual([r.dispatched,posts(a),r.receipts,r.verified],[posted,posted,Number(at>6),Number(at>8)],String(at))
    assert.equal(a.questions.filter(q=>q.kind==='done').length,Number(at===10))
    if (posted) assert.equal(a.audit.at(-1).verdict,'unknown')
  }
})

test('both eight-pixel guards reject even one low bit, including alpha, but preserve outside motion',async t=>{
  for (const [x,y,channel] of [[36,96,0],[67,111,1],[184,128,2],[215,159,3]]) {
    const a=await moving(t,(pixels,n)=>{if (n===4) change(pixels,x,y,channel)})
    const r=await a.run()
    assert.deepEqual([a.wire.at(-1).op,r.receipts,r.verified],['review',0,0])
  }
  const a=await moving(t,(pixels,n)=>{
    if (n%2) return
    for (const [x,y] of [[35,96],[68,96],[192,127],[192,160]]) change(pixels,x,y)
  })
  assert.equal((await a.run()).status,'done')
})

test('a distant second button or marker invalidates the full-window match, including during review',async t=>{
  for (const [at,seed] of [[3,1],[4,1],[4,2],[5,3]]) {
    const a=await moving(t,(pixels,n)=>{
      if (n!==at) return
      const copy=icon(seed).pixels
      for (let y=0;y<16;y++) pixels.set(copy.subarray(y*64,y*64+64),4*((40+y)*320+272))
    })
    const r=await a.run()
    assert.deepEqual([r.status,r.dispatched,r.receipts,r.verified],
      at===3?['stale',0,0,0]:['unverified',1,0,0])
    assert.equal(a.wire.some(q=>q.op==='press'),at===5)
    assert.equal(a.seq,at)
  }
})

function rect(pixels,y0,y1,width=160) {
  for (let y=y0;y<y1;y++) for (let x=0;x<width;x++) change(pixels,x,y)
}
function spread(pixels,count) {
  // Keep all changes in rows above and below the two protected areas.
  for (let i=0;i<count;i++) change(pixels,(i%20)*16,(Math.floor(i/20)+(i<100?0:6))*16)
}

test('motion budgets cap both changed pixels and touched cells, including accumulated and reversing drift',async t=>{
  // 320 × 240 allows 4,800 changed pixels and 75 of 300 cells.
  for (const [name,paint,ok] of [
    ['area limit',(p,n)=>{if (n>1) rect(p,0,30)},true],
    ['extra pixel',(p,n)=>{if (n===3) {rect(p,0,30);change(p,0,30)}},false],
    ['cell limit',(p,n)=>{if (n>1) spread(p,75)},true],
    ['extra cell',(p,n)=>{if (n===3) spread(p,76)},false],
    ['first frame',(p,n)=>{if (n>=2) rect(p,0,n===2?20:40)},false],
    ['previous frame',(p,n)=>{if (n===2) rect(p,0,20); if (n===3) rect(p,20,40)},false],
  ]) {
    const a=await moving(t,paint)
    const r=await a.run()
    assert.deepEqual([r.status,r.dispatched,r.verified],ok?['done',1,1]:['stale',0,0],name)
    assert.equal(a.wire.some(q=>q.op==='review'),ok,name)
    assert.equal(a.wire.some(q=>q.op==='press'),ok,name)
  }
})

test('a declared toggle and its independent indicator must be at least eight pixels apart',async t=>{
  for (const gap of [7,8]) {
    const a=await moving(t,(p,n)=>{
      p.set(frame(n>=5?3:2,n>=5?4:1,60+gap,88))
      change(p,260+n,20)
    })
    a.options.buttonAfter=icon(4)
    a.options.button.area={x:32,y:72,width:32,height:48}
    a.options.before.area=a.options.after.area={x:64,y:72,width:40,height:48}
    const r=await a.run()
    assert.deepEqual([r.status,r.dispatched,r.verified],gap===8?['done',1,1]:['blocked',0,0])
    assert.equal(a.questions.length,gap===8?2:0)
  }
})

test('only the first independently matched result can re-anchor a larger redraw',async t=>{
  // A single transition can change 19,200 pixels and touch 150 cells.
  for (const [name,indicatorAt,repaintAt,paint,ok] of [
    ['pixel limit',5,5,p=>rect(p,0,60,320),true],
    ['extra pixel',5,5,p=>{rect(p,0,60,320);change(p,0,60)},false],
    ['cell limit',5,5,p=>spread(p,150),true],
    ['extra cell',5,5,p=>spread(p,151),false],
    ['delayed indicator',6,6,p=>rect(p,0,50,320),true],
    ['indicator still idle',6,5,p=>rect(p,0,50,320),false],
    ['target guard',5,5,p=>{rect(p,0,50,320);change(p,36,96)},false],
    ['indicator guard',5,5,p=>{rect(p,0,50,320);change(p,192,159,2)},false],
  ]) {
    const a=await moving(t,(p,n)=>{if (n>=repaintAt) paint(p)})
    a.active=n=>n>=indicatorAt
    const r=await a.run()
    assert.deepEqual([r.status,r.dispatched,r.receipts,r.verified],
      ok?['done',1,1,1]:['unverified',1,0,0],name)
    assert.equal(a.effects[0].reads,ok?indicatorAt-2:1,name)
    assert.equal(a.audit.at(-1).verdict,ok?'success':'unknown',name)
  }
})

test('the result anchor restores ordinary motion limits through readback and finish',async t=>{
  for (const [name,paint,failAt] of [
    ['pixel limit',(p,n)=>rect(p,0,n===5?60:75,320),0],
    ['extra row',(p,n)=>rect(p,0,n===5?60:76,320),6],
    ['cumulative drift',(p,n)=>rect(p,0,n===5?60:n===6?75:76,320),7],
    ['cell limit',(p,n)=>spread(p,n===5?150:75),0],
    ['extra cell',(p,n)=>spread(p,n===5?150:74),6],
    ['scene restored, indicator unchanged',(p,n)=>{if (n===5) rect(p,0,50,320)},6],
    ['indicator rollback',(p,n)=>{if (n===6) p.set(off);rect(p,0,50,320)},6],
  ]) {
    const a=await moving(t,(p,n)=>{if (n>=5) paint(p,n)})
    const r=await a.run()
    assert.deepEqual([r.status,r.dispatched,r.receipts,r.verified,a.seq],
      failAt?['unverified',1,1,0,failAt]:['done',1,1,1,9],name)
    assert.equal(a.audit.at(-1).verdict,failAt?'unknown':'success',name)
  }
})

test('post-review motion never excuses reversal, damage near either witness or a late repaint',async t=>{
  for (const [at,paint] of [
    [5,p=>change(p,36,96)],
    [6,p=>p.set(off)],
    [7,p=>change(p,192,159)],
    [8,p=>rect(p,0,16,320)],
    [9,p=>p.set(off)],
  ]) {
    const a=await moving(t,(pixels,n)=>{
      if (n===at) paint(pixels)
      change(pixels,240+n,20)
    })
    const r=await a.run()
    assert.notEqual(r.status,'done')
    assert.deepEqual([a.seq,r.dispatched,r.receipts,r.verified],[at,1,Number(at>5),Number(at>7)])
    assert.equal(a.wire.filter(q=>q.op==='press').length,1)
    assert.equal(a.audit.at(-1).verdict,'unknown')
    assert.equal(a.effects[0].verdict,'unknown')
    await a.kernel.close()
    assert.throws(a.bind,{code:'unverified'})
  }
})

test('denial, revoked grant, stale frame, changed AX identity and audit failure all stop before post',async t=>{
  for (const setup of [
    a=>a.deny='action',
    a=>a.grant=false,
    a=>a.changed=5,
    a=>a.mutate=(q,r)=>{if (r.seq===3) a.now+=121},
    a=>a.mutate=q=>{if (q.op==='arm') a.cancel.abort()},
    a=>a.mutate=q=>{if (q.op==='arm') a.grant=false},
    a=>a.event=e=>{if (e.phase==='released') throw Error('audit unavailable')},
  ]) {
    const a=await fixture(t)
    setup(a)
    const r=await a.run()
    assert.notEqual(r.status,'done',String(setup))
    assert.deepEqual([r.dispatched,r.receipts,a.effects.length],[0,0,0])
    assert.ok(!a.wire.some(q=>q.op==='press'))
    if (a.deny) {
      assert.equal(r.status,'denied')
      assert.deepEqual(a.audit.filter(e=>e.id===a.questions[0].id).map(e=>e.phase),['asked','rejected'])
      assert.ok(!a.wire.some(q=>q.op==='arm'))
    }
    if (!a.grant && !a.mutate) assert.equal(a.opens,0)
  }
})

test('wrong window, reordered replies, frame gaps and malformed payloads cannot reach a post',async t=>{
  for (const mutate of [
    (q,r)=>{if (q.op==='bind') r.number++},
    (q,r)=>{if (r.seq===2) r.n--},
    (q,r)=>{if (r.seq===2) r.seq++},
    (q,r)=>{if (r.seq===1) r.pixels=off.slice(4)},
    (q,r)=>{if (r.seq===3) r.at='98000000'},
    (q,r)=>{if (q.op==='arm') r.verified=true},
  ]) {
    const a=await fixture(t)
    a.mutate=mutate
    const r=await a.run()
    assert.deepEqual([r.dispatched,r.receipts,a.wire.some(q=>q.op==='press')],[0,0,false],String(mutate))
  }
})

test('a post with no effect has no receipt, and a reversal or denied finish cannot be retried',async t=>{
  for (const [setup,receipts,verified,verdict] of [
    [a=>a.active=()=>false,0,0,'ineffective'],
    [a=>a.active=n=>n===4,1,0,'unknown'],
    [a=>a.deny='done',1,1,'unknown'],
    [a=>a.active=n=>n>3 && n<8,1,1,'unknown'],
  ]) {
    const a=await fixture(t)
    setup(a)
    const r=await a.run()
    assert.notEqual(r.status,'done')
    assert.deepEqual([r.dispatched,r.receipts,r.verified],[1,receipts,verified],String(setup))
    assert.equal(a.audit.at(-1).verdict,verdict)
    assert.equal(a.effects[0].verdict,verdict)
    await a.kernel.close()
    assert.throws(a.bind,{code:'unverified'})
  }
})

test('foreign, cancelled or lost post acknowledgement retires the helper without retry',async t=>{
  for (const change of [
    (a,r)=>r.id='foreign',(a,r)=>r.seq--,(a,r)=>r.posted=false,(a,r)=>r.delivered=true,
    a=>a.cancel.abort(),a=>{a.lost=true; throw Error('pipe closed')},
  ]) {
    const a=await fixture(t)
    a.mutate=(q,r)=>{if (q.op==='press') change(a,r)}
    const r=await a.run()
    assert.deepEqual([r.dispatched,r.receipts,r.verified,a.seq],[1,0,0,3],String(change))
    assert.equal(a.audit.at(-1).verdict,'unknown')
    await a.kernel.close()
    assert.equal(a.closes,1)
    assert.throws(a.bind,{code:'unverified'})
  }
})

test('a new binding cannot inherit the old epoch or replay its action approval',async t=>{
  const a=await fixture(t)
  assert.equal((await a.run()).status,'done')
  assert.throws(a.bind,{code:'busy'})
  await a.kernel.close()
  const previous=a.questions[0].id
  a.seq=0
  a.options.approve=async q=>{
    a.questions.push(q)
    return {id:previous,outcome:'allowed-once'}
  }
  const r=await a.run()
  assert.deepEqual([r.dispatched,r.receipts,r.verified],[0,0,0])
  assert.equal(a.questions.length,3)
  assert.notEqual(a.questions[2].id,previous)
  assert.equal(new Set(a.wire.filter(q=>q.op==='bind').map(q=>q.epoch)).size,2)
  assert.equal(a.wire.filter(q=>q.op==='arm').length,1)
})

test('replacement during a pending external post drops the late reply and isolates the two audits',async t=>{
  const a=await fixture(t)
  const entered=Promise.withResolvers(),release=Promise.withResolvers()
  a.mutate=(q,r,signal)=>{
    if (q.op==='press') { entered.resolve(signal); return release.promise }
  }
  const first=a.run()
  const signal=await entered.promise
  const second=a.kernel.replace('Cancel this task')
  release.resolve()
  assert.ok(signal.aborted)
  const [r,s]=await Promise.all([first,second])
  assert.deepEqual([r.status,r.dispatched,r.receipts,r.verified,a.seq],['replaced',1,0,0,3])
  assert.notEqual(s.status,'done')
  assert.equal(s.dispatched,0)
  assert.deepEqual(a.audit.filter(e=>e.phase==='finished').map(e=>[e.runId,e.verdict]),
    [[r.runId,'unknown'],[s.runId,undefined]])
})


test('a two-state button also requires a separate simultaneous change and a stable face',async t=>{
  for (const [mode,status] of [['both','done'],['face','unverified'],['lamp','unverified'],
                               ['revert','unverified'],['before','blocked'],['similar','blocked']]) {
    const a=await fixture(t)
    a.options.buttonAfter=icon(mode==='similar'?1:4)
    a.mutate=(_,r)=>{
      if (r.seq===1 && mode==='before') r.pixels=frame(2,4)
      if (r.seq>=4 && mode!=='lamp') r.pixels=frame(mode==='face'?2:3,mode==='revert' && r.seq===5?1:4)
    }
    const r=await a.run()
    assert.deepEqual([r.status,r.dispatched,r.verified],[status,Number(status!=='blocked'),Number(status==='done')],mode)
  }
})

test('binding rechecks AX identity, 1:1 geometry and desktop mode before even warming the camera',async t=>{
  for (const kind of ['ref','geometry','foreground']) {
    const a=await fixture(t)
    if (kind==='ref') a.changed=2
    if (kind==='geometry') a.mutate=(q,r)=>{if (q.op==='bind') r.width*=2}
    if (kind==='foreground') Object.assign(a.options,{scope:'isolated-front',dedicatedDesktop:true})
    const r=await a.run()
    assert.equal(r.status,'blocked')
    assert.deepEqual(a.wire.map(q=>q.op),kind==='foreground'?[]:['bind'])
  }
})

test('binary window replies accept all split points, including newlines inside pixels, and reject trailing bytes',()=>{
  const pixels=Buffer.from([10,255,0,0,13,10,10,93])
  const meta={ok:true,seq:1,n:3,at:'70000'}
  const pack=v=>Buffer.from(JSON.stringify({...meta,...v})+'\n')
  const full=Buffer.concat([pack({pixelBytes:pixels.length}),pixels])
  for (let i=1;i<full.length;i++) {
    const read=responseReader(true,true)
    assert.equal(read(full.subarray(0,i)),undefined)
    assert.deepEqual(read(full.subarray(i)),{...meta,pixels})
  }
  const bad=packet=>assert.throws(()=>responseReader(true,true)(packet))
  for (const pixelBytes of [-1,0,4.5,7,4096*2160*4+4,'4']) bad(pack({pixelBytes}))
  bad(pack({pixelBytes:8,pixels:[]}))
  bad(Buffer.concat([full,Buffer.of(0)]))
  bad(Buffer.alloc(4096))
  assert.throws(()=>responseReader(false,false)(full))
  const error={ok:false,error:'stale',n:2}
  assert.deepEqual(responseReader(true,true)(Buffer.from(JSON.stringify(error)+'\n')),error)
  assert.deepEqual(responseReader(false,false)(pack({})),meta)
})

test('a dim result is accepted only on an exact original-pixel match with an independent toggle',async t=>{
  const dim=icon(3)
  dim.pixels=dim.pixels.map((v,i)=>i%4===3 ? v : 60+Math.floor(v/4))
  for (const variant of ['exact','one-byte','duplicate','no-toggle','dim-target','flat']) {
    const a=await fixture(t)
    a.options.after={...a.options.after,template:dim}
    if (variant!=='no-toggle') a.options.buttonAfter=icon(4)
    if (variant==='dim-target') a.options.button={...a.options.button,template:dim}
    if (variant==='flat') a.options.after.template={...dim,pixels:dim.pixels.map((v,i)=>i%4===3?v:75)}
    if (['no-toggle','dim-target','flat'].includes(variant)) {
      assert.throws(a.bind,{code:'invalid'})
      continue
    }
    a.mutate=(_,r)=>{
      if (!(r.seq>=4) || !r.pixels) return
      r.pixels=frame(dim,4)
      if (variant==='one-byte') r.pixels[4*(136*320+192)]++
      if (variant==='duplicate') for (let i=0;i<16;i++)
        r.pixels.set(dim.pixels.subarray(64*i,64*i+64),4*((70+i)*320+192))
    }
    const r=await a.run()
    assert.deepEqual([r.status,r.verified],variant==='exact'?['done',1]:['unverified',0],variant)
  }
})

test('large predeclared redraws need exact full-window references and the same two unique anchors',async t=>{
  for (const mode of ['success','different-start','guard','changed-outside','wrong-effect','early','rollback','late']) {
    const a=await moving(t)
    const before=Buffer.from(off),after=frame(3,4)
    for(let y=0;y<240;y++) for(let x=0;x<320;x++) {
      const button=y>=88 && y<104 && x>=44 && x<60
      const lamp=y>=136 && y<152 && x>=192 && x<208
      if(!button && !lamp)after[4*(y*320+x)]=31
    }
    const image=pixels=>({width:320,height:240,pixels:Buffer.from(pixels)})
    a.options.buttonAfter=icon(4)
    a.options.referenceFrames={before:image(before),after:image(after)}
    a.mutate=(q,r)=>{
      if(!r.pixels)return
      const n=r.seq
      r.pixels=Buffer.from(n>=5?after:before)
      if(mode==='different-start' && n===1)change(r.pixels,270,80,3)
      if(mode==='guard' && n===3)change(r.pixels,36,96)
      if(mode==='changed-outside' && n===4)change(r.pixels,5,5,2)
      if(mode==='early' && n===4)r.pixels=Buffer.from(after)
      if(mode==='wrong-effect' && n===5)change(r.pixels,59,99)
      if(mode==='rollback' && n===6)r.pixels=Buffer.from(before)
      if(mode==='late' && n===9)change(r.pixels,200,100,3)
    }
    a.kernel=a.bind()
    // Host mutation cannot change the check after it was bound.
    a.options.referenceFrames.before.pixels.fill(12)
    a.options.referenceFrames.after.pixels.fill(13)
    const r=await a.kernel.submit(goal)
    assert.equal(r.status==='done',mode==='success',mode)
    assert.equal(a.wire.some(x=>x.op==='press'),['success','wrong-effect','rollback','late'].includes(mode),mode)
    if(mode==='success') {
      assert.match(a.questions[0].detail,/exact full-window references/)
      assert.deepEqual([r.dispatched,r.receipts,r.verified],[1,1,1])
    }
  }
})

test('reference mode refuses unpaired, ambiguous or unsupported calibrations before opening the pipe',async t=>{
  for(const mode of ['disabled','no-toggle','missing','invalid-size','mixed-scales','unchanged','competing','wrong-label']) {
    const a=await moving(t)
    const image=pixels=>({width:320,height:240,pixels:Buffer.from(pixels)})
    const before=image(off),after=image(frame(3,4))
    a.options.buttonAfter=icon(4)
    a.options.referenceFrames={before,after}
    if(mode==='disabled') a.options.motion=false
    if(mode==='no-toggle') delete a.options.buttonAfter
    if(mode==='missing') delete a.options.referenceFrames.after
    if(mode==='invalid-size') after.width--
    if(mode==='mixed-scales') a.options.scales=[1,2]
    if(mode==='unchanged') after.pixels=Buffer.from(off)
    if(mode==='competing') for(let i=0;i<16;i++)
      after.pixels.set(icon(4).pixels.subarray(64*i,64*i+64),4*((70+i)*320+244))
    if(mode==='wrong-label') change(before.pixels,192,140)
    assert.throws(a.bind,{code:'invalid'},mode)
    assert.equal(a.opens,0)
  }
})

// Keep the top 30% of the window distinct between declared scenes. Both
// faces can be correct while the rest of the frame still shows the old scene.
function scene(active) {
  const p=active?frame(3,4):Buffer.from(off)
  for (let i=0;i<320*72*4;i+=4) p[i]=active?128:32
  return p
}
const idleScene=scene(false), previewScene=scene(true)
const posts=a=>a.wire.filter(q=>q.op==='press').length

// Profile validation is offline. Never pass a live mode to this runner.
test('paired stock-app profiles need private, matching full references and cannot embed a window or approval',
  {skip:process.platform==='win32'},t=>{
    const dir=mkdtempSync(join(tmpdir(),'freedive-profile-'))
    t.after(()=>rmSync(dir,{recursive:true,force:true}))
    const file=join(dir,'calibration.json')
    const encode=({width,height,pixels})=>({width,height,bgra:Buffer.from(pixels).toString('base64')})
    const plane=pixels=>encode({width:320,height:240,pixels})
    const area={x:176,y:120,width:48,height:48}
    const data={app:'blender',button:{...encode(icon(1)),area:{x:32,y:72,width:64,height:48}},
      buttonAfter:encode(icon(4)),before:{...encode(icon(2)),area},after:{...encode(icon(3)),area},
      referenceFrames:{before:plane(idleScene),after:plane(previewScene)}}
    const check=(input,mode='--check-paired-profile',app='blender')=>{
      writeFileSync(file,JSON.stringify(input),{mode:0o600})
      return spawnSync(process.execPath,[join(import.meta.dirname,'../background/p5/dedicated.mjs'),mode,app,file],
        {encoding:'utf8',timeout:10000})
    }
    const {referenceFrames,...legacy}=data
    for (const app of ['blender','zed']) {
      const r=check({...data,app},'--check-paired-profile',app)
      assert.equal(r.status,0,r.stderr)
      assert.deepEqual(JSON.parse(r.stdout),{app,profile:'structurally-valid',launched:0,events:0})
    }
    assert.equal(check(legacy,'--check-profile').status,0)
    assert.equal(check(data,'--check-profile').status,2)
    const markerAt=y=>({...data,before:{...data.before,area:{...area,y:Math.min(y-16,188)}},
      after:{...data.after,area:{...area,y:Math.min(y-16,188)}},referenceFrames:{
        before:plane(frame(2,1,192,y)),after:plane(frame(3,4,192,y))}})
    assert.equal(check(markerAt(44)).status,0)
    assert.equal(check(markerAt(43)).status,2)
    assert.equal(check(markerAt(216)).status,0)
    assert.equal(check(markerAt(217)).status,2)
    for (const bad of [legacy,{...data,number:42},{...data,approved:true},{...data,buttonAfter:undefined},
      {...data,referenceFrames:{before:referenceFrames.after,after:referenceFrames.before}},
      {...data,referenceFrames:{...referenceFrames,after:{...referenceFrames.after,width:319}}}]) {
      const r=check(bad)
      assert.equal(r.status,2)
      assert.equal(r.stdout,'')
      assert.doesNotMatch(r.stderr,/calibration\.json|bgra/)
    }
    chmodSync(file,0o644)
    assert.equal(check(data).status,2)
  })

async function calibrated(t,paint,height=240) {
  const a=await moving(t,undefined,height)
  const windowPixels=pixels=>Buffer.from(pixels.subarray(0,320*height*4))
  const image=pixels=>({width:320,height,pixels:windowPixels(pixels)})
  Object.assign(a.options,{adaptive:true,buttonAfter:icon(4),
    referenceFrames:{before:image(idleScene),after:image(previewScene)}})
  a.mutate=(_,r)=>{
    if (!r.pixels) return
    r.pixels=windowPixels(a.active(r.seq)?previewScene:idleScene)
    paint?.(r.pixels,r.seq)
  }
  return a
}

function animateScene(p,n) {
  // Exactly 4% of the window varies by 1–3 levels. The high-contrast caret
  // blinks independently, away from both eight-pixel guards.
  for (let y=16;y<40;y++) for (let x=16;x<144;x++) p[4*(y*320+x)]+=1+n%3
  if (n%2) for (let y=176;y<190;y++) p[4*(y*320+272)+1]=255
}

test('adaptive references tolerate bounded animation and blinking only by explicit opt-in',async t=>{
  for (const mode of ['default','disabled','adaptive']) {
    const a=await calibrated(t,animateScene)
    if (mode==='default') delete a.options.adaptive
    if (mode==='disabled') a.options.adaptive=false
    a.kernel=a.bind()
    // Neither the templates nor the policy may be retargeted during review.
    a.options.referenceFrames.before.pixels.fill(0)
    a.options.referenceFrames.after.pixels.fill(0)
    a.options.adaptive=mode!=='adaptive'
    const r=await a.kernel.submit(goal)
    assert.deepEqual(a.wire.filter(q=>'adaptive' in q).map(q=>[q.op,q.adaptive]),
      mode==='adaptive'?[['bind',true]]:[],mode)
    if (mode!=='adaptive') {
      assert.deepEqual([r.status,r.dispatched,posts(a),a.questions.length],['blocked',0,0,0],mode)
      continue
    }
    assert.deepEqual([r.status,r.dispatched,posts(a),r.receipts,r.verified],['done',1,1,1,1])
    assert.deepEqual(a.questions.map(q=>q.kind),['action','done'])
    const [{id,detail}]=a.questions
    assert.match(detail,/adaptive/i)
    assert.doesNotMatch(detail,/exact full-window references/)
    assert.deepEqual(a.wire.filter(q=>['arm','review','press'].includes(q.op)).map(q=>[q.op,q.id,q.seq]),
      [['arm',id,undefined],['review',id,3],['press',id,4]])
    assert.deepEqual(a.audit.filter(e=>e.id===id).map(e=>[e.phase,e.frame]),
      [['asked',2],['allowed',2],['released',3],['dispatch',3],['receipt',5],['verified',7]])
    assert.deepEqual(a.effects,[{action:'canvasPress',reads:3,verdict:'success'}])
    assert.equal(a.audit.at(-1).verdict,'success')
  }
})

test('adaptive review freezes the first two frames, allowing only small unseen changes',async t=>{
  // 128 × 24 = 4% of the frame. The learned peak is three. The next
  // four levels are tolerated, but must never become a new baseline.
  for (const [name,peak,mode,failAt] of [
    ['peak from first frame',1,'continue',0],
    ['peak from second frame',2,'continue',0],
    ['new blinking caret',2,'blink',0],
    ['same amplitude, moved after approval',2,'move',3],
    ['same amplitude, moved at review',2,'review',4],
    ['256 stronger pixels',2,'limit',0],
    ['257 stronger pixels',2,'excess',4],
    ['same cells, peak +5 after +4',2,'rise',4],
  ]) {
    const a=await calibrated(t,(p,n)=>{
      const moved=mode==='move' && n===3 || mode==='review' && n===4
      const left=moved?160:16
      const hotter=mode==='limit'?256:mode==='excess'?257:mode==='rise'?3072:0
      for (let i=0;i<3072;i++) {
        const delta=n<=2 ? (n===peak?3:1) : moved?3 : n===4 && i<hotter?8:7
        p[4*((16+(i>>7))*320+left+(i%128))]+=delta
      }
      if (mode==='blink' && n>=4 && n%2===0)
        for (let y=176;y<190;y++) p[4*(y*320+272)+1]=255
    })
    const r=await a.run()
    assert.deepEqual([a.seq,r.dispatched,posts(a),r.receipts,r.verified],
      failAt?[failAt,Number(failAt===4),0,0,0]:[9,1,1,1,1],name)
    assert.equal(r.status==='done',!failAt,name)
  }
})

test('the adaptive strong-pixel budget also holds across cells, with a floor of 64',async t=>{
  // The four cells each contain at most 32 strong pixels. A non-divisible
  // frame height distinguishes rounding down from rounding up.
  for (const [height,limit] of [[180,64],[239,74],[240,75]]) {
    for (const count of [limit,limit+1]) {
      const a=await calibrated(t,(p,n)=>{
        if (n===4) for (let i=0;i<count;i++) p[4*((160+(i>>6))*320+96+(i%64))+2]=32
      },height)
      const r=await a.run()
      assert.deepEqual([a.seq,r.dispatched,posts(a),r.receipts,r.verified],
        count===limit?[9,1,1,1,1]:[4,1,0,0,0],`${height} rows, ${count} pixels`)
    }
  }
})

test('adaptive mode requires complete paired references, motion review, both faces and a single 1:1 scale',async t=>{
  for (const invalid of [
    {adaptive:1},{adaptive:'true'},{adaptive:{guard:0}},{motion:false},{motion:undefined},
    {referenceFrames:undefined},{referenceFrames:{before:icon(1)}},{buttonAfter:undefined},
    {scales:undefined},{scales:[2]},{scales:[1,2]},
  ]) {
    const a=await calibrated(t)
    Object.assign(a.options,invalid)
    assert.throws(a.bind,{code:'invalid'})
    assert.deepEqual([a.opens,a.questions.length,posts(a)],[0,0,0])
  }
})

test('adaptive comparison stays tied to calibration even when all incoming frames agree',async t=>{
  for (const [name,paint] of [
    ['10% fixed drift',p=>rect(p,0,24,320)],
    ['76 distant cells',p=>spread(p,76)],
    ['alpha bit',p=>change(p,310,223,3)],
    ['button edge',p=>change(p,36,96)],
    ['indicator edge',p=>change(p,215,159,2)],
    ['early effect',p=>p.set(previewScene)],
  ]) {
    const a=await calibrated(t,paint)
    const r=await a.run()
    assert.deepEqual([r.status,a.seq,r.dispatched,posts(a),a.questions.length],['blocked',1,0,0,0],name)
  }
})

function strongPatch(p,count,delta=32) {
  for (let i=0;i<count;i++) p[4*((176+(i>>4))*320+240+(i%16))+2]=delta
}

test('adaptive review protects both rings and rejects the 65th strong pixel in a single cell',async t=>{
  // The structural veto is specific to adaptive calibration. Ordinary motion
  // still judges a small remote patch by its area and cell count.
  const ordinary=await moving(t,(p,n)=>{if (n===4) strongPatch(p,65)})
  assert.equal((await ordinary.run()).status,'done')
  for (const [name,paint,ok] of [
    ['65 weak pixels',p=>strongPatch(p,65,31),true],
    ['64 strong pixels',p=>strongPatch(p,64),true],
    ['65 strong pixels',p=>strongPatch(p,65),false],
    ['outside both guards',p=>{change(p,35,96);change(p,192,160)},true],
    ['last button guard pixel',p=>change(p,67,111,1),false],
    ['first indicator guard pixel',p=>change(p,184,128,2),false],
    ['remote alpha change',p=>change(p,310,223,3),false],
  ]) {
    const a=await calibrated(t,(p,n)=>{if (n===4) paint(p)})
    const r=await a.run()
    assert.deepEqual([r.dispatched,posts(a),r.receipts,r.verified],ok?[1,1,1,1]:[1,0,0,0],name)
    assert.equal(a.audit.at(-1).verdict,ok?'success':'unknown',name)
  }
})

function stamp(p,seed,x,y) {
  const tile=icon(seed).pixels
  for (let j=0;j<16;j++) p.set(tile.subarray(j*64,j*64+64),4*((y+j)*320+x))
}

test('adaptive review vetoes even an imperfect rival outside the target area after a one-level change',async t=>{
  // The trusted background includes a patch at distance 15. A distance
  // of 14 is too weak to certify a target, but close enough to veto one.
  for (const [seed,distance] of [[1,16],[1,14],[2,14],[1,0]]) {
    function patch(p,offset) {
      stamp(p,seed,256,176)
      for (let y=176;y<192;y++) for (let x=256;x<272;x++) p[4*(y*320+x)]+=offset
    }
    const a=await calibrated(t,(p,n)=>{if (n<=4) patch(p,n===4?distance:15)})
    patch(a.options.referenceFrames.before.pixels,15)
    const r=await a.run()
    assert.deepEqual([a.seq,r.dispatched,posts(a),r.receipts,r.verified],
      distance>14?[9,1,1,1,1]:[4,1,0,0,0],`icon ${seed} at distance ${distance}`)
    assert.equal(a.audit.at(-1).verdict,distance>14?'success':'unknown')
  }
})

test('adaptive review blocks a sudden overlay, shifted hit, duplicate or premature result after approval',async t=>{
  for (const [name,paint] of [
    ['overlay',p=>{for (let y=176;y<221;y++) for (let x=16;x<86;x++) p[4*(320*y+x)+2]=220}],
    ['one-pixel shift',p=>stamp(p,1,45,88)],
    // Split the 16×16 copy across four cells, with just 64 changed pixels each.
    ['duplicate button',p=>stamp(p,1,248,184)],
    ['duplicate indicator',p=>stamp(p,2,248,184)],
    ['premature result',p=>p.set(previewScene)],
  ]) {
    const a=await calibrated(t,(p,n)=>{if (n===4) paint(p)})
    const r=await a.run()
    assert.deepEqual(a.questions.map(q=>q.kind),['action'],name)
    assert.deepEqual([a.seq,a.wire.at(-1).op,r.dispatched,posts(a),r.receipts,r.verified],[4,'review',1,0,0,0],name)
    assert.deepEqual(a.effects,[{action:'canvasPress',reads:0,verdict:'unknown'}],name)
    await a.kernel.close()
    assert.throws(a.bind,{code:'unverified'})
  }
})

test('adaptive grants remain revocable before and during review',async t=>{
  for (const [mode,at,attempts] of [['deny',2,0],['revoke',3,0],['cancel',4,1],['revoke',4,1]]) {
    const a=await calibrated(t,(p,n)=>{
      animateScene(p,n)
      if (n===at && mode==='revoke') a.grant=false
      if (n===at && mode==='cancel') a.cancel.abort()
    })
    if (mode==='deny') a.deny='action'
    const r=await a.run()
    assert.deepEqual([a.seq,r.dispatched,posts(a),r.receipts,r.verified],[at,attempts,0,0,0],mode)
    assert.equal(a.questions.length,1)
    if (mode==='deny') {
      assert.equal(r.status,'denied')
      assert.deepEqual(a.audit.filter(e=>e.id===a.questions[0].id).map(e=>e.phase),['asked','rejected'])
    }
    if (attempts) assert.equal(a.audit.at(-1).verdict,'unknown')
  }
})

test('adaptive readback rejects swapped scenes, local changes and a rollback through final confirmation',async t=>{
  for (const [name,at,paint] of [
    ['both faces but old scene',5,p=>p.set(idleScene.subarray(0,320*72*4))],
    ['wrong face',5,p=>stamp(p,1,44,88)],
    ['wrong indicator',5,p=>stamp(p,2,192,136)],
    ['duplicate result',5,p=>stamp(p,3,248,184)],
    ['rollback',6,p=>p.set(idleScene)],
    ['indicator guard',7,p=>change(p,192,128)],
    ['late overlay',8,p=>strongPatch(p,65)],
    ['late rollback',9,p=>p.set(idleScene)],
  ]) {
    const a=await calibrated(t,(p,n)=>{
      animateScene(p,n)
      if (n===at) paint(p)
    })
    const r=await a.run()
    assert.notEqual(r.status,'done',name)
    assert.deepEqual([a.seq,r.dispatched,posts(a),r.receipts,r.verified],[at,1,1,Number(at>5),Number(at>7)],name)
    assert.equal(a.audit.at(-1).verdict,'unknown',name)
    assert.equal(a.effects[0].verdict,'unknown',name)
    await a.kernel.close()
    assert.throws(a.bind,{code:'unverified'})
  }
})

test('adaptive full-frame comparison covers word boundaries, unaligned views, tails and expiry',async ()=>{
  const {adaptiveBackground}=await import('../../packages/core/dist/desktop/canvas-adaptive.js')
  const width=511,height=263,size=width*height*4
  const button={x:12,y:64,width:12,height:12}, marker={...button,x:150}
  for (const off of [0,1,2,3]) {
    // No buffer guard bytes are part of the window. A one-channel change
    // counts in any lane, even at the very end of a non-multiple of eight.
    const plane=(start,fill)=>{
      const data=new Uint8Array(size+12).fill(fill)
      return {width,height,pixels:data.subarray(start,start+size).fill(111)}
    }
    const before=plane(4,99),live=plane(off,12)
    const r=adaptiveBackground(width,height,button,marker)
    const read=()=>r.compare(live,before,()=>true)
    assert.equal(read().kind,'exact')
    for (const index of [0,1,2,3,4,5,6,7,8,131071,131072,131073,size/4-2,size/4-1]) {
      for(let ch=0;ch<4;ch++) {
        const i=index*4+ch
        live.pixels[i]^=1
        const v=read()
        if (ch===3) assert.equal(v.kind,'alpha')
        else assert.deepEqual(v,{kind:'redraw',dirty:{x:index%width,y:Math.floor(index/width),width:1,height:1}})
        live.pixels[i]^=1
      }
    }
    let checks=0
    assert.equal(r.compare(live,before,()=>++checks<2).kind,'stale')
    assert.equal(checks,2)
    r.close()
    assert.equal(read().kind,'stale')
  }
})

// Separate staged helper. The original mock above never learns prime or
// snap, so a default binding cannot silently start depending on either.
async function staged(t) {
  const a=await calibrated(t)
  a.options.staged=true
  a.trace=[]
  async function observe(q,r,signal) {
    const step=q.op+':'+(q.revision??r.revision??r.seq??'')
    a.trace.push('start '+step)
    await a.intercept?.(step,r,signal,q)
    a.trace.push('end '+step)
  }
  a.ax=observe
  const source={clock:()=>a.now,open(){
    a.opens++
    let captured
    const stamp=()=>({seq:a.seq+1,at:String((a.now+=a.frameDelay?.(a.seq+1)??24)*1e6)})
    return {
      async request(q,signal) {
        a.wire.push(q)
        const r={ok:true,n:q.n}
        switch (q.op) {
          case 'bind': Object.assign(r,{number:10,width:320,height:240}); break
          case 'warm': case 'arm': break
          case 'prime': r.seq=a.seq+1; break
          case 'prefetch':
            assert.equal(a.wire[0].overlap,true)
            assert.equal(a.seq,3)
            assert.equal(captured,undefined)
            assert.deepEqual(Object.keys(q).sort(),['n','op'])
            captured=stamp()
            Object.assign(r,captured)
            break
          case 'snap':
            captured=stamp()
            Object.assign(r,captured)
            break
          case 'frame': case 'review': {
            const sample=q.op==='review' && !a.wire[0].overlap ? stamp() : captured
            if (!sample) throw Error('frame without a snapshot')
            a.seq=sample.seq
            Object.assign(r,sample,{pixels:Buffer.from(a.active(a.seq)?previewScene:idleScene)})
            captured=undefined
            break
          }
          case 'press': Object.assign(r,{id:q.id,seq:q.seq,posted:true}); break
          default: throw Error('unexpected staged operation')
        }
        await observe(q,r,signal)
        return r
      },
      async close(){ a.closes++ },
    }
  }}
  a.bind=()=>externalBinding(a.options,source)
  return a
}

test('staging requires explicit adaptive review and stays off the original wire by default',async t=>{
  for (const invalid of [{staged:1},{staged:'true'},{staged:'unchecked'},{staged:'paced',adaptive:false},
    {staged:'balanced',adaptive:false},{staged:'balanced',motion:false},{staged:'balanced',referenceFrames:undefined},
    {staged:'paired',adaptive:false},{staged:'paired',motion:false},{staged:'paired',referenceFrames:undefined},
    {staged:'overlap',adaptive:false},{staged:'overlap',motion:false},{staged:'overlap',referenceFrames:undefined},
    {staged:'paced',motion:false},{adaptive:false},{adaptive:undefined},{motion:false}]) {
    const a=await staged(t)
    Object.assign(a.options,invalid)
    assert.throws(a.bind,{code:'invalid'})
    assert.equal(a.opens,0)
  }
  for (const explicit of [false,true]) {
    const a=await calibrated(t)
    if (explicit) a.options.staged=false
    assert.equal((await a.run()).status,'done')
    assert.ok(!a.wire.some(q=>'staged' in q || 'paired' in q || 'overlap' in q || q.op==='prime' || q.op==='snap'))
  }
})

const nextTurn=()=>new Promise(resolve=>setImmediate(resolve))

test('staged AX reads overlap prime, validation overlaps pixels, and only a checked frame can release review',async t=>{
  const a=await staged(t)
  // Yield both sides of each pair for one event-loop turn. A sequential
  // implementation necessarily ends its first request before the other starts.
  const checks=[]
  a.intercept=async (step,r,_,q)=>{
    if (q.op==='validateCanvas') checks.push(q)
    if (r.pixels) animateScene(r.pixels,r.seq)
    if (step!=='prime:4' && /^(read|prime|validateCanvas|frame):/.test(step)) await nextTurn()
  }
  const r=await a.run()
  assert.deepEqual([r.status,r.dispatched,posts(a),r.receipts,r.verified],['done',1,1,1,1])
  const before=(left,right)=>{
    const i=a.trace.indexOf(left),j=a.trace.indexOf(right)
    assert.ok(i>=0 && j>i,`${left} must precede ${right}`)
  }
  const overlap=(x,y)=>{
    before('start '+x,'end '+y)
    before('start '+y,'end '+x)
  }
  assert.deepEqual(a.checks,[3,4,5,6,7,8,9,10])
  for (const seq of [1,2,3,5,6,7,8,9]) {
    const rev=seq<4?seq+2:seq+1
    overlap('read:'+rev,'prime:'+seq)
    before('end read:'+rev,'start snap:'+seq)
    before('end prime:'+seq,'start snap:'+seq)
    before('end snap:'+seq,'start validateCanvas:'+rev)
    before('end snap:'+seq,'start frame:'+seq)
    overlap('validateCanvas:'+rev,'frame:'+seq)
  }
  before('end frame:3','start prime:4')
  before('start prime:4','end validateCanvas:5')
  before('end validateCanvas:5','start review:4')
  before('end prime:4','start review:4')
  before('end review:4','start press:4')
  assert.deepEqual(a.questions.map(q=>q.kind),['action','done'])
  const [{id}]=a.questions
  const group=['prime','snap','frame']
  assert.deepEqual(a.wire.map(q=>q.op),['bind','warm',...group,...group,'arm',...group,'prime','review','press',
    ...group,...group,...group,...group,...group])
  assert.equal(a.wire[0].staged,true)
  const arm=a.wire[8]
  for (const q of checks) {
    assert.deepEqual([q.pid,q.window,q.ref,q.frameWidth,q.frameHeight],[42,'1','guard1',320,240])
    assert.deepEqual([q.box,q.resultBox],[arm.box,arm.marker])
  }
  for (const [i,q] of a.wire.entries()) {
    assert.equal(q.n,i+1)
    if (group.includes(q.op)) assert.deepEqual(q,{op:q.op,n:i+1})
  }
  assert.deepEqual(a.wire[13],{op:'review',n:14,id,x:52,y:96,seq:3,at:'122000000'})
  assert.deepEqual(a.wire[14],{op:'press',n:15,id,x:52,y:96,seq:4,at:'146000000'})
  assert.deepEqual(a.effects,[{action:'canvasPress',reads:3,verdict:'success'}])
  assert.equal(a.audit.at(-1).verdict,'success')
})

test('staged metadata must agree with the source pixels, with no fallback on a partial reply',async t=>{
  for (const [step,corrupt] of [
    ['prime:3',r=>r.seq++],
    ['prime:3',r=>r.ok=false],
    ['prime:3',r=>r.at='122000000'],
    ['read:5',r=>r.canvas.ref='different'],
    ['snap:3',r=>r.seq--],
    ['snap:3',r=>delete r.at],
    ['snap:3',r=>r.pixels=off],
    ['snap:3',r=>r.n--],
    ['frame:3',r=>r.seq++],
    ['frame:3',r=>r.at='121999999'],
    ['frame:3',r=>r.pixels=r.pixels.subarray(4)],
    ['frame:3',r=>change(r.pixels,44,88)],
    ['validateCanvas:5',r=>r.valid=false],
    ['validateCanvas:5',r=>{throw Error('AX unavailable')}],
    ['prime:4',r=>r.seq--],
    ['prime:4',r=>r.ok=false],
  ]) {
    const a=await staged(t)
    a.intercept=(key,r)=>{if (key===step) corrupt(r)}
    const r=await a.run()
    assert.ok(a.trace.includes('start '+step),step)
    assert.deepEqual([posts(a),r.receipts,r.verified],[0,0,0],step)
    assert.ok(!a.wire.some(q=>q.op==='review'),step)
    if (step==='read:5' || step==='prime:3') assert.ok(!a.trace.includes('start snap:3'),step)
    if (step==='snap:3') assert.ok(!a.trace.includes('start frame:3'),step)
    if (step==='frame:3') assert.ok(!a.trace.includes('start prime:4'),step)
    assert.deepEqual(a.questions.map(q=>q.kind),['action'],step)
  }
})

test('a staged frame must match every nanosecond even after long system uptime',async t=>{
  for (const offset of [0n,1n]) {
    const a=await staged(t)
    a.now=10_000_000_000
    let header,payload
    a.intercept=(step,r)=>{
      if (step==='snap:3') header=r.at
      if (step==='frame:3') payload=r.at=String(BigInt(r.at)+offset)
    }
    const r=await a.run()
    assert.equal(BigInt(payload)-BigInt(header),offset)
    assert.equal(Number(header),Number(payload))
    assert.deepEqual([posts(a),r.receipts,r.verified],offset===0n?[1,1,1]:[0,0,0])
  }
})

for (const policy of [true,'balanced','paired']) test('staged='+policy+' keeps its original PTS across AX waits, transfer and speculative prime',async t=>{
  for (const [step,delay,ok] of [
    ['frame:3',120.000001,false],
    ['validateCanvas:5',120.000001,false],
    ['prime:4',96,true], // 96 ms of preparation plus 24 ms until the review frame
    ['prime:4',97,false],
    ['review:4',60,true],
    ['review:4',60.000001,false],
  ]) {
    const a=await staged(t)
    a.options.staged=policy
    a.intercept=key=>{if (key===step) a.now+=delay}
    const r=await a.run()
    assert.ok(a.trace.includes('start '+step),step)
    assert.deepEqual([posts(a),r.receipts,r.verified],ok?[1,1,1]:[0,0,0],step)
    assert.equal(r.status==='done',ok,step)
  }
})

for (const policy of [true,'balanced','paired']) test('staged='+policy+' cannot turn a denial, cancellation or withdrawn grant into input',async t=>{
  const denied=await staged(t)
  denied.options.staged=policy
  denied.deny='action'
  const result=await denied.run()
  assert.deepEqual([result.status,result.dispatched,posts(denied)],['denied',0,0])
  assert.ok(!denied.trace.includes('start prime:3') && !denied.wire.some(q=>q.op==='arm'))
  for (const [step,action] of [
    ['read:5','revoke'],['prime:3','cancel'],['frame:3','stop'],
    ['validateCanvas:5','cancel'],['prime:4','revoke'],['review:4','stop'],
  ]) {
    const a=await staged(t)
    a.options.staged=policy
    const pending=Promise.withResolvers(), release=Promise.withResolvers()
    a.intercept=key=>{
      if (key===step) {pending.resolve(true); return release.promise}
    }
    const run=a.run()
    assert.ok(await Promise.race([pending.promise,run.then(()=>false)]),step)
    await nextTurn()
    if (action==='stop') a.kernel.stop()
    if (action==='cancel') a.cancel.abort()
    if (action==='revoke') a.grant=false
    release.resolve()
    const r=await run
    assert.deepEqual([posts(a),r.receipts,r.verified],[0,0,0],step)
    assert.equal(a.wire.some(q=>q.op==='review'),step==='review:4',step)
    assert.equal(a.questions.length,1)
  }
})

test('a slow prime cannot restart a completed AX lease or release a late snapshot',async t=>{
  const a=await staged(t)
  let resolved
  const read=Promise.withResolvers()
  a.intercept=async key=>{
    if (key==='read:5') read.resolve()
    if (key==='prime:3') {
      await read.promise
      // Let the AX read settle. Keep the synthetic source clock fixed.
      await nextTurn()
      resolved=true
      await new Promise(resolve=>setTimeout(resolve,135))
    }
  }
  const result=await a.run()
  assert.ok(resolved)
  assert.deepEqual([posts(a),result.dispatched,result.verified],[0,0,0])
  assert.ok(!a.trace.includes('start snap:3'))
})

for (const policy of [true,'balanced','paired']) test('staged='+policy+' expiry before frame one or immediately after posting cannot manufacture a result',async t=>{
  // Reproduce the two different stop points seen on a busy desktop.
  for (const seq of [1,5]) {
    const a=await staged(t)
    a.options.staged=policy
    a.intercept=(key,r)=>{
      if (key!=='snap:'+seq) return
      delete r.seq
      delete r.at
      Object.assign(r,{ok:false,error:'expired'})
    }
    const result=await a.run()
    assert.ok(a.trace.includes('start snap:'+seq))
    assert.equal(a.wire.at(-1).op,'snap')
    assert.deepEqual([result.receipts,result.verified],[0,0])
    assert.equal(a.audit.some(e=>['receipt','verified'].includes(e.phase)),false)
    if (seq===1) {
      assert.deepEqual([result.status,result.dispatched,posts(a),a.questions.length],['blocked',0,0,0])
      continue
    }
    assert.deepEqual([result.status,result.dispatched,posts(a),a.questions.length],['unverified',1,1,1])
    const effects=policy==='paired' ? a.effects.map(({failure,...rest})=>rest) : a.effects
    assert.deepEqual(effects,[{action:'canvasPress',reads:1,verdict:'unknown'}])
    assert.equal(a.audit.at(-1).verdict,'unknown')
    await a.kernel.close()
    assert.throws(a.bind,{code:'unverified'})
  }
})

// Replay bursty replies on a virtual clock. No wall-clock assumption about the
// host, and no change to the expiry threshold to manufacture a successful run.
test('paced preflight joins a slow AX read without aging the window proof out of its source frame',async t=>{
  let ms=0
  t.mock.method(performance,'now',()=>ms)
  t.mock.timers.enable({apis:['setTimeout']})
  for (const policy of [true,'paced']) {
    const a=await staged(t)
    a.options.staged=policy
    const begin=Promise.withResolvers(), release=Promise.withResolvers()
    const starts=[]
    let primeAt
    a.intercept=async (key,r)=>{
      if (key==='read:2') ms+=46
      if (key==='read:3') { begin.resolve(); await release.promise }
      if (key==='prime:1') { starts.push(ms); primeAt=ms+40 }
      if (key==='snap:1') {
        ms+=38
        if (ms-primeAt>60) { delete r.seq; delete r.at; Object.assign(r,{ok:false,error:'expired'}) }
      }
    }
    const start=ms
    const run=a.run()
    await begin.promise
    await nextTurn()
    ms+=22
    t.mock.timers.tick(22)
    await nextTurn()
    if (policy==='paced') assert.deepEqual(starts,[])
    ms++
    t.mock.timers.tick(1)
    await nextTurn()
    assert.deepEqual(starts,[start+46+(policy==='paced'?23:0)])
    ms+=45
    t.mock.timers.tick(45)
    if (policy==='paced') t.mock.timers.reset()
    release.resolve()
    const r=await run
    assert.equal(a.wire[0].staged,true)
    assert.deepEqual([r.status,posts(a),r.receipts,r.verified],policy==='paced' ?
      ['done',1,1,1] : ['blocked',0,0,0])
  }
})

test('paced preflight does not sleep through a fast reply, or prime frame five before a brief redraw',async t=>{
  const a=await staged(t)
  a.options.staged='paced'
  let ms=0
  t.mock.method(performance,'now',()=>ms)
  t.mock.timers.enable({apis:['setTimeout']})
  a.intercept=async key=>{
    if (key==='read:2') ms+=75
    if (key==='read:3' || key==='read:6') await nextTurn()
    if (key==='prime:5') t.mock.timers.reset()
  }
  const r=await a.run()
  assert.equal(r.status,'done')
  for (const [seq,rev] of [[1,3],[5,6]]) {
    const i=a.trace.indexOf('end read:'+rev),j=a.trace.indexOf('start prime:'+seq)
    assert.ok(i>=0 && j>i)
    assert.equal(a.trace.filter(s=>s==='start prime:'+seq).length,1)
  }
  assert.deepEqual(a.checks,[3,4,5,6,7,8,9,10])
  assert.deepEqual(a.questions.map(q=>q.kind),['action','done'])
  assert.equal(posts(a),1)
})

for (const policy of ['paced','balanced']) test(policy+' delay is cancellable, bounded, and cannot release a late read or a stale grant',async t=>{
  let ms=0
  t.mock.method(performance,'now',()=>ms)
  t.mock.timers.enable({apis:['setTimeout']})
  for (const mode of ['abort','revoke','stop','read-failure','slow-window','slow-AX']) {
    const a=await staged(t)
    a.options.staged=policy
    const entered=Promise.withResolvers(),release=Promise.withResolvers()
    a.intercept=async key=>{
      if (key==='read:2') ms+=policy==='balanced'?30:120
      if (key==='read:3') {
        entered.resolve()
        await release.promise
        if (mode==='read-failure') throw Error('stale')
      }
      if (key==='prime:1' && mode==='slow-window') ms+=121
    }
    const run=a.run()
    await entered.promise
    if (mode==='abort') a.cancel.abort()
    if (mode==='revoke') a.grant=false
    if (mode==='stop') a.kernel.stop()
    if (mode==='slow-AX') {
      ms+=30
      t.mock.timers.tick(30)
      await nextTurn()
      assert.ok(a.trace.includes('start prime:1'))
      a.grant=false
    }
    release.resolve()
    const r=await run
    t.mock.timers.tick(200)
    await nextTurn()
    assert.equal(a.wire.filter(q=>q.op==='prime').length,mode.startsWith('slow-')?1:0,mode)
    assert.ok(!a.wire.some(q=>['snap','arm','review','press'].includes(q.op)),mode)
    assert.deepEqual([r.dispatched,r.receipts,r.verified,a.questions.length],[0,0,0,0],mode)
  }
})

// One synthetic monotonic clock for scheduling. The source clock has its
// own origin and advances by the configured request-to-PTS delay. Each
// operation below holds its reply independently, including parallel reads.
async function scheduled(t,policy,hot,rows,setup) {
  const a=await staged(t)
  a.options.staged=policy
  const trace=[]
  let ms=0
  const clock=t.mock.method(performance,'now',()=>ms)
  t.mock.timers.enable({apis:['setTimeout']})
  const pause=ms=>new Promise(resolve=>setTimeout(resolve,ms))
  a.frameDelay=seq=>rows[seq-1]?.pts??24
  a.intercept=async (key,r)=>{
    const [op,id]=key.split(':')
    if (key==='read:2') { ms+=hot; return }
    const rev=Number(id)
    const seq=op==='read'||op==='validateCanvas'?rev-(rev<6?2:1):rev
    const row=rows[seq-1]
    if (!row) return
    const timing=trace[seq-1]??={}
    if (op==='read') {
      timing.start=ms
      await pause(row.ax)
      timing.ax=ms
    } else if (op==='prime') {
      // A paired second prime consumes frame one's post-check as issued.
      if (seq===2 && timing.checked!==undefined) return
      timing.prime=ms
      await pause(row.window)
      timing.checked=ms
    } else if (op==='snap') {
      timing.pts=Number(r.at)/1e6
      timing.idle=ms+row.pts-timing.checked
      if (timing.idle>60 || ms+row.pts-timing.prime>120) {
        r.ok=false
        return
      }
      await pause(row.snap)
    } else if (op==='validateCanvas') {
      timing.age=ms-timing.ax
      await pause(row.check)
      if (r.next) (trace[seq]??={}).ax=ms
      if (row.interrupted) r.ok=false
    } else if (op==='frame' && row.postCheck) {
      const prime=ms
      await pause(row.postCheck)
      if (a.wire[0].paired) Object.assign(trace[seq]??={},{prime,checked:ms})
    }
  }
  setup?.(a,cost=>{ ms+=cost })
  try {
    let done=false
    const run=a.run().finally(()=>done=true)
    for (let i=0;i<1500 && !done;i++) {
      await nextTurn()
      ms++
      t.mock.timers.tick(1)
    }
    assert.ok(done,'unexpected extra wait')
    return {result:await run,a,trace}
  } finally {
    t.mock.timers.reset()
    clock.mock.restore()
  }
}

test('balanced spends less of the AX lease waiting for the window on two interrupted slow scans',async t=>{
  // Rounded observed times. The last scans were interrupted. Even if
  // their measured partial work now fits, the missing answer stays missing.
  for (const row of [
    {hot:41,ax:66,window:62,pts:49,snap:74,check:46,interrupted:true},
    {hot:48,ax:45,window:46,pts:52,snap:62,check:47,interrupted:true},
  ]) {
    const ages=[]
    for (const policy of ['paced','balanced']) {
      const {result,a,trace:[first]}=await scheduled(t,policy,row.hot,[row])
      assert.ok(first.idle<=60 && first.age>=row.snap)
      ages.push(first.age)
      assert.deepEqual([result.dispatched,result.verified,posts(a),a.questions.length],[0,0,0,0])
      assert.deepEqual(a.checks,[3])
    }
    assert.ok(ages[0]-ages[1]>=10)
  }
})

test('balanced can recover a full check without relaxing the AX deadline or reusing evidence',async t=>{
  const row={ax:46,window:46,pts:42,snap:54,check:49}
  for (const [policy,check,success] of [['paced',49,false],['balanced',49,true],['balanced',58,true],['balanced',59,false]]) {
    const {result,a}=await scheduled(t,policy,44,[{...row,check}])
    assert.equal(a.wire[0].staged,true)
    assert.deepEqual([posts(a),result.receipts,result.verified],success?[1,1,1]:[0,0,0])
    assert.deepEqual(a.questions.map(v=>v.kind),success?['action','done']:[])
    if (success) {
      assert.equal(result.status,'done')
      assert.deepEqual(a.checks,[3,4,5,6,7,8,9,10])
      for (const [seq,rev] of [[1,3],[3,5],[5,6],[9,10]]) {
        const steps=['end snap:'+seq,'start validateCanvas:'+rev,'start frame:'+seq]
        const positions=steps.map(k=>a.trace.indexOf(k))
        assert.ok(positions[0]>=0 && positions[0]<positions[1] && positions[1]<positions[2])
      }
    } else assert.deepEqual(a.checks,[3])
  }
})

test('balanced only uses current binding timings, honours a stale source, and cannot release a denied action',async t=>{
  const fastWindow={ax:24,window:4,pts:38,snap:39,check:4}
  const slowWindow={ax:7,window:20,pts:38,snap:39,check:4}
  const deny=a=>{a.deny='action'}
  for (const [row,expected] of [[fastWindow,16],[slowWindow,0],[{...fastWindow,pts:52,snap:54},20]]) {
    const {result,a,trace:[first,second]}=await scheduled(t,'balanced',24,[row,row],deny)
    assert.equal(first.prime-first.start,Math.min(12,row.ax))
    assert.equal(second.prime-second.start,expected)
    assert.deepEqual([result.status,a.questions.length,posts(a)],['denied',1,0])
    assert.deepEqual(a.checks,[3,4])
  }
  const {a,trace:[first]}=await scheduled(t,'balanced',24,[{...fastWindow,pts:53,snap:54}])
  assert.equal(first.idle,61)
  assert.deepEqual([a.questions.length,posts(a),a.checks.length],[0,0,0])
  assert.equal(a.wire.filter(q=>q.op==='snap').length,1)
})

test('balanced redraw allowance is bounded and the burst does not train future reads',async t=>{
  const burst={ax:44,window:5,pts:36,snap:43,check:5}
  const {a,result,trace}=await scheduled(t,'balanced',12,[,,,,burst,{...burst,ax:18}])
  assert.equal(trace[4].prime-trace[4].start,30)
  assert.equal(trace[5].prime-trace[5].start,0)
  assert.deepEqual([result.status,posts(a),result.receipts,result.verified],['done',1,1,1])
})

test('balanced stops an expired initial pair before requesting any more pixels',async t=>{
  let ms=0
  t.mock.method(performance,'now',()=>ms)
  // The two historical scans each completed within 120 ms. Their AX
  // replies were 174.51 ms apart and the source frames 175.611 ms apart.
  for (const [axGap,sourceGap,snaps,approved] of [
    [174.51,175.611,1,false],
    [120.001,90,1,false],
    [90,175.611,1,false],
    [90,120.001,2,false],
    [120,120,8,true],
  ]) {
    const a=await staged(t)
    a.options.staged='balanced'
    a.intercept=async key=>{
      if (key==='read:4') { ms+=axGap; a.now+=sourceGap-24 }
    }
    const result=await a.run()
    assert.equal(a.wire.filter(q=>q.op==='snap').length,snaps)
    assert.equal(a.wire.filter(q=>q.op==='frame').length,approved?8:1)
    assert.deepEqual([a.questions.length,posts(a),result.verified],approved?[2,1,1]:[0,0,0])
    if (!approved) assert.deepEqual(a.checks,[3])
  }
})

test('paired only joins the first boundary and keeps the independent checks before and after posting',async t=>{
  for (const policy of [true,'paced','balanced','paired']) {
    const a=await staged(t)
    a.options.staged=policy
    const checks=[]
    a.intercept=async (step,_,signal,q)=>{
      if (q.op==='validateCanvas') checks.push(q)
      if (step==='validateCanvas:3' || step==='frame:1') await nextTurn()
    }
    const r=await a.run()
    const join=policy==='paired'
    assert.ok(!a.wire.some(q=>'overlap' in q || q.op==='prefetch'))
    assert.deepEqual([r.status,posts(a),r.receipts,r.verified],['done',1,1,1])
    assert.equal(a.wire[0].staged,true)
    assert.deepEqual(a.wire.filter(q=>'paired' in q).map(q=>[q.op,q.paired]),join?[['bind',true]]:[])
    assert.deepEqual(checks.filter(q=>'nextCanvas' in q).map(q=>[q.revision,q.nextCanvas]),join?[[3,true]]:[])
    assert.deepEqual(a.checks,[3,4,5,6,7,8,9,10])
    assert.deepEqual(a.trace.filter(k=>k.startsWith('start read:')).map(k=>Number(k.split(':')[1])),
      join?[1,2,3,5,6,7,8,9,10]:[1,2,3,4,5,6,7,8,9,10])
    for (const key of ['end validateCanvas:3','end frame:1','end prime:2']) {
      const end=a.trace.indexOf(key)
      assert.ok(end>=0 && end<a.trace.indexOf('start snap:2'))
    }
    assert.deepEqual(a.questions.map(q=>q.kind),['action','done'])
    assert.deepEqual(a.audit.filter(e=>e.id===a.questions[0].id).map(e=>[e.phase,e.frame]),
      [['asked',2],['allowed',2],['released',3],['dispatch',3],['receipt',5],['verified',7]])
  }
})

test('paired rejects missing, malformed or mismatched guards without falling back to another read',async t=>{
  for (const change of [
    r=>delete r.next,r=>r.next=null,r=>r.next.id=r.id,r=>r.next.revision--,r=>r.next.revision++,
    r=>r.next.panel=true,r=>r.next.controls=[{role:'button',ref:'c1',label:'OK',enabled:true}],
    r=>r.next.canvas.ref='different',r=>r.next.canvas.foreground=true,r=>r.next.canvas.width++,
    r=>r.next.canvas.extra=true,r=>r.valid=false,r=>r.id--,
  ]) {
    const a=await staged(t)
    a.options.staged='paired'
    a.intercept=(step,r)=>{ if (step==='validateCanvas:3') change(r) }
    const result=await a.run()
    assert.deepEqual(a.checks,[3],String(change))
    assert.ok(!a.trace.includes('start read:4') && !a.trace.includes('start snap:2'),String(change))
    assert.deepEqual([a.questions.length,posts(a),result.verified],[0,0,0])
  }
})

test('paired always validates frame two and discards both halves on interference or cancellation',async t=>{
  for (const [step,alter] of [
    ['validateCanvas:3',a=>a.cancel.abort()],['frame:1',a=>a.grant=false],
    ['prime:2',(_,r)=>r.seq--],['snap:2',a=>a.kernel.stop()],
    ['frame:2',(_,r)=>change(r.pixels,44,88)],['validateCanvas:4',(_,r)=>r.valid=false],
    ['validateCanvas:4',(_,r)=>r.next={}],['validateCanvas:4',a=>a.cancel.abort()],
  ]) {
    const a=await staged(t)
    a.options.staged='paired'
    a.intercept=(key,r)=>{ if (key===step) alter(a,r) }
    const result=await a.run()
    assert.ok(a.trace.includes('start '+step),step)
    assert.ok(!a.wire.some(q=>q.op==='arm' || q.op==='review'))
    assert.deepEqual([a.questions.length,result.dispatched,posts(a),result.verified],[0,0,0,0],step)
  }
})

test('paired cannot restart the next AX lease when the first frame arrives later',async t=>{
  let ms=0
  t.mock.method(performance,'now',()=>ms)
  for (const age of [120,121]) {
    const a=await staged(t)
    a.options.staged='paired'
    a.deny='action'
    const start=ms
    a.intercept=async key=>{
      if (key==='frame:1') { await nextTurn(); ms+=20 }
      if (key==='validateCanvas:4') ms=start+age
    }
    await a.run()
    assert.deepEqual(a.checks,[3,4])
    assert.deepEqual([a.questions.length,posts(a)],[age===120?1:0,0])
  }
})

test('paired enforces the source interval separately and cannot re-use the joined AX revision after approval',async t=>{
  for (const [gap,replay,status] of [[120,false,'done'],[120.001,false,'blocked'],[120,true,'stale']]) {
    const a=await staged(t)
    a.options.staged='paired'
    a.intercept=(key,r)=>{
      if (key==='prime:2') a.now+=gap-24
      if (key==='read:5' && replay) r.revision=4
    }
    const result=await a.run()
    assert.equal(result.status,status)
    assert.equal(a.trace.includes('start frame:2'),gap<=120)
    assert.equal(a.trace.includes('start read:5'),gap<=120)
    assert.equal(a.trace.includes('start snap:3'),status==='done')
    assert.equal(posts(a),status==='done'?1:0)
  }
})

test('paired replays the two slow Blender observations without extending either native deadline',async t=>{
  // Rounded P5.5 timings. The next prime inherits the 39 ms window check,
  // and the next AX read comes from the 63 ms check. End at denial because
  // this recording contains no third frame, approval or delivered input.
  for (const [policy,pts,expected] of [['balanced',27,0],['paired',27,1],['paired',36,1],['paired',37,0]]) {
    const rows=[
      {ax:64,window:52,pts:34,snap:46,check:63,postCheck:39},
      {ax:65,window:63,pts,snap:37,check:64},
    ]
    const {a,result,trace:[first,second]}=await scheduled(t,policy,50,rows,a=>{
      a.deny='action'
      // Reconstruct source time including the real wait between requests.
      const origin=a.now
      a.frameDelay=n=>origin+performance.now()+rows[n-1].pts-a.now
    })
    assert.deepEqual([a.questions.length,posts(a),result.verified],[expected,0,0])
    assert.deepEqual(a.checks,expected?[3,4]:[3])
    assert.equal(second.ax-first.ax,policy==='paired'?109:174)
    if (policy==='paired') {
      assert.equal(second.idle,24+pts)
      assert.equal(second.pts-first.pts,109+pts-34)
    } else assert.equal(second.pts,undefined)
    if (expected) assert.equal(result.status,'denied')
  }
})

test('paired reserves third AX time for both audit writes and still withdraws at 121 ms',async t=>{
  // Rounded observations from the Blender comparison. Only the SDK
  // scheduling and synchronous journal cost are simulated here.
  for (const charge of [10,12,13]) {
    const rows=[
      {ax:65,window:50,pts:26,snap:36,check:61,postCheck:26},
      {pts:18,snap:28,check:62},
      {ax:64,window:55,pts:31,snap:39,check:69},
    ]
    let auditedAt
    const {a,result,trace:[first,second,third]}=await scheduled(t,'paired',42,rows,(a,spend)=>{
      a.event=e=>{
        if (e.phase==='released') spend(4)
        if (e.phase==='dispatch') { spend(charge-4); auditedAt=performance.now() }
      }
    })
    assert.equal(first.prime-first.start,9)
    assert.equal(second.idle,53)
    assert.equal(third.prime-third.start,5)
    assert.equal(third.age,39)
    assert.equal(auditedAt-third.ax,108+charge)
    assert.deepEqual(a.audit.slice(3,6).map(e=>e.phase),['allowed','released','dispatch'])
    const expired=charge>12
    assert.deepEqual([result.status,result.dispatched,posts(a),result.verified],
      expired?['stale',0,0,0]:['done',1,1,1])
    assert.equal(a.wire.filter(q=>q.op==='review').length,expired?0:1)
  }
})

// Hold the two replies independently. The fourth capture is a review on the
// window pipe, not a snap. A dispatch audit event alone is not a click.
async function heldReview(t,{axFirst=true,atAX,atPrime,between,delay=12}={}) {
  const a=await staged(t)
  a.options.staged='paired'
  // Stamp the synthetic review on a whole millisecond. A fractional AX
  // offset must not make the helper emit decimal nanoseconds on the wire.
  a.frameDelay=n=>n===4?Math.ceil(a.now)+delay-a.now:24
  const ax=Promise.withResolvers(), prime=Promise.withResolvers()
  a.intercept=async (key,r)=>{
    if (key==='validateCanvas:5') { await ax.promise; atAX?.(a,r) }
    if (key==='prime:4') { await prime.promise; atPrime?.(a,r) }
  }
  t.mock.timers.enable({apis:['setTimeout']})
  const run=a.run()
  await nextTurn()
  const pending=['validateCanvas:5','prime:4'].filter(key=>a.trace.includes('start '+key))
  const [first,last]=axFirst?[ax,prime]:[prime,ax]
  first.resolve()
  await nextTurn()
  const phases=a.audit.map(e=>e.phase)
  const waiting=a.wire.at(-1)?.op
  between?.(a)
  last.resolve()
  await nextTurn()
  t.mock.timers.tick(35) // Successful paths take a second verification read.
  const result=await run
  t.mock.timers.reset()
  await nextTurn() // A discarded preflight may reject after the kernel has retired.
  assert.deepEqual(pending,['validateCanvas:5','prime:4'])
  assert.equal(waiting,'prime')
  assert.equal(a.trace.filter(k=>k==='start prime:4').length,1)
  assert.ok(!a.trace.includes('start snap:4'))
  return {a,phases,result}
}

test('paired review releases the third frame independently and withdraws an expired queue entry',async t=>{
  let ms=0
  t.mock.method(performance,'now',()=>ms)
  // P5.6 Blender offsets relative to the third AX observation. The original
  // windows all missed 120 ms, despite their younger source frames. Also
  // simulate a timely preflight with the same AX and source timestamps.
  for (const [ax,late,pts] of [[119.45,136.45,34.09],[114.43,120.76,20.66],[117.20,123.60,24.06]]) {
    for (const prime of [late,120]) {
      const start=ms
      const {a,phases,result}=await heldReview(t,{
        atAX(a){ ms=start+ax; a.now+=ax-pts },
        atPrime(a){ ms=start+prime; a.now+=prime-ax },
      })
      assert.deepEqual(phases,['started','observed','asked','allowed','released','dispatch'])
      const valid=prime===120
      assert.deepEqual([result.dispatched,posts(a),result.receipts,result.verified],Array(4).fill(+valid))
      const id=a.questions[0].id
      assert.deepEqual(a.wire.filter(q=>q.op==='review'||q.op==='press').map(q=>[q.op,q.id,q.seq]),
        valid?[['review',id,3],['press',id,4]]:[])
      assert.deepEqual(a.questions.map(q=>q.kind),valid?['action','done']:['action'])
      assert.equal(result.status,valid?'done':'stale')
    }
  }
})

test('paired review never lets a ready fourth preflight substitute for the third AX check',async t=>{
  let ms=0
  t.mock.method(performance,'now',()=>ms)
  for (const [atAX,valid] of [
    [()=>{ms+=120},true],
    [()=>{ms+=120.001},false],
    [(_,r)=>{r.valid=false},false],
    [(_,r)=>{r.id--},false],
  ]) {
    const {a,phases,result}=await heldReview(t,{axFirst:false,atAX})
    assert.deepEqual(phases,['started','observed','asked','allowed'])
    assert.equal(a.trace.includes('start review:4'),valid)
    assert.deepEqual([result.dispatched,posts(a),result.receipts,result.verified],Array(4).fill(+valid))
  }
})

test('paired review discards cancelled, mismatched or failed preflights without input or retry',async t=>{
  t.mock.method(performance,'now',()=>0)
  const fail=()=>{throw Error('late private failure')}
  for (const fault of [
    {atPrime:fail},
    {atPrime:(_,r)=>{r.seq--}},
    {atPrime:(_,r)=>{r.n--}},
    {between:a=>a.cancel.abort()},
    {between:a=>a.kernel.stop()},
    {between:a=>{a.grant=false}},
    {between:a=>{a.now+=120.001}},
    {atAX:(_,r)=>{r.valid=false},atPrime:fail},
    {atAX:fail,atPrime:fail},
    {axFirst:false,atPrime:fail},
  ]) {
    const {a,result}=await heldReview(t,fault)
    assert.ok(!a.trace.includes('start review:4'))
    assert.deepEqual([result.dispatched,posts(a),result.receipts,result.verified],[0,0,0,0])
    assert.deepEqual(a.questions.map(q=>q.kind),['action'])
    assert.doesNotMatch(JSON.stringify([a.effects,result,a.audit]),/late private failure/)
  }
})

test('paired review includes the pending preflight in the original third-frame age',async t=>{
  t.mock.method(performance,'now',()=>0)
  for (const delay of [20,21]) {
    const {a,result}=await heldReview(t,{delay,between:a=>{a.now+=100}})
    const success=delay===20
    assert.deepEqual([posts(a),result.receipts,result.verified],Array(3).fill(+success))
  }
})

test('paired review refuses the late Blender frame even if the helper returned pixels',async t=>{
  // Relative to frame three, the observed fourth PTS was +106.662 ms.
  // A fresh fourth frame must never renew the original 120 ms budget.
  const a=await staged(t)
  a.options.staged='paired'
  let third
  a.intercept=(key,r)=>{
    if (key==='frame:3') third=BigInt(r.at)
    if (key==='prime:4') a.now=Number(third+53972000n)/1e6
    if (key==='review:4') {
      r.at=String(third+106662000n)
      a.now=Number(third+134855000n)/1e6
    }
  }
  const result=await a.run()
  assert.equal(a.wire.at(-1).op,'review')
  assert.deepEqual([result.status,result.dispatched,posts(a),result.receipts,result.verified],
    ['unverified',1,0,0,0])
  assert.deepEqual(a.effects,[{action:'canvasPress',reads:0,verdict:'unknown',
    failure:{at:'dispatch',stage:'review'}}])
  assert.deepEqual(a.questions.map(q=>q.kind),['action'])
})

test('paired review can retire a hung preflight and discard a late failure',async t=>{
  let ms=0
  t.mock.method(performance,'now',()=>ms)
  t.mock.timers.enable({apis:['setTimeout']})
  for (const expire of [false,true]) {
    const a=await staged(t)
    a.options.staged='paired'
    const prime=Promise.withResolvers()
    a.intercept=async key=>{
      if (key!=='prime:4') return
      await prime.promise
      throw Error('discarded preflight')
    }
    let finished=false
    const run=a.run().finally(()=>{finished=true})
    await nextTurn()
    if (expire) { ms+=121; t.mock.timers.tick(121) }
    else a.kernel.stop()
    await nextTurn()
    const retired=finished
    prime.resolve()
    const result=await run
    await nextTurn()
    assert.ok(retired)
    assert.equal(a.wire.at(-1).op,'prime')
    assert.deepEqual([result.dispatched,posts(a),result.receipts,result.verified],[0,0,0,0])
    assert.equal(result.status,expire?'stale':'cancelled')
  }
})

test('paired budgets for the first redraw but never re-posts if that observation expires',async t=>{
  for (const [policy,ax,ok] of [['balanced',72,false],['paired',72,true],['paired',90,false]]) {
    const burst={ax,window:5,pts:36,snap:43,check:5}
    const {a,result,trace}=await scheduled(t,policy,12,[,,,,burst])
    const redraw=trace[4]
    assert.equal(redraw.prime-redraw.start,policy==='paired'?60:30)
    assert.equal(redraw.idle<=60,ok)
    assert.deepEqual([posts(a),result.receipts,result.verified],[1,+ok,+ok])
    assert.equal(result.status,ok?'done':'unverified')
    assert.deepEqual(a.questions.map(q=>q.kind),ok?['action','done']:['action'])
    assert.equal(a.effects[0].verdict,ok?'success':'unknown')
    if (!ok) assert.equal(a.effects[0].reads,1)
  }
})

test('paired checks the exact nanosecond interval even after a long system uptime',async t=>{
  for (const extra of [0n,1n]) {
    const a=await staged(t)
    a.options.staged='paired'
    a.deny='action'
    const first=9007199254740992n
    a.now=Number(first)/1e6-24
    a.frameDelay=n=>n===2 ? 120 : 24
    a.intercept=(key,r)=>{
      if (key==='snap:1'||key==='frame:1') r.at=String(first)
      if (key==='snap:2'||key==='frame:2') r.at=String(first+120000000n+extra)
    }
    const result=await a.run()
    assert.deepEqual([result.status,a.questions.length,posts(a)],extra ? ['blocked',0,0] : ['denied',1,0])
    assert.equal(a.trace.includes('start frame:2'),!extra)
  }
})

test('paired distinguishes a lost review or press reply from an absent visual receipt',async t=>{
  for (const [step,stage,bad] of [['review:4','review'],['press:4','press'],['press:4','press',true]]) {
    const a=await staged(t)
    a.options.staged='paired'
    a.intercept=(key,r)=>{
      if (key!==step) return
      if (bad) r.posted=false
      else throw Error('private helper message')
    }
    const result=await a.run()
    assert.deepEqual([result.status,posts(a),result.receipts,result.verified],
      ['unverified',Number(stage==='press'),0,0])
    assert.deepEqual(a.effects,[{action:'canvasPress',reads:0,verdict:'unknown',failure:{at:'dispatch',stage}}])
    assert.equal(a.audit.at(-1).verdict,'unknown')
    assert.equal(a.trace.includes('start prime:5'),false)
    assert.doesNotMatch(JSON.stringify([a.effects,result,a.audit]),/private helper message/)
  }
})

test('paired reports a missed first receipt with only allowlisted timing metadata',async t=>{
  const expected={at:'receipt',stage:'snap',reason:'prime-idle',phase:'pts'}
  for (const [reason,phase] of [['prime-idle','pts'],['private window name','pts'],['prime-idle','private text']]) {
    const a=await staged(t)
    a.options.staged='paired'
    a.intercept=(key,r)=>{
      if (key!=='snap:5') return
      delete r.seq
      delete r.at
      Object.assign(r,{ok:false,error:'expired',reason,phase})
    }
    const result=await a.run()
    assert.deepEqual([result.status,posts(a),result.receipts,result.verified],['unverified',1,0,0])
    assert.deepEqual(a.questions.map(q=>q.kind),['action'])
    assert.equal(a.effects.length,1)
    assert.deepEqual([a.effects[0].reads,a.effects[0].verdict],[1,'unknown'])
    if (reason===expected.reason && phase===expected.phase) assert.deepEqual(a.effects[0].failure,expected)
    assert.doesNotMatch(JSON.stringify([a.effects,a.audit,result]),/private window name|private text/)
  }
})

test('paired explains the failed read without treating a receipt or a previous verification as completion',async t=>{
  const unavailable=()=>{throw Error('private content')}
  for (const [step,at,stage,alter] of [
    ['read:6','receipt','preflight',unavailable],
    ['validateCanvas:6','receipt','validation',unavailable],
    ['prime:6','verification','preflight',unavailable],
    ['validateCanvas:7','verification','validation',r=>r.valid=false],
    ['validateCanvas:7','verification','validation',unavailable],
    ['frame:7','verification','frame',r=>r.seq--],
    ['frame:8','confirmation','pixels',r=>change(r.pixels,44,88)],
    ['read:9','confirmation','preflight',unavailable],
    ['snap:9','confirmation','snap',r=>{ r.ok=false; r.error='private content' }],
    ['validateCanvas:10','confirmation','validation',unavailable],
  ]) {
    const a=await staged(t)
    a.options.staged='paired'
    a.intercept=(key,r)=>{ if (key===step) alter(r) }
    const result=await a.run()
    assert.ok(a.trace.includes('start '+step),step)
    assert.notEqual(result.status,'done',step)
    assert.deepEqual([posts(a),result.receipts,result.verified],
      [1,Number(at!=='receipt'),Number(at==='confirmation')],step)
    assert.equal(a.audit.at(-1).verdict,'unknown')
    assert.equal(a.effects[0].verdict,'unknown')
    assert.deepEqual(a.effects[0].failure,{at,stage},step)
    assert.doesNotMatch(JSON.stringify([a.effects,a.audit,result]),/private content/)
    await a.kernel.close()
    assert.throws(a.bind,{code:'unverified'})
  }
})

test('paired cancellation during or after a post neither diagnoses a helper failure nor repeats the click',async t=>{
  for (const step of ['review:4','press:4','read:6','validateCanvas:6','frame:6','snap:9']) {
    const a=await staged(t)
    a.options.staged='paired'
    a.intercept=key=>{ if (key===step) a.cancel.abort() }
    const result=await a.run()
    assert.ok(a.trace.includes('start '+step))
    assert.notEqual(result.status,'done')
    assert.equal(posts(a),Number(step!=='review:4'))
    assert.equal(a.effects[0].verdict,'unknown')
    assert.equal(a.effects[0].failure,undefined)
    assert.equal(a.audit.at(-1).verdict,'unknown')
  }
})

// The header moves only the exposure. The fourth frame's pixels stay in
// the helper until the third AX reply, audit writes and writer checks.
async function overlapTrial(t) {
  const a=await staged(t)
  a.options.staged='overlap'
  a.event=e=>a.trace.push('audit '+e.phase)
  return a
}

test('overlap exposes frame four during AX three and joins either order before review',async t=>{
  for (const axFirst of [false,true]) {
    const a=await overlapTrial(t)
    const ax=Promise.withResolvers(), capture=Promise.withResolvers()
    a.intercept=key=>{
      if (key==='validateCanvas:5') return ax.promise
      if (key==='prefetch:4') return capture.promise
    }
    const run=a.run()
    await nextTurn()
    const pending=a.trace.slice()
    const [first,last]=axFirst?[ax,capture]:[capture,ax]
    first.resolve()
    await nextTurn()
    const held=a.trace.slice()
    last.resolve()
    const r=await run
    assert.deepEqual([r.status,r.dispatched,posts(a),r.receipts,r.verified],['done',1,1,1,1])
    for (const key of ['start validateCanvas:5','end frame:3','end prime:4','start prefetch:4'])
      assert.ok(pending.includes(key),key)
    assert.equal(held.includes('audit released'),axFirst)
    assert.equal(held.includes('start review:4'),false)
    assert.equal(held.includes('start press:4'),false)
    const before=(x,y)=>assert.ok(a.trace.includes(x) && a.trace.indexOf(x)<a.trace.indexOf(y),x+' before '+y)
    before('audit allowed','start arm:')
    before('end frame:3','start prime:4')
    before('end prime:4','start prefetch:4')
    before('end validateCanvas:5','audit released')
    before('audit dispatch','start review:4')
    before('end prefetch:4','start review:4')
    before('end review:4','start press:4')
    before('end press:4','audit receipt')
    before('audit verified','audit finished')
    const [{id},done]=a.questions
    assert.notEqual(id,done.id)
    assert.deepEqual(a.questions.map(q=>q.kind),['action','done'])
    assert.equal(a.wire[0].paired,true)
    assert.equal(a.wire[0].overlap,true)
    assert.deepEqual(a.wire.filter(q=>['prefetch','review','press'].includes(q.op)),[
      {op:'prefetch',n:14},
      {op:'review',n:15,id,x:52,y:96,seq:3,at:'122000000'},
      {op:'press',n:16,id,x:52,y:96,seq:4,at:'146000000'},
    ])
    assert.deepEqual(a.checks,[3,4,5,6,7,8,9,10])
    assert.deepEqual(a.effects,[{action:'canvasPress',reads:3,verdict:'success'}])
  }
})

test('overlap never prefetches across denial, a bad third image or a rejected prime',async t=>{
  for (const key of ['deny','frame:3','prime:4','bind:']) {
    const a=await overlapTrial(t)
    if (key==='deny') a.deny='action'
    a.intercept=(step,r)=>{
      if (step===key) {
        if (step==='frame:3') change(r.pixels,44,88)
        else r.ok=false
      }
    }
    const r=await a.run()
    assert.equal(a.wire.filter(q=>q.op==='bind').length,1)
    assert.equal(a.trace.filter(k=>k==='start prime:4').length,Number(key==='prime:4' || key==='frame:3'),key)
    assert.ok(!a.wire.some(q=>['prefetch','review','press'].includes(q.op)),key)
    assert.deepEqual([r.dispatched,r.receipts,r.verified],[0,0,0],key)
    if (key==='deny') assert.equal(r.status,'denied')
    else assert.ok(a.trace.includes('start '+key),key)
  }
})

test('overlap discards prefetched pixels when AX, authorization, audit or the run fails',async t=>{
  for (const fault of ['ax','revoke','stop','cancel','released','dispatch']) {
    const a=await overlapTrial(t)
    const ax=Promise.withResolvers()
    a.intercept=async (key,r)=>{
      if (key==='validateCanvas:5') {
        await ax.promise
        if (fault==='ax') r.valid=false
      }
    }
    a.event=e=>{if (e.phase===fault) throw Error('journal unavailable')}
    const run=a.run()
    await nextTurn()
    const early=a.trace.includes('end prefetch:4')
    if (fault==='stop') a.kernel.stop()
    if (fault==='cancel') a.cancel.abort()
    if (fault==='revoke') a.grant=false
    ax.resolve()
    const r=await run
    assert.ok(early,fault)
    assert.equal(a.wire.at(-1).op,'prefetch',fault)
    assert.deepEqual([r.dispatched,posts(a),r.receipts,r.verified],[0,0,0,0],fault)
    assert.equal(a.questions.length,1)
    assert.notEqual(r.status,'done')
  }
})

test('overlap stops before exposure if AX has already failed when the prime returns',async t=>{
  for (const fail of ['bad-reply','throw','bad-shape','stale']) {
    const a=await overlapTrial(t)
    const gate=Promise.withResolvers()
    a.intercept=async (key,r)=>{
      if (key==='prime:4') await gate.promise
      if (key!=='validateCanvas:5') return
      await nextTurn()
      if (fail==='throw') throw Error('AX unavailable')
      if (fail==='bad-shape') r.extra=true
      if (fail==='bad-reply') r.valid=false
      if (fail==='stale') a.now+=121
    }
    const run=a.run()
    await nextTurn()
    await nextTurn()
    gate.resolve()
    const r=await run
    await nextTurn()
    assert.ok(a.trace.includes('start validateCanvas:5'),fail)
    assert.equal(a.wire.at(-1).op,'prime',fail)
    assert.deepEqual([r.dispatched,r.receipts,r.verified],[0,0,0],fail)
  }
})

test('overlap rejects broken tickets, metadata with pixels and pre-exposure timestamps',async t=>{
  for (const fault of [
    r=>r.n--,r=>r.seq--,r=>delete r.at,r=>r.at='0',r=>r.at='0122000000',
    r=>r.at='122000000',r=>r.at='130000000',r=>r.at='156000001',
    r=>r.pixels=Buffer.from(idleScene),r=>r.ok=false,()=>{throw Error('unavailable')},
  ]) {
    const a=await overlapTrial(t)
    a.intercept=(key,r)=>{
      if (key==='prime:4') a.now+=10
      if (key==='prefetch:4') fault(r)
    }
    const r=await a.run()
    assert.equal(a.wire.at(-1).op,'prefetch',String(fault))
    assert.equal(a.wire.filter(q=>q.op==='prefetch').length,1)
    assert.deepEqual([r.dispatched,posts(a),r.receipts,r.verified],[0,0,0,0],String(fault))
  }
})

test('overlap binds the exact nanosecond even at long uptime and checks the whole review again',async t=>{
  for (const fault of ['none','tick','seq','target','indicator','duplicate','late','withdraw']) {
    const a=await overlapTrial(t)
    a.now=10_000_000_000
    let at
    a.intercept=(key,r)=>{
      if (key==='prefetch:4') at=r.at
      if (key!=='review:4') return
      if (fault==='tick') r.at=String(BigInt(r.at)+1n)
      if (fault==='seq') r.seq=3
      if (fault==='target') change(r.pixels,44,88)
      if (fault==='indicator') change(r.pixels,192,136)
      if (fault==='duplicate') {
        for (let y=0;y<16;y++) {
          const from=((y+88)*320+44)*4
          r.pixels.copy(r.pixels,((y+88)*320+74)*4,from,from+64)
        }
      }
      if (fault==='late') a.now+=61
      if (fault==='withdraw') a.grant=false
    }
    const r=await a.run()
    assert.ok(a.trace.includes('start review:4'),fault)
    const ok=fault==='none'
    assert.deepEqual([posts(a),r.receipts,r.verified],Array(3).fill(+ok),fault)
    if (ok) assert.equal(a.wire.find(q=>q.op==='press').at,at)
    else assert.notEqual(r.status,'done')
  }
})

test('overlap charges AX wait and journal time to both original frame timestamps',async t=>{
  for (const [delay,age,ok] of [[24,60,true],[24,60.000001,false],[60,60,true],[61,60,false]]) {
    const a=await overlapTrial(t)
    a.frameDelay=n=>n===4?delay:24
    a.event=e=>{if (e.phase==='dispatch') a.now+=age}
    const gate=Promise.withResolvers()
    a.intercept=key=>{if (key==='validateCanvas:5') return gate.promise}
    const run=a.run()
    await nextTurn()
    gate.resolve()
    const r=await run
    assert.ok(a.trace.includes('end prefetch:4'))
    assert.deepEqual([posts(a),r.receipts,r.verified],Array(3).fill(+ok))
  }
})

test('overlap retires lost prefetch replies and never retries a lost post or invents a receipt',async t=>{
  for (const fault of ['timeout','abort','lost-post','receipt']) {
    const a=await overlapTrial(t)
    const late=Promise.withResolvers()
    let ms=0
    const clock=t.mock.method(performance,'now',()=>ms)
    t.mock.timers.enable({apis:['setTimeout']})
    a.intercept=async (key,r)=>{
      if (key==='prefetch:4' && (fault==='timeout' || fault==='abort')) {
        await late.promise
        throw Error('retired read')
      }
      if (key==='press:4' && fault==='lost-post' || key==='snap:5' && fault==='receipt') r.ok=false
    }
    let finished=false
    const run=a.run().finally(()=>{finished=true})
    await nextTurn()
    if (fault==='abort') a.kernel.stop()
    ms+=121
    t.mock.timers.tick(121)
    await nextTurn()
    const retired=finished
    late.resolve()
    const r=await run
    await nextTurn()
    t.mock.timers.reset()
    clock.mock.restore()
    const posted=fault==='lost-post' || fault==='receipt'
    if (!posted) assert.ok(retired,fault)
    assert.deepEqual([posts(a),r.receipts,r.verified],[+posted,0,0],fault)
    assert.equal(a.wire.filter(q=>q.op==='prefetch').length,1)
    assert.equal(a.questions.length,1)
    assert.notEqual(r.status,'done')
  }
})

test('overlap requires a bound, current plane before the read-only fourth prime',async t=>{
  for (const fault of ['ticket','sequence','expired','length','shared']) {
    const a=await overlapTrial(t)
    a.intercept=(key,r)=>{
      if (key!=='frame:3') return
      if (fault==='ticket') r.at=String(BigInt(r.at)+1n)
      if (fault==='sequence') r.seq++
      if (fault==='expired') a.now+=121
      if (fault==='length') r.pixels=r.pixels.subarray(1)
      if (fault==='shared') r.pixels=new Uint8Array(new SharedArrayBuffer(r.pixels.byteLength))
    }
    const result=await a.run()
    assert.equal(a.wire.at(-1).op,'frame',fault)
    assert.ok(a.trace.includes('end frame:3'),fault)
    assert.deepEqual([result.dispatched,result.receipts,result.verified],[0,0,0])
  }
})

test('overlap starts the fourth prime synchronously before pixel comparison and handles its late rejection',async t=>{
  const a=await overlapTrial(t)
  const late=Promise.withResolvers()
  let pixels
  a.intercept=async (key,r)=>{
    if (key==='frame:3') pixels=r.pixels
    if (key==='prime:4') {
      // Simulate a buffer mutation at entry to the probe. Matching must
      // still see the bad frame, without waiting for the probe to finish.
      change(pixels,44,88)
      await late.promise
    }
  }
  let finished=false
  const run=a.run().finally(()=>{ finished=true })
  await nextTurn()
  const retired=finished
  late.reject(Error('late prime failure'))
  const result=await run
  await nextTurn()
  assert.ok(retired)
  assert.equal(a.wire.at(-1).op,'prime')
  assert.equal(a.trace.filter(k=>k==='start prime:4').length,1)
  assert.deepEqual(a.questions.map(q=>q.kind),['action'])
  assert.ok(!a.audit.some(e=>['released','dispatch','receipt','verified'].includes(e.phase)))
  assert.deepEqual([result.dispatched,posts(a),result.receipts,result.verified],[0,0,0,0])
})

test('overlap refuses a failed, expired or cancelled early prime before exposure',async t=>{
  for (const fault of ['throw','wrong-sequence','revoke','stop','cancel','expired']) {
    const a=await overlapTrial(t)
    a.intercept=(key,r)=>{
      if (key!=='prime:4') return
      if (fault==='throw') throw Error('no permission')
      if (fault==='wrong-sequence') r.seq--
      if (fault==='revoke') a.grant=false
      if (fault==='stop') a.kernel.stop()
      if (fault==='cancel') a.cancel.abort()
      if (fault==='expired') a.now+=121
    }
    const result=await a.run()
    assert.equal(a.wire.at(-1).op,'prime',fault)
    assert.equal(a.trace.filter(k=>k==='start prime:4').length,1)
    assert.deepEqual(a.questions.map(q=>q.kind),['action'])
    assert.deepEqual([result.dispatched,posts(a),result.receipts,result.verified],[0,0,0,0])
  }
})
