// Opt-in, local-only macOS regression. The only possible target is the child
// built below. No model, external PID, keyboard, pointer, or menu expansion.
import assert from 'node:assert/strict'
import {execFileSync,spawn} from 'node:child_process'
import {setTimeout as wait} from 'node:timers/promises'
import {once} from 'node:events'
import {mkdirSync,mkdtempSync,readFileSync,realpathSync,rmSync,writeFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {createInterface} from 'node:readline'
import {journal} from '../../../../packages/core/bin/audit.mjs'

if (process.platform !== 'darwin' || process.argv.length !== 3 || process.argv[2] !== '--isolated') {
  throw Error('Requires macOS and --isolated')
}

const {createVisualKernel,openDesktop} = await import('../../../../packages/core/dist/desktop/index.js')
const here = import.meta.dirname
const dir = mkdtempSync(join(realpathSync(tmpdir()),'freedive-p3-visual-'))
const executable = join(dir,'FreediveDriver')
const bundle = join(dir,'P3Visual.app','Contents')
const fixture = join(bundle,'MacOS','P3Visual')
function build() {
  execFileSync(process.execPath,[join(here,'../../../../packages/core/native/build.mjs'),dir],{stdio:'inherit'})
  mkdirSync(join(bundle,'MacOS'),{recursive:true})
  writeFileSync(join(bundle,'Info.plist'),`<?xml version="1.0" encoding="UTF-8"?>
<plist version="1.0"><dict>
<key>CFBundleName</key><string>P3Visual</string>
<key>CFBundleExecutable</key><string>P3Visual</string>
<key>CFBundleIdentifier</key><string>local.freedive.P3Visual</string>
<key>CFBundleVersion</key><string>1</string>
<key>CFBundlePackageType</key><string>APPL</string>
<key>LSBackgroundOnly</key><true/>
</dict></plist>`)
  execFileSync('/usr/bin/swiftc',['-swift-version','6','-j','1',join(here,'main.swift'),
    join(here,'../../resident/ChildGuard.swift'),'-o',fixture],{stdio:'inherit'})
}
class SessionBlocked extends Error {}
function checkSession() {
  const {state,trusted,displayAsleep} = JSON.parse(execFileSync(executable,['--check-session'],{timeout:5000}))
  if (state !== 'available' || trusted !== true || displayAsleep !== false) {
    throw new SessionBlocked('session='+state+' AX='+trusted+' displayAsleep='+displayAsleep)
  }
}

const now = process.hrtime.bigint
const ms = ns => Number(ns)/1e6
const template = {width:16,height:12,pixels:Buffer.alloc(16*12*4)}
for (let i=0; i<16*12; i++) {
  const n = (i*79 + Math.floor(i/17)*31)%197
  template.pixels.set([n,230-n,160,255],i*4)
}
const cases = [
  ['positive','done',3,1,1],
  ['double','blocked',1,0,0],
  ['denied','denied',2,0,0],
  ['shift','stale',3,0,0],
  ['ineffective','unverified',3,1,0],
  // Delay the *new* sample. Pixels are fresh but the native projection expired.
  ['expired','unverified',3,0,0],
]

async function verify([name,status,samples,writes,verified]) {
  checkSession()
  const home = join(dir,name)
  mkdirSync(home,{mode:0o700})
  const file = journal(join(home,'audit'))
  const child = spawn(fixture,[name],{timeout:18000,stdio:['pipe','pipe','inherit'],
    env:{FREEDIVE_OWN_TEST_CHILD:'background-only',HOME:home,CFFIXED_USER_HOME:home,TMPDIR:home,LANG:'en_US.UTF-8'}})
  const exited = once(child,'exit')
  const alive = () => child.exitCode===null && child.signalCode===null && !child.killed
  const input = createInterface({input:child.stdout})[Symbol.asyncIterator]()
  const changes = [], events = [], approvals = [], reports = [], captured = []
  let session, kernel, failure, seq=0, height
  async function receive(kind) {
    if (kind!=='ready') child.stdin.write(kind+'\n')
    for (;;) {
      const {done,value} = await input.next()
      assert.equal(done,false,'Unexpected exit before '+kind)
      const row = JSON.parse(value)
      assert.equal(row.safe,true,row.reason)
      assert.equal(row.pid,child.pid)
      if (row.kind==='change') { changes.push(row); continue }
      assert.equal(row.kind,kind==='close' ? 'closed' : kind)
      assert.equal(row.actions,changes.length)
      return row
    }
  }
  try {
    const ready = await receive('ready')
    assert.ok(alive() && !ready.checked && !ready.actions)
    session = await openDesktop({pid:child.pid,executable})
    assert.equal(session.windows.length,1)
    const [{window,title}] = session.windows
    assert.equal(title,'Garden')
    const authorize = t => alive() && t.pid===child.pid && t.window===window && t.title===title
    const inspect = async checked => {
      const tree = await session.inspect(window,authorize)
      assert.equal(tree.panel,false)
      assert.deepEqual([...tree.controls].sort((a,b)=>a.label.localeCompare(b.label)),[
        {role:'button',label:'Inspector',enabled:true},{role:'check',label:'Preview',enabled:true,checked}])
    }
    await inspect(false)
    const goal = 'Press Inspector and verify Preview is checked'
    const epoch = crypto.randomUUID()
    const identity = 'PID '+child.pid+' · "Garden" ['+window+'] · Must Press Inspector → Preview = true'
    kernel = createVisualKernel({session,window,authorize,epoch,timeoutMs:10000,
      template,label:'Inspector',templateLabel:'Blue badge',expect:{label:'Preview',checked:true},
      clock:()=>ms(now()),
      async capture(t,signal) {
        try {
          assert.ok(authorize(t) && !signal.aborted)
          if (seq===2 && name==='expired') await wait(175)
          const start = now()
          const frame = await receive('frame')
          const at = BigInt(frame.uptime)
          captured.push(at)
          assert.ok(start<=at && at<=now())
          assert.equal(frame.seq,++seq)
          assert.equal(frame.width,240)
          assert.equal(frame.height,ready.height)
          height = frame.height
          return {width:240,height,seq,window,epoch,pid:child.pid,format:'bgra8',atMs:ms(at),
            pixels:Buffer.from(frame.pixels,'base64')}
        } catch (error) { failure = error; throw error }
      },
      audit(e) { file.append(e); events.push(e) },
      onEffect:e=>reports.push(e),
      async approve(q,signal) {
        try {
          assert.ok(!signal.aborted && alive())
          assert.equal(q.goal,goal)
          assert.ok(!approvals.includes(q.id))
          if (!approvals.length) {
            assert.ok(samples>=2 && seq===2 && !changes.length)
            assert.equal(q.kind,'action')
            assert.equal(q.label,'Press Inspector')
            assert.equal(q.detail,identity+'\nVisual match "Blue badge" (72, '+(height-94)+
              ') 16×12 / 240×'+height+' px. AXPress on the named button only.')
          } else {
            assert.ok(verified===1 && approvals.length===1 && seq===3)
            assert.equal(q.kind,'done')
          }
          approvals.push(q.id)
          return {id:q.id,outcome:name==='denied' ? 'rejected' : 'allowed-once'}
        } catch (error) { failure = error; return {id:q.id,outcome:'rejected'} }
      }})
    const start = now()
    const result = await kernel.submit(goal)
    const end = now()
    if (failure) throw failure
    const actual = await receive('state')
    const expired = name==='expired'
    const dispatched = expired ? 1 : writes
    console.log(JSON.stringify({name,status:result.status,samples:seq,callbacks:changes.length,
      dispatched:result.dispatched,receipts:result.receipts,failure:session.failure,
      phaseMs:events.map(e=>[e.phase,+e.elapsedMs.toFixed(2)]),
      framesMs:captured.map(t=>+ms(t-start).toFixed(2)),
      frameToCallbackMs:changes.length ? +ms(BigInt(changes[0].uptime)-captured.at(-1)).toFixed(2) : null,
      verified:result.verified,approvals:approvals.length,elapsedMs:+ms(end-start).toFixed(2),
      firstCallbackMs:changes.length ? +ms(BigInt(changes[0].uptime)-start).toFixed(2) : null,
      verdicts:reports.map(r=>r.verdict)}))
    assert.deepEqual([result.status,result.dispatched,result.receipts,result.verified],[status,dispatched,writes,verified])
    if (expired) assert.equal(session.failure,'stale')
    assert.equal(seq,samples)
    assert.equal(changes.length,writes)
    assert.ok(changes.every(c=>c.checked===!!verified && start<=BigInt(c.uptime) && BigInt(c.uptime)<=end))
    assert.equal(actual.checked,!!verified)
    assert.equal(approvals.length,Number(samples>=2)+verified)
    assert.equal(reports.length,dispatched)
    if (expired) assert.equal(reports[0].verdict,'unknown')
    assert.equal(reports.filter(r=>r.verdict==='success' && r.reads>=2).length,verified)
    assert.deepEqual(events.filter(e=>e.phase==='asked').map(e=>e.id),approvals)
    for (const [i,id] of approvals.entries()) {
      const phases = ['asked',status==='denied' ? 'rejected' : 'allowed']
      if (!i && dispatched) phases.push('released','dispatch')
      if (!i && writes) phases.push('receipt')
      if (!i && verified) phases.push('verified')
      assert.deepEqual(events.filter(e=>e.id===id).map(e=>e.phase),phases)
    }
    assert.equal(events.at(-1).status,status)
    const saved = readFileSync(file.path,'utf8')
    assert.doesNotMatch(saved,/Garden|Inspector|Preview|Blue|pixels|geometry|visualPress|epoch|AXPress/)
    assert.deepEqual(saved.trim().split('\n').map(line=>JSON.parse(line).phase),events.map(e=>e.phase))
    await kernel.close()
    if (status!=='unverified') await inspect(!!verified)
    await session.close()
    assert.equal((await receive('close')).checked,!!verified)
    assert.deepEqual(await exited,[0,null])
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
  for (const c of cases) await verify(c)
  console.log('P3 isolated visual AX scenarios passed:',cases.length)
} catch (e) {
  if (!(e instanceof SessionBlocked)) throw e
  console.error(e.message)
  process.exitCode = 2
} finally {
  rmSync(dir,{recursive:true,force:true})
}
