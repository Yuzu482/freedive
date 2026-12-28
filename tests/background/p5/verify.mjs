// ScreenCaptureKit and PID-directed delivery, with a separate AppKit process.
// Only a new non-activating, background-only window outside all displays may
// be touched. The observation pipe is used for test scoring only.
import assert from 'node:assert/strict'
import {execFileSync,spawn} from 'node:child_process'
import {once} from 'node:events'
import {mkdirSync,mkdtempSync,readFileSync,realpathSync,rmSync,writeFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {createInterface} from 'node:readline'
import {setTimeout as wait} from 'node:timers/promises'
import {journal} from '../../../packages/core/bin/audit.mjs'
import {windowTransport} from '../../../packages/core/native/bridge.mjs'
import {instrument,scoreTiming} from './timing.mjs'

const [isolation,suite,option,...extra]=process.argv.slice(2)
const adaptive=suite==='--adaptive', motion=suite==='--motion' || adaptive
const strict=suite==='--motion' && option==='--strict', paced=adaptive && option==='--paced'
const balanced=adaptive && option==='--balanced'
const compare=adaptive && option==='--compare'
const schedule=adaptive && option==='--overlap' ? 'overlap' : adaptive && option==='--paired' ? 'paired' :
  balanced ? 'balanced' : paced ? 'paced' : adaptive && option==='--staged'
const timing=(compare || !!schedule) && extra[0]==='--timing'
if (timing) extra.shift()
const siblings=timing && schedule==='overlap' && extra[0]==='--siblings'
if (siblings) extra.shift()
if (process.platform!=='darwin' || isolation!=='--isolated' || extra.length ||
    suite!==undefined && !motion || option!==undefined && !strict && !compare && !schedule)
  throw Error('Requires macOS and --isolated [--motion [--strict] | --adaptive [--staged | --paced | --balanced | --paired | --overlap | --compare] [--timing [--siblings]]]')

const {createExternalCanvasKernel,openDesktop} = await import('../../../packages/core/dist/desktop/index.js')
const here = import.meta.dirname
const dir = mkdtempSync(join(realpathSync(tmpdir()),'freedive-p5-'))
const executable = join(dir,'FreediveDriver')
const peer = join(dir,'FreediveWindow')
const bundle = join(dir,'P5Surface.app','Contents')
const fixture = join(bundle,'MacOS','P5Surface')
let records

function build() {
  execFileSync(process.execPath,[join(here,'../../../packages/core/native/build.mjs'),'--external',dir,
    ...(timing ? ['--timing'] : [])],{stdio:'inherit'})
  if (timing) records=instrument(executable,peer)
  mkdirSync(join(bundle,'MacOS'),{recursive:true})
  writeFileSync(join(bundle,'Info.plist'),`<?xml version="1.0" encoding="UTF-8"?>
<plist version="1.0"><dict>
<key>CFBundleName</key><string>P5Surface</string>
<key>CFBundleExecutable</key><string>P5Surface</string>
<key>CFBundleIdentifier</key><string>local.freedive.P5Surface</string>
<key>CFBundleVersion</key><string>1</string>
<key>CFBundlePackageType</key><string>APPL</string>
<key>LSBackgroundOnly</key><true/>
</dict></plist>`)
  execFileSync('/usr/bin/swiftc',['-swift-version','6','-warnings-as-errors','-j','1',
    ...(siblings ? ['-D','FREEDIVE_TEST_PASSIVE_GROUP'] : []),join(here,'main.swift'),
    '-target',process.arch+'-apple-macosx14.0',
    '-o',fixture],{stdio:'inherit'})
}

class SessionBlocked extends Error {}
function preflight() {
  const access = JSON.parse(execFileSync(peer,['--check'],{timeout:5000}))
  if (![access.ok,access.ax,access.screen,access.post,access.session].every(v=>v===true))
    throw new SessionBlocked('Session or permission unavailable '+JSON.stringify(access))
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
    pixels.set([[n,250-n,54,255],[200,n,245-n,255],[245-n,55,n,255],[n,38,250-n,255],
      [Math.floor((245-n)/4)+60,74,Math.floor(n/4)+60,255]][index],4*i)
  }
  return {width:16,height:16,pixels}
}


// Independent, one-frame, read-only calibration. No arm or press on this
// pipe. Never infer a reference from the result of the action under test.
async function calibration({pid,number,width,height},window,title,session,authorize) {
  const scope='offscreen-child', bundle='local.freedive.P5Surface'
  const pipe=windowTransport(peer)
  const signal=AbortSignal.timeout(5000)
  let n=0
  async function read(body) {
    assert.ok(authorize({pid,window,title}))
    const r=await pipe.request({...body,n:++n},signal)
    assert.ok(r.ok===true && r.n===n && authorize({pid,window,title}))
    return r
  }
  try {
    const bound=await read({op:'bind',scope,pid,number,bundle,window,title,epoch:crypto.randomUUID(),
      disposable:true,dedicatedDesktop:false,motion:true,adaptive:true})
    assert.deepEqual([bound.number,bound.width,bound.height],[number,width,height])
    await read({op:'warm'})
    const {pixels,seq}=await read({op:'frame'})
    try {
      assert.ok(seq===1 && pixels.length===width*height*4)
      const check=await session.inspect(window,authorize)
      assert.equal(check.panel,false)
      assert.deepEqual(check.controls,[])
      return {width,height,pixels:new Uint8Array(pixels)}
    } finally { pixels.fill(0) }
  } finally { await pipe.close() }
}

const cases = [
  ['positive','done'],['denied','denied'],['shift','stale'],['overlay','stale'],
  ['double','blocked'],['wrong-window','blocked'],['toggle','done'],['dim','done'],['ineffective','unverified'],['rollback','unverified'],
]
const moving = new Map([
  ['animation',[0]],['caret',[1]],['repaint',[2]],['mixed',[0,1,2]],
])
const beforePress = adaptive ? ['adaptive-near','adaptive-structure'] :
  ['near-button','near-result','late-copy','wide-redraw','scattered']
const paired=[['adaptive','done'],['adaptive-denied','denied'],...beforePress.map(name=>[name,'stale']),
  ['adaptive-partial','unverified']]
const stress = [...moving.keys()].map(name=>[name,'done'])
// Strict runs only the same four harmless, reversible tasks. A control
// run must never aim an older, less restrictive guard at an unsafe case.
if (!strict) stress.push(['moving-denied','denied'],...beforePress.map(name=>[name,'stale']),['post-near','unverified'])

// Use the SDK's test seam to change the real, offscreen AX tree after
// pixel review but before forwarding the one and only press request.
// The permission, frame clocks, replies and native driver stay unchanged.
async function changeRole(options,receive) {
  const {externalBinding}=await import('../../../packages/core/dist/desktop/external.js')
  let changed=false
  return externalBinding(options,{
    clock:()=>Number(now())/1e6,
    open() {
      const pipe=windowTransport(peer)
      return {
        close:()=>pipe.close(),
        async request(q,signal) {
          if (q.op==='press') {
            assert.equal(changed,false)
            changed=true
            await receive('role-changed','change-role')
            signal.throwIfAborted()
          }
          return pipe.request(q,signal)
        },
      }
    },
  })
}

function assertRoleStop(d) {
  assert.equal(d.confirmed,false)
  assert.equal(d.window.length,13)
  assert.equal(d.ax.length,7)
  assert.ok(d.ax.every(x=>x.ok && x.phase==='complete'))
  const [review,press]=d.window.slice(-2)
  assert.ok(d.window.slice(0,-1).every(x=>x.result==='ok'))
  assert.deepEqual([review.op,review.seq,review.rootChildren,review.rootActionReads,review.rootLanes],
    ['review',4,5,1,2])
  assert.deepEqual([press.op,press.seq,press.result],['press',4,'stale'])
  for (const row of [d.window[8],review]) {
    assert.ok(row.beginUs<=row.compareStartUs && row.compareStartUs<=row.compareEndUs &&
      Math.max(row.compareEndUs,row.checkedUs)<=row.compareJoinUs &&
      row.compareJoinUs<=(row.reviewCheckedUs??row.endUs))
  }
  assert.equal(press.thirdUs,review.thirdUs)
  assert.equal(press.reviewUs,review.ptsUs)
  assert.ok(review.reviewCheckedUs<=review.endUs && review.endUs<=press.beginUs &&
    press.beginUs<=press.identityStartUs && press.identityStartUs<=press.axBeginUs &&
    press.axBeginUs<=Math.min(press.appReadEndUs,press.displayEndUs) &&
    Math.max(press.appReadEndUs,press.displayEndUs)<=press.windowReadEndUs &&
    press.windowReadEndUs<=press.rootCheckedUs && press.rootCheckedUs<=press.rootBatchStartUs &&
    press.rootBatchStartUs<=press.endUs)
  assert.ok(press.endUs-press.thirdUs<120000 && press.endUs-press.reviewUs<60000)
  for (const key of ['axStopUs','rootBatchEndUs','axEndUs','checkedUs','postGateUs','postUs']) {
    assert.equal(press[key],undefined,key)
  }
}

async function run([name,status],staged) {
  const roleChange=siblings && name==='adaptive-ax-change'
  const pairChecks=staged==='paired' || staged==='overlap'
  preflight()
  const home = mkdtempSync(join(dir,name+'-'))
  const file = journal(join(home,'audit'))
  const child = spawn(fixture,[name],{timeout:20000,stdio:['pipe','pipe','inherit'],
    env:{FREEDIVE_OWN_TEST_CHILD:'background-only',HOME:home,CFFIXED_USER_HOME:home,TMPDIR:home,LANG:'en_US.UTF-8'}})
  const exited = once(child,'exit')
  const alive = ()=>child.pid>1 && child.exitCode===null && child.signalCode===null && !child.killed
  const input = createInterface({input:child.stdout})[Symbol.asyncIterator]()
  const callbacks=[],approvals=[],events=[],reports=[]
  let session,anchor,kernel,failure
  async function receive(kind,command) {
    if (command) child.stdin.write(command+'\n')
    for (;;) {
      const {done,value}=await input.next()
      if (done) throw Error('Unexpected exit before '+kind+' '+JSON.stringify(await exited))
      const row=JSON.parse(value)
      assert.equal(row.safe,true,row.reason)
      assert.equal(row.pid,child.pid)
      if (anchor) for (const k of ['number','width','height']) assert.equal(row[k],anchor[k])
      if (row.kind==='down' || row.kind==='up') callbacks.push(row)
      else {
        assert.equal(row.kind,kind)
        return row
      }
    }
  }
  try {
    anchor=await receive('ready')
    const {pid,number,width,height}=anchor
    assert.ok(alive() && number>0 && width===(name==='toggle' ? 800 : 280) && height>=168)
    assert.deepEqual([anchor.downs,anchor.ups,anchor.active],[0,0,false])
    if (adaptive) assert.equal(anchor.indicator,false)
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
    assert.deepEqual(view.controls,[])
    const goal='Open the canvas inspector and confirm the preview'
    const area={x:44,y:height-130,width:64,height:48}
    const resultArea={x:188,y:height-68,width:32,height:32}
    const channels=name==='adaptive' ? [0,1,2] : moving.get(name) ??
      (['moving-denied','adaptive-denied'].includes(name) ? [0] : undefined)
    const profile=adaptive ? (await import('./paired.mjs')).pairedProfile(
      await calibration(anchor,window,title,session,authorize),area,resultArea,glyph) : undefined
    records?.reset()

    const options={
      session,window,authorize,goal,executable:peer,scope:'offscreen-child',
      ...(motion && !strict ? {motion:true} : {}),
      number:name==='wrong-window' ? number+1 : name==='toggle' ? undefined : number,
      buttonAfter:['toggle','dim'].includes(name) ? glyph(3) : undefined,
      bundle:'local.freedive.P5Surface',disposable:true,scales:[1],timeoutMs:9000,
      button:{label:'Inspector',template:glyph(0),area},
      before:{label:'Idle',template:glyph(1),area:resultArea},
      after:{label:'Preview',template:glyph(name==='dim'?4:2),area:resultArea},
      ...profile?.options,
      ...(staged ? {staged} : {}),
      onEffect:e=>reports.push(e),
      audit(e) { file.append(e); events.push(e) },
      async approve(q,signal) {
        try {
          assert.ok(!signal.aborted && alive())
          assert.equal(events.at(-1).phase,'asked')
          assert.equal(events.at(-1).id,q.id)
          if (q.kind==='action') {
            assert.notEqual(status,'blocked')
            assert.equal(approvals.length,0)
            assert.equal(q.label,'Canvas Inspector')
            // Validate the proposed action but never supply an answer location.
            const match=/\((\d+), (\d+)\)/u.exec(q.detail)
            assert.ok(match)
            const x=Number(match[1]),y=Number(match[2])
            assert.ok(x>=area.x+8 && x<=area.x+area.width-8 && y>=area.y+8 && y<=area.y+area.height-8)
            assert.equal(q.detail,'PID '+pid+' · "Garden" ['+window+'] · Offscreen disposable child '+
              'local.freedive.P5Surface · window #'+number+' · process post, visual confirmation required · Canvas "Inspector" ('+x+', '+y+') / '+
              width+'×'+height+' px → "Idle" → "Preview" · one local click'+
              (adaptive ? ' · paired references, adaptive background checks' :
                motion && !strict ? ' · bounded background changes' : ''))
            if (profile) assert.deepEqual([x,y],profile.center)
            if (name==='shift') await receive('moved','move')
            if (name==='overlay') await receive('covered','cover')
            if (beforePress.includes(name)) {
              const changed=await receive('changed','interfere')
              assert.ok(changed.interference && !changed.downs && !changed.ups)
            }
          } else {
            assert.equal(q.kind,'done')
            assert.equal(status,'done')
            assert.equal(approvals.length,1)
          }
          approvals.push(q.id)
          return {id:q.id,outcome:status==='denied' ? 'rejected' : 'allowed-once'}
        } catch (error) { failure=error; return {id:q.id,outcome:'rejected'} }
      },
    }
    kernel=roleChange ? await changeRole(options,receive) : createExternalCanvasKernel(options)
    profile?.clear()
    const initialPaints=channels && (await receive('state','state')).paints
    const start=now()
    const result=await kernel.submit(goal)
    const end=now()
    const finalPaints=channels && (await receive('state','state')).paints
    await wait(130)
    const state=await receive('state','state')
    const {receipts}=result
    // A strict comparison may or may not catch a changing pixel between
    // its last two actual captures. Report both outcomes; never infer input
    // from a dispatch attempt or attribute an early stop to the animation.
    const strictMiss=strict && result.status==='unverified' && result.dispatched===1 &&
      !state.downs && !state.ups && reports[0]?.reads===0
    const expected=strictMiss ? 'unverified' : status
    const verified=Number(expected==='done')
    const dispatched=Number(verified || expected==='unverified')
    const clicks=dispatched-Number(strictMiss || roleChange)
    const paints=channels && finalPaints.map((n,i)=>n-initialPaints[i])
    const firstDownMs=callbacks.length ? fixed(BigInt(callbacks[0].uptime)-start) : null
    // Both pipes are finished by this point. The external kernel is single-use.
    // Join the driver so the last timing record is visible before scoring.
    if (records) {
      await kernel.close()
      await session.close()
    }
    const diagnosis=records && scoreTiming(name,records.read(),pairChecks,staged==='overlap',staged==='overlap')
    if (roleChange) assertRoleStop(diagnosis)
    else if (diagnosis && !diagnosis.confirmed) {
      process.exitCode=1
      console.error('Missing native evidence:',name)
    }
    console.log(JSON.stringify({name,status:result.status,controls:view.controls.length,setupRetries,
      ...(diagnosis ? {diagnosis} : {}),...(siblings ? {siblings:true} : {}),...(roleChange ? {roleStop:true} : {}),
      dispatched:result.dispatched,receipts,verified:result.verified,downs:state.downs,ups:state.ups,
      initial:anchor.active,final:state.active,approvals:approvals.length,reports,elapsedMs:fixed(end-start),
      ...(motion ? {policy:staged===true?'staged':staged|| (adaptive?'adaptive':strict?'strict':'bounded'),paints,interference:state.interference} : {}),
      ...(adaptive ? {indicator:state.indicator} : {}),
      firstDownMs,phaseMs:events.map(e=>[e.phase,+e.elapsedMs.toFixed(2)])}))
    if (failure) throw failure
    if (siblings && result.dispatched) {
      const row=diagnosis.window[8]
      assert.deepEqual([row.op,row.seq,row.rootChildren,row.rootActionReads,row.rootLanes],['frame',3,5,1,5])
    }
    if (siblings && result.dispatched && !roleChange) {
      const checks=diagnosis.window.filter(r=>r.op==='review' || r.op==='press')
      assert.deepEqual(checks.map(r=>r.op),['review','press'])
      for (const row of checks) {
        assert.deepEqual([row.rootChildren,row.rootActionReads,row.rootLanes],[5,1,2])
        assert.ok(row.rootCheckedUs<=row.rootBatchStartUs && row.rootBatchStartUs<=row.rootBatchEndUs &&
          row.rootBatchEndUs<=row.axEndUs && row.axEndUs<=row.checkedUs)
      }
      assert.equal(checks[1].postGateUs,checks[1].postUs)
    }
    if (beforePress.includes(name) && approvals.length) assert.equal(state.interference,true)
    if (channels) {
      assert.equal(paints.length,3)
      for (let i=0;i<3;i++) {
        if (!channels.includes(i)) { assert.equal(paints[i],0); continue }
        assert.ok(paints[i]>=2,'Missing sustained draws during task')
        if (state.downs) assert.ok(callbacks[0].paints[i]>initialPaints[i],'Missing motion before click')
        if (result.status==='done') assert.ok(finalPaints[i]>callbacks[1].paints[i],'Missing motion during result checks')
      }
    }
    // A conservative stop under load still fails acceptance. Preserve it,
    // without retrying, and let independent cases in new processes run.
    // Unexpected input, broken audit and incorrect successes remain fatal.
    const stopped=['stale','blocked','unverified'].includes(result.status)
    const noInput=!state.downs && !state.ups && !callbacks.length && !state.active &&
      !result.verified && !receipts
    const stoppedAfterClick=verified && state.downs===1 && state.ups===1 && state.active &&
      callbacks.map(e=>e.kind).join(',')==='down,up' && result.dispatched===1
    if (!roleChange && !strictMiss && stopped && (noInput && (result.status!==status || dispatched ||
        status==='stale' && !approvals.length) || stoppedAfterClick)) {
      assert.equal(events.at(-1).status,result.status)
      assert.deepEqual(events.filter(e=>e.phase==='asked').map(e=>e.id),approvals)
      console.error('Early stop, acceptance failed:',name)
      process.exitCode=1
      await kernel.close()
      await session.close()
      const final=await receive('closed','close')
      assert.deepEqual([final.downs,final.ups,final.active],[state.downs,state.ups,state.active])
      assert.deepEqual(await exited,[0,null])
      return
    }
    const postGuard=name==='post-near' || name==='adaptive-partial'
    assert.deepEqual([result.status,result.dispatched,result.verified],[expected,dispatched,verified])
    assert.deepEqual([state.downs,state.ups,state.active],[clicks,clicks,!!verified || postGuard])
    if (adaptive) assert.equal(state.indicator,!!verified)
    assert.deepEqual(callbacks.map(e=>e.kind),clicks ? ['down','up'] : [])
    if (name==='post-near') assert.equal(state.interference,true)
    if (clicks) {
      assert.equal(callbacks[0].active,false)
      assert.equal(callbacks[1].active,name!=='ineffective')
      assert.ok(BigInt(callbacks[0].uptime)>=start && BigInt(callbacks[1].uptime)<=end)
    }
    // A short rollback may vanish before the first sample, or after the
    // first visual receipt. Neither path can complete.
    if (name!=='rollback') assert.equal(receipts,verified)
    // Five requested reads do not imply five usable frames. If one was
    // lost, retain the failed test without misreporting a proven no-op.
    const lost=!verified && dispatched && !receipts && !strictMiss && !roleChange && !postGuard && reports[0]?.verdict==='unknown'
    if (lost) {
      console.error('Early stop, acceptance failed:',name)
      process.exitCode=1
      assert.ok(reports[0].reads>=1 && reports[0].reads<=5)
    }
    const verdict=verified ? 'success' : receipts || lost || strictMiss || postGuard || roleChange ? 'unknown' : 'ineffective'
    const reads=strictMiss || roleChange ? 0 : name==='post-near' ? 1 :
      verified || receipts || lost || name==='adaptive-partial' ? reports[0]?.reads : 5
    if (name==='adaptive-partial') assert.ok(reads>=1 && reads<=5)
    if (verified) assert.ok(reads>=3 && reads<=7)
    if (name==='rollback' && receipts) assert.ok(reads===2 || reads===3)
    const failureInfo=pairChecks && (postGuard || roleChange) && reports[0]?.failure
    if (roleChange) assert.deepEqual(failureInfo,{at:'dispatch',stage:'press'})
    if (pairChecks && postGuard) assert.deepEqual(failureInfo,{at:'receipt',stage:'pixels'})
    assert.deepEqual(reports,dispatched ? [{action:'canvasPress',verdict,reads,
      ...(failureInfo ? {failure:failureInfo} : {})}] : [])
    assert.equal(approvals.length,Number(status!=='blocked')+verified)
    assert.deepEqual(events.filter(e=>e.phase==='asked').map(e=>e.id),approvals)
    for (const [i,id] of approvals.entries()) {
      const phases=['asked',status==='denied'?'rejected':'allowed']
      if (!i && dispatched) phases.push('released','dispatch')
      if (!i && receipts) phases.push('receipt')
      if (!i && verified) phases.push('verified')
      assert.deepEqual(events.filter(e=>e.id===id).map(e=>e.phase),phases)
    }
    assert.equal(events.at(-1).status,expected)
    if (dispatched) assert.equal(events.at(-1).verdict,verdict)
    const saved=readFileSync(file.path,'utf8')
    assert.doesNotMatch(saved,/Garden|P5Surface|Canvas|Inspector|Idle|Preview|Details|pixels|epoch|"x"|"y"|"window"/)
    assert.deepEqual(saved.trim().split('\n').map(line=>JSON.parse(line).phase),events.map(e=>e.phase))
    await kernel.close()
    await session.close()
    const closed=await receive('closed','close')
    assert.deepEqual([closed.downs,closed.ups,closed.active],[clicks,clicks,state.active])
    if (adaptive) assert.equal(closed.indicator,state.indicator)
    assert.deepEqual(await exited,[0,null])
  } catch (error) {
    console.error('P5 external case failed',name)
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
  // Only repeat the positive control in comparison mode. Each task owns a
  // new fixture, approval journal and session, even after a stopped trial.
  const order=timing ? 'ABBABAABABBA' : 'BAABABBABAAB'
  const selected=compare ? Array.from(order,c=>[paired[0],c==='A'?'balanced':'paired']) :
    (adaptive ? paired : motion ? stress : cases).map(row=>[row,schedule])
  if (siblings) selected.push([['adaptive-ax-change','unverified'],schedule])
  for (const [row,policy] of selected) {
    await wait(800)
    await run(row,policy)
  }
  const title=siblings ? 'P5.12 siblings' : schedule==='overlap' ? 'P5.11 overlap' : compare ? 'P5.6 comparison' : schedule==='paired' ? 'P5.6 paired' : balanced ? 'P5.5 balanced' : paced ? 'P5.4 paced' : schedule ? 'P5.3 staged' : adaptive ? 'P5.2 adaptive scenarios' :
    motion ? strict ? 'P5.1 strict baseline' : 'P5.1 motion scenarios' : 'P5 external window scenarios'
  console.log(title,process.exitCode ? 'failed' : 'passed',selected.length)
} catch (error) {
  if (!(error instanceof SessionBlocked)) throw error
  console.error(error.message)
  process.exitCode=2
} finally {
  rmSync(dir,{recursive:true,force:true})
}
