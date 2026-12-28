// Opt-in macOS regression. Its only target is a new transparent, non-key
// child. Separate the real pointer callbacks from all evidence used by the SDK.
import assert from 'node:assert/strict'
import {execFileSync,spawn} from 'node:child_process'
import {once} from 'node:events'
import {mkdirSync,mkdtempSync,readFileSync,realpathSync,rmSync,writeFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {createInterface} from 'node:readline'
import {setTimeout as wait} from 'node:timers/promises'
import {journal} from '../../../packages/core/bin/audit.mjs'

if (process.platform!=='darwin' || process.argv.length!==3 || process.argv[2]!=='--isolated')
  throw Error('Requires macOS and --isolated')

const {createCanvasKernel,openDesktop} = await import('../../../packages/core/dist/desktop/index.js')
const here = import.meta.dirname
const dir = mkdtempSync(join(realpathSync(tmpdir()),'freedive-p4-'))
const executable = join(dir,'FreediveDriver')
const bundle = join(dir,'P4Canvas.app','Contents')
const fixture = join(bundle,'MacOS','P4Canvas')

function build() {
  execFileSync(process.execPath,[join(here,'../../../packages/core/native/build.mjs'),dir],{stdio:'inherit'})
  mkdirSync(join(bundle,'MacOS'),{recursive:true})
  writeFileSync(join(bundle,'Info.plist'),`<?xml version="1.0" encoding="UTF-8"?>
<plist version="1.0"><dict>
<key>CFBundleName</key><string>P4Canvas</string>
<key>CFBundleExecutable</key><string>P4Canvas</string>
<key>CFBundleIdentifier</key><string>local.freedive.P4Canvas</string>
<key>CFBundleVersion</key><string>1</string>
<key>CFBundlePackageType</key><string>APPL</string>
<key>LSBackgroundOnly</key><true/>
</dict></plist>`)
  execFileSync('/usr/bin/swiftc',['-swift-version','6','-warnings-as-errors','-j','1',join(here,'main.swift'),
    join(here,'../resident/ChildGuard.swift'),join(here,'../../../packages/core/native/macos/CanvasSurface.swift'),
    '-o',fixture],{stdio:'inherit'})
}

class SessionBlocked extends Error {}
function preflight() {
  const {state,trusted,displayAsleep} = JSON.parse(execFileSync(executable,['--check-session'],{timeout:5000}))
  if (state!=='available' || trusted!==true || displayAsleep!==false)
    throw new SessionBlocked('session='+state+' AX='+trusted+' displayAsleep='+displayAsleep)
}

const now = process.hrtime.bigint
const ms = ns => Number(ns)/1e6
const fixed = ns => +ms(ns).toFixed(2)

function glyph(index) {
  const pixels = new Uint8Array(16*16*4)
  for (let i=0;i<256;i++) {
    const n = 20+(i*79+Math.floor(i/17)*31)%201
    pixels.set([[n,250-n,54,255],[200,n,245-n,255],[245-n,55,n,255]][index],4*i)
  }
  return {width:16,height:16,pixels}
}

const cases = [
  ['positive','done'],['delayed','done'],['double','blocked'],['satisfied','blocked'],
  ['ax-present','blocked'],['ax-added','stale'],
  ['denied','denied'],['shift','stale'],['ineffective','unverified'],['rollback','unverified'],
  ['expired','unverified'],['repaint','unverified'],['revoked','unverified'],['ax-readback','unverified'],
]

async function run([name,status]) {
  preflight()
  const home = join(dir,name)
  mkdirSync(home,{mode:0o700})
  const file = journal(join(home,'audit'))
  const child = spawn(fixture,[name],{timeout:20000,stdio:['pipe','pipe','inherit'],
    env:{FREEDIVE_OWN_TEST_CHILD:'background-only',HOME:home,CFFIXED_USER_HOME:home,TMPDIR:home,LANG:'en_US.UTF-8'}})
  const exited = once(child,'exit')
  const alive = ()=>child.pid>1 && child.exitCode===null && child.signalCode===null && !child.killed
  const input = createInterface({input:child.stdout})[Symbol.asyncIterator]()
  const events=[],approvals=[],requested=[],captured=[],callbacks=[],reports=[]
  const dispatched=Number(status==='done' || status==='unverified')
  const noDelivery=['expired','repaint','revoked'].includes(name)
  const clicks=dispatched-Number(noDelivery)
  const verified=Number(status==='done')
  const withControl=name==='ax-present' || name==='ax-added'
  const details=[{role:'button',label:'Details',enabled:true}]
  let anchor,session,kernel,failure,point,attempts=0

  async function receive(kind,command) {
    if (command) child.stdin.write((typeof command==='string' ? command : JSON.stringify(command))+'\n')
    const {done,value}=await input.next()
    assert.equal(done,false,'Unexpected exit before '+kind)
    const row=JSON.parse(value)
    assert.equal(row.safe,true,row.reason)
    assert.equal(row.pid,child.pid)
    assert.equal(row.kind,kind)
    if (anchor) {
      assert.equal(row.epoch,anchor.epoch)
      assert.equal(row.number,anchor.number)
      assert.equal(row.width,anchor.width)
      assert.equal(row.height,anchor.height)
    }
    return row
  }

  try {
    anchor=await receive('ready')
    const {pid,epoch,number,width,height}=anchor
    assert.ok(alive() && number>0 && width===280 && height>=168)
    assert.deepEqual([anchor.downs,anchor.ups,anchor.active],[0,0,name==='satisfied'])
    // A newly launched application's AX endpoint can be temporarily
    // unavailable. Only the unbound fixture setup may open one fresh pipe.
    // No capture, grant, timing or action is ever repeated.
    let window,title,view,setupRetries=0
    const authorize=t=>alive() && t.pid===pid && t.window===window && t.title===title
    for (;;) {
      try {
        session=await openDesktop({pid,executable})
        assert.equal(session.windows.length,1)
        ;({window,title}=session.windows[0])
        assert.equal(title,'Garden')
        view=await session.inspect(window,authorize)
        break
      } catch (error) {
        if (error.code!=='unavailable' || setupRetries || !alive()) throw error
        setupRetries++
        await session?.close()
        await wait(250)
        preflight()
        assert.ok(alive())
      }
    }
    assert.equal(view.panel,false)
    assert.deepEqual(view.controls,name==='ax-present' ? details : [])
    const binding={pid,window,number,epoch}
    await receive('bound',{...binding,command:'bind'})
    const goal='Open the canvas inspector and confirm the preview'
    const area={x:44,y:height-130,width:64,height:48}
    const resultArea={x:188,y:height-68,width:32,height:32}

    kernel=createCanvasKernel({
      session,window,authorize,epoch,goal,clock:()=>ms(now()),mode:'host',scales:[1],timeoutMs:9000,
      button:{label:'Inspector',template:glyph(0),area},
      before:{label:'Idle',template:glyph(1),area:resultArea},
      after:{label:'Preview',template:glyph(2),area:resultArea},
      onEffect:e=>reports.push(e),
      audit(e) { file.append(e); events.push(e) },
      async capture(target,signal) {
        try {
          assert.ok(authorize(target) && !signal.aborted)
          assert.ok(!withControl || name==='ax-added' && captured.length<2,
            'A native control must prevent entry to the frame provider')
          const start=now()
          requested.push(start)
          const frame=await receive('frame','frame')
          const at=BigInt(frame.at)
          assert.ok(start<=at && at<=now())
          assert.equal(frame.seq,captured.length+1)
          assert.ok(!('active' in frame || 'x' in frame || 'downs' in frame))
          captured.push(at)
          return {pid,window,epoch,width,height,format:'bgra8',seq:frame.seq,atMs:ms(at),
            pixels:Buffer.from(frame.pixels,'base64')}
        } catch (error) { failure=error; throw error }
      },
      async approve(q,signal) {
        try {
          assert.ok(!signal.aborted && alive())
          assert.equal(q.goal,goal)
          assert.ok(!approvals.includes(q.id))
          if (!approvals.length) {
            assert.notEqual(status,'blocked')
            assert.equal(captured.length,2)
            assert.equal(q.kind,'action')
            assert.equal(q.label,'Canvas Inspector')
            // Validate the proposed action but never supply an answer location.
            const match=/\((\d+), (\d+)\)/u.exec(q.detail)
            assert.ok(match)
            const x=Number(match[1]),y=Number(match[2])
            assert.ok(x>=area.x+8 && x<=area.x+area.width-8 && y>=area.y+8 && y<=area.y+area.height-8)
            assert.equal(q.detail,'PID '+pid+' · "Garden" ['+window+'] · Canvas "Inspector" ('+x+', '+y+') / '+
              width+'×'+height+' px → "Idle" → "Preview" · one local click')
            point={x,y}
            if (dispatched) await receive('granted',{...binding,command:'grant',id:q.id,x,y})
            if (name==='shift') await receive('moved','move')
            if (name==='ax-added') {
              const added=await receive('added','add-control')
              assert.deepEqual([added.seq,added.downs,added.ups],[2,0,0])
            }
          } else {
            assert.equal(verified,1)
            assert.equal(q.kind,'done')
            assert.equal(approvals.length,1)
            assert.equal(callbacks.length,2)
            assert.ok(captured.length>=6)
          }
          approvals.push(q.id)
          return {id:q.id,outcome:name==='denied' ? 'rejected' : 'allowed-once'}
        } catch (error) { failure=error; return {id:q.id,outcome:'rejected'} }
      },
      async press(request,signal) {
        try {
          assert.ok(!signal.aborted && alive() && dispatched===1)
          assert.equal(++attempts,1)
          assert.equal(approvals.length,1)
          assert.equal(captured.length,3)
          const at=captured.at(-1)
          const {id,seq,x,y}=request
          assert.deepEqual([request.pid,request.window,request.epoch,request.width,request.height],
            [pid,window,epoch,width,height])
          assert.equal(id,approvals[0])
          assert.equal(seq,captured.length)
          assert.equal(request.atMs,ms(at))
          assert.deepEqual({x,y},point)
          // Delay inside the last-mile adapter only. The endpoint must recheck
          // freshness even if the SDK already approved the frame.
          if (name==='expired') await wait(175)
          assert.ok(!signal.aborted && alive())
          const command={...binding,command:'press',id,x,y,seq,at:String(at),width,height}
          if (noDelivery) {
            const refused=await receive(name==='expired' ? 'expired' : 'refused',command)
            assert.equal(refused.downs+refused.ups,0)
          } else {
            const down=await receive('down',command)
            const up=await receive('up')
            const receipt=await receive('receipt')
            assert.deepEqual([down.downs,down.ups,up.downs,up.ups,receipt.ups],[1,0,1,1,1])
            assert.equal(down.active,false)
            assert.equal(up.active,['positive','rollback','ax-readback'].includes(name))
            for (const event of [down,up]) {
              assert.deepEqual([event.x,event.y,event.seq],[x,y,seq])
              callbacks.push(BigInt(event.uptime))
            }
            return {id,seq,delivered:true}
          }
        } catch (error) { failure=error; throw error }
        throw Error('stale-canvas')
      },
    })

    const start=now()
    const result=await kernel.submit(goal)
    const end=now()
    if (failure) throw failure
    const state=await receive('state','state')
    let finalControls
    if (withControl) {
      // Prove the refusal didn't just come from losing the connection, and
      // that normal inspection sees the newly attached, usable AX control.
      await kernel.close()
      assert.equal(session.failure,undefined)
      const final=await session.inspect(window,authorize)
      assert.equal(final.panel,false)
      assert.deepEqual(final.controls,details)
      finalControls=final.controls.length
      assert.equal(captured.length,name==='ax-present' ? 0 : 2)
      assert.equal(state.seq,captured.length)
    }
    console.log(JSON.stringify({name,status:result.status,setupRetries,controls:view.controls.length,finalControls,samples:captured.length,
      dispatched:result.dispatched,receipts:result.receipts,verified:result.verified,attempts,
      downs:state.downs,ups:state.ups,initial:anchor.active,final:state.active,approvals:approvals.length,
      reports,elapsedMs:fixed(end-start),framesMs:captured.map(t=>fixed(t-start)),
      requestMs:requested.map(t=>fixed(t-start)),
      firstDownMs:callbacks.length ? fixed(callbacks[0]-start) : null,
      frameToDownMs:callbacks.length ? fixed(callbacks[0]-captured[2]) : null,
      phaseMs:events.map(e=>[e.phase,+e.elapsedMs.toFixed(2)])}))
    assert.deepEqual([result.status,result.dispatched,result.receipts,result.verified],[status,dispatched,clicks,verified])
    assert.deepEqual([attempts,state.downs,state.ups,callbacks.length],[dispatched,clicks,clicks,2*clicks])
    const reads = ({positive:2,delayed:3,ineffective:5,rollback:2,'ax-readback':2})[name] ?? 0
    const verdict = verified ? 'success' : name==='ineffective' ? 'ineffective' : 'unknown'
    assert.deepEqual(reports,dispatched ? [{action:'canvasPress',verdict,reads}] : [])
    assert.equal(state.active,!!verified || name==='satisfied' || name==='ax-readback')
    if (name==='ax-readback') assert.equal(captured.length,5)
    if (clicks) assert.ok(captured[2]<=callbacks[0] && callbacks[0]<=callbacks[1] && callbacks[1]<=end)
    if (verified) assert.ok(captured.length>=(name==='delayed'?8:7))
    if (name==='rollback') assert.ok(captured.length>=5)
    if (name==='shift') assert.equal(captured.length,3)
    assert.equal(approvals.length,Number(status!=='blocked')+verified)
    assert.deepEqual(events.filter(e=>e.phase==='asked').map(e=>e.id),approvals)
    for (const [i,id] of approvals.entries()) {
      const phases=['asked',status==='denied'?'rejected':'allowed']
      if (!i && dispatched) phases.push('released','dispatch')
      if (!i && clicks) phases.push('receipt')
      if (!i && verified) phases.push('verified')
      assert.deepEqual(events.filter(e=>e.id===id).map(e=>e.phase),phases)
    }
    assert.equal(events.at(-1).status,status)
    if (dispatched) assert.equal(events.at(-1).verdict,verdict)
    const saved=readFileSync(file.path,'utf8')
    assert.doesNotMatch(saved,/Garden|Canvas|Inspector|Idle|Preview|Details|pixels|epoch|"x"|"y"|"window"/)
    assert.ok(!saved.includes(epoch))
    assert.deepEqual(saved.trim().split('\n').map(line=>JSON.parse(line).phase),events.map(e=>e.phase))
    await kernel.close()
    await session.close()
    const closed=await receive('closed','close')
    assert.deepEqual([closed.downs,closed.ups,closed.active],[clicks,clicks,state.active])
    assert.deepEqual(await exited,[0,null])
  } catch (error) {
    console.error('P4 canvas case failed',name)
    throw error
  } finally {
    await kernel?.close()
    await session?.close()
    file.close()
    if (alive()) child.kill()
    await exited
  }
}

try {
  build()
  for (const row of cases) await run(row)
  console.log('P4 isolated window canvas scenarios passed',cases.length)
} catch (error) {
  if (!(error instanceof SessionBlocked)) throw error
  console.error(error.message)
  process.exitCode=2
} finally {
  rmSync(dir,{recursive:true,force:true})
}
