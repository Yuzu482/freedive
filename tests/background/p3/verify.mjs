// Real macOS AX. The test only authorizes its own background children.
import assert from 'node:assert/strict'
import {execFileSync,spawn} from 'node:child_process'
import {once} from 'node:events'
import {mkdirSync,mkdtempSync,readFileSync,realpathSync,rmSync,writeFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {createInterface} from 'node:readline'
import {journal} from '../../../packages/core/bin/audit.mjs'

if (process.platform !== 'darwin' || process.argv.length !== 3 || process.argv[2] !== '--isolated') {
  throw Error('Requires macOS and --isolated')
}

const {createDesktopHost,openDesktop} = await import('../../../packages/core/dist/desktop/index.js')
const here = import.meta.dirname
const dir = mkdtempSync(join(realpathSync(tmpdir()),'freedive-p3-'))
const executable = join(dir,'FreediveDriver')
function build(kind) {
  const id = kind==='menu' ? 'P3Menu' : 'P3Input'
  const bundle = join(dir,id+'.app','Contents')
  const fixture = join(bundle,'MacOS',id)
  mkdirSync(join(bundle,'MacOS'),{recursive:true})
  writeFileSync(join(bundle,'Info.plist'),`<?xml version="1.0" encoding="UTF-8"?>
<plist version="1.0"><dict>
<key>CFBundleName</key><string>${id}</string>
<key>CFBundleExecutable</key><string>${id}</string>
<key>CFBundleIdentifier</key><string>local.freedive.${id}</string>
<key>CFBundleVersion</key><string>1</string>
<key>CFBundlePackageType</key><string>APPL</string>
<key>LSBackgroundOnly</key><true/>
</dict></plist>`)
  execFileSync('/usr/bin/swiftc',['-swift-version','6','-j','1',join(here,kind,'main.swift'),
    join(here,'../resident/ChildGuard.swift'),'-o',fixture],{stdio:'inherit'})
  return fixture
}
class SessionBlocked extends Error {}
function checkSession() {
  const {state,trusted,displayAsleep} = JSON.parse(execFileSync(executable,['--check-session'],{timeout:5000}))
  if (state !== 'available' || trusted !== true || displayAsleep !== false) {
    throw new SessionBlocked('session='+state+' AX='+trusted+' displayAsleep='+displayAsleep)
  }
}

const now = process.hrtime.bigint
const ms = t => +(Number(t)/1e6).toFixed(2)
const cases = {
  menu:{complete:'done',denied:'denied',disabled:'blocked',duplicate:'blocked',replace:'stale',
    'no-effect':'unverified',satisfied:'done',bar:'blocked'},
  input:{complete:'done',denied:'denied','no-effect':'unverified'},
}

async function scenario(fixture,kind,name,status) {
  checkSession()
  const menu = kind==='menu'
  const label = menu ? (name==='bar' ? 'Menu bar' : 'Window menu')+' View > Guides > Grid' : 'Insert Filter Projects'
  const goal = menu ? label+' and verify Grid active is checked' : 'Insert "FD-QA-27" into Filter Projects and filter Projects'
  const suffix = menu ? ' → Grid active = true' : ' ← "FD-QA-27" → list "Projects" filtered by input'
  const writes = Number(name==='complete' || name==='no-effect')
  const verified = Number(name==='complete')
  const questions = [...(writes || status==='denied' || status==='stale' ? ['action'] : []),
    ...(status==='done' ? ['done'] : [])]
  const home = join(dir,kind+'-'+name)
  mkdirSync(home,{mode:0o700})
  const file = journal(join(home,'audit'))
  const child = spawn(fixture,[name],{timeout:18000,stdio:['pipe','pipe','inherit'],
    env:{FREEDIVE_OWN_TEST_CHILD:'background-only',HOME:home,CFFIXED_USER_HOME:home,TMPDIR:home,LANG:'en_US.UTF-8'}})
  const exited = once(child,'exit')
  const alive = () => child.exitCode === null && child.signalCode === null && !child.killed
  const input = createInterface({input:child.stdout})[Symbol.asyncIterator]()
  const changes = [], events = [], approvals = [], reports = [], issues = []
  let session, host, approvalError
  async function expect(kind,command) {
    if (command) child.stdin.write(command+'\n')
    for (;;) {
      const {done,value} = await input.next()
      assert.equal(done,false,'Unexpected exit before '+kind)
      const row = JSON.parse(value)
      assert.equal(row.safe,true,row.reason)
      assert.equal(row.pid,child.pid)
      if (row.kind === 'change') { changes.push(row); continue }
      assert.equal(row.kind,kind)
      assert.equal(row.actions,changes.length)
      return row
    }
  }
  try {
    const checkState = (row,after) => {
      assert.equal(row.actions,after ? writes : 0)
      if (menu) assert.equal(row.checked,name==='satisfied' || after && name==='complete')
      else {
        assert.equal(row.value,after && writes ? 'FD-QA-27' : '')
        assert.equal(row.events,after ? writes : 0)
        assert.deepEqual(row.rows,after && verified ? ['FD-QA-27'] : ['FD-QA-27','Other'])
      }
    }
    checkState(await expect('ready'),false)
    assert.ok(alive() && !changes.length)
    session = await openDesktop({pid:child.pid,executable})
    assert.equal(session.windows.length,1)
    const [{window,title}] = session.windows
    assert.equal(title,'Garden')
    const authorize = t => alive() && t.pid===child.pid && t.window===window && t.title===title
    const tree = await session.inspect(window,authorize)
    assert.equal(tree.panel,false)
    if (menu) assert.ok(tree.controls.some(c=>c.label==='Grid active' && c.role==='check'))
    else assert.ok(tree.controls.some(c=>c.label==='Filter Projects' && c.role==='text' && c.canInsert))
    const identity = 'PID '+child.pid+' · "Garden" ['+window+'] · '
    host = createDesktopHost({session,window,authorize,timeoutMs:9000,
      audit(event) { file.append(event); events.push(event) },
      onIssue:issue=>issues.push(issue),onEffect:report=>reports.push(report),
      async approve(q,signal) {
        try {
          assert.equal(q.goal,goal)
          assert.equal(q.step,approvals.length+1)
          assert.equal(q.kind,questions[approvals.length])
          assert.ok(!approvals.includes(q.id))
          if (q.kind==='action') {
            assert.equal(q.label,menu ? 'Menu item Grid' : label)
            assert.equal(q.detail,identity+label+suffix)
            if (name==='replace') checkState(await expect('invalidated','invalidate'),false)
          }
          assert.ok(!signal.aborted && alive())
          approvals.push(q.id)
          return {id:q.id,outcome:status==='denied' ? 'rejected' : 'allowed-once'}
        } catch (e) {
          approvalError = e
          return {id:q.id,outcome:'rejected'}
        }
      },
    })
    const probe = now()
    const at = BigInt((await expect('state','state')).uptime)
    assert.ok(at>=probe && at<=now())
    const start = now()
    const result = await host.submit(goal)
    const elapsed = now()-start
    if (approvalError) throw approvalError
    const row = await expect('state','state')
    const callback = changes.length ? BigInt(changes[0].uptime)-start : undefined
    console.log(JSON.stringify({kind,name,...result,runId:undefined,issues,actions:row.actions,
      phaseMs:events.map(e=>[e.phase,+e.elapsedMs.toFixed(2)]),
      appEvents:row.events,elapsedMs:ms(elapsed),callbackMs:callback===undefined ? null : ms(callback),
      verdicts:reports.map(r=>r.verdict),reads:reports.map(r=>r.reads),phases:events.map(e=>e.phase)}))
    assert.deepEqual([result.status,result.dispatched,result.receipts,result.verified],[status,writes,writes,verified])
    assert.equal(changes.length,writes)
    checkState(row,true)
    if (writes) {
      assert.ok(callback>0n && callback<=elapsed)
      checkState(changes[0],true)
      if (menu) assert.equal(changes[0].label,'Grid')
    }
    assert.equal(reports.length,writes)
    assert.equal(reports.filter(r=>r.verdict==='success').length,verified)
    assert.ok(reports.every(r=>r.reads>=2))
    assert.equal(approvals.length,questions.length)
    assert.deepEqual(events.filter(e=>e.phase==='asked').map(e=>e.id),approvals)
    for (const [i,id] of approvals.entries()) {
      const phases = ['asked',status==='denied' ? 'rejected' : 'allowed']
      if (i<writes) phases.push('released','dispatch','receipt')
      if (i<verified) phases.push('verified')
      assert.deepEqual(events.filter(e=>e.id===id).map(e=>e.phase),phases)
    }
    assert.equal(events.filter(e=>e.phase==='dispatch').length,writes)
    assert.equal(events.at(-1).status,status)
    const saved = readFileSync(file.path,'utf8')
    assert.doesNotMatch(saved,/Garden|Grid|Guides|View|Projects|FD-QA-27/)
    assert.deepEqual(saved.trim().split('\n').map(line=>JSON.parse(line).phase),events.map(e=>e.phase))
    await host.close()
    await session.close()
    checkState(await expect('closed','close'),true)
    assert.deepEqual(await exited,[0,null])
  } catch (e) {
    console.error('P3 failed',kind,name)
    throw e
  } finally {
    await host?.close()
    await session?.close()
    file.close()
    if (alive()) child.kill()
    await exited
  }
}

try {
  execFileSync(process.execPath,[join(here,'../../../packages/core/native/build.mjs'),dir],{stdio:'inherit'})
  checkSession()
  for (const [kind,tests] of Object.entries(cases)) {
    const fixture = build(kind)
    for (const [name,status] of Object.entries(tests)) await scenario(fixture,kind,name,status)
  }
  console.log('P3 isolated AX scenarios passed',Object.values(cases).reduce((n,c)=>n+Object.keys(c).length,0))
} catch (e) {
  if (!(e instanceof SessionBlocked)) throw e
  console.error(e.message)
  process.exitCode = 2
} finally {
  rmSync(dir,{recursive:true,force:true})
}
