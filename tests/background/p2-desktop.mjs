// Opt-in, local-only macOS regression. The only possible target is the child
// built below. No model, external PID, keyboard, pointer, or menu expansion.
import assert from 'node:assert/strict'
import {execFileSync,spawn} from 'node:child_process'
import {once} from 'node:events'
import {mkdirSync,mkdtempSync,readFileSync,realpathSync,rmSync,writeFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {createInterface} from 'node:readline'
import {journal} from '../../packages/core/bin/audit.mjs'

if (process.platform !== 'darwin' || process.argv.length !== 3 || process.argv[2] !== '--isolated') {
  throw Error('Requires macOS and --isolated')
}

const {createDesktopHost,createVisualFallback,openDesktop} = await import('../../packages/core/dist/desktop/index.js')
const here = import.meta.dirname
const dir = mkdtempSync(join(realpathSync(tmpdir()),'freedive-p2-'))
const executable = join(dir,'FreediveDriver')
const bundle = join(dir,'P2Controls.app','Contents')
const fixture = join(bundle,'MacOS','P2Controls')
function build() {
  execFileSync(process.execPath,[join(here,'../../packages/core/native/build.mjs'),dir],{stdio:'inherit'})
  mkdirSync(join(bundle,'MacOS'),{recursive:true})
  writeFileSync(join(bundle,'Info.plist'),`<?xml version="1.0" encoding="UTF-8"?>
<plist version="1.0"><dict>
<key>CFBundleName</key><string>P2Controls</string>
<key>CFBundleExecutable</key><string>P2Controls</string>
<key>CFBundleIdentifier</key><string>local.freedive.P2Controls</string>
<key>CFBundleVersion</key><string>1</string>
<key>CFBundlePackageType</key><string>APPL</string>
<key>LSBackgroundOnly</key><true/>
</dict></plist>`)
  execFileSync('/usr/bin/swiftc',['-swift-version','6','-j','1',join(here,'p2/main.swift'),
    join(here,'resident/ChildGuard.swift'),'-o',fixture],{stdio:'inherit'})
}
class SessionBlocked extends Error {}
function checkSession() {
  const {state,trusted,displayAsleep} = JSON.parse(execFileSync(executable,['--check-session'],{timeout:5000}))
  if (state !== 'available' || trusted !== true || displayAsleep !== false) {
    throw new SessionBlocked('session='+state+' AX='+trusted+' displayAsleep='+displayAsleep)
  }
}

// Only the goal goes to the host. The allowlist and the independent expected
// widget state below cannot influence the host's matching or choice of action.
const text = 'Blue\nSea'
const fill = 'Type "Blue\\nSea" into Editor'
const radio = 'Select radio Red'
const tab = 'Select tab Details'
const size = 'Choose "150" from Size'
const button = 'Click Inspector and verify Sidebar appears'
const allowlist = {
  Editor:['Fill Editor',' ← '+JSON.stringify(text)],
  Red:['Select radio Red',''],
  Details:['Select tab Details',''],
  Size:['Select popup Size',' ← "150"'],
  Inspector:['Press Inspector',' → "Sidebar" appears'],
}
const initial = {text:'',red:false,details:false,size:100,sidebar:false}
const effect = {Editor:{text},Red:{red:true},Details:{details:true},Size:{size:150},Inspector:{sidebar:true}}
const scenarios = [
  {name:'probe'},
  {name:'canvas'},
  {name:'complete',goal:[fill,radio,tab,size,button].join(', then '),status:'done',
    writes:['Editor','Red','Details','Size','Inspector'],after:{text,red:true,details:true,size:150,sidebar:true}},
  {name:'late-editor',goal:button+', then '+fill,status:'done',writes:['Inspector','Editor'],after:{sidebar:true,text}},
  {name:'satisfied',goal:radio,status:'done',before:{red:true}},
  {name:'occupied',goal:fill,status:'blocked',before:{text:'Private draft'}},
  {name:'disabled-editor',goal:fill,status:'blocked'},
  {name:'duplicates',goal:size,status:'blocked'},
  {name:'no-options',goal:size,status:'blocked'},
  {name:'denied',goal:size,status:'denied',withheld:'Size'},
  {name:'wrong-text',goal:fill+', then '+radio,status:'unverified',writes:['Editor'],after:{text:text+'!'}},
  {name:'no-sidebar',goal:button+', then '+radio,status:'unverified',writes:['Inspector']},
  {name:'replace',goal:tab+', then '+radio,status:'stale',writes:['Details'],withheld:'Red',after:{details:true}},
  {name:'options-change',goal:size,status:'stale',withheld:'Size'},
  {name:'rollback',goal:button+', then '+radio,status:'stale',writes:['Inspector'],withheld:'Red'},
]
const ms = ns => +(Number(ns)/1e6).toFixed(2)
const now = process.hrtime.bigint

function checkTree(tree,name,state,after) {
  assert.equal(tree.panel,false)
  const find = label => tree.controls.find(c=>c.label===label)
  assert.doesNotMatch(JSON.stringify(tree),/Blue|Sea|Private draft|"ref"|Expanded/)
  const hidden = name==='late-editor' && !after
  if (hidden) assert.equal(find('Editor'),undefined)
  else assert.deepEqual(find('Editor'),{label:'Editor',role:'text',multiline:true,empty:!state.text,
    enabled:name!=='disabled-editor' && !state.text})
  assert.deepEqual(find('Red'),{label:'Red',role:'radio',selected:state.red,enabled:true})
  assert.deepEqual(find('Details'),{label:'Details',role:'tab',selected:state.details,enabled:true})
  assert.deepEqual(find('Inspector'),{label:'Inspector',role:'button',enabled:true})
  if (name === 'duplicates' || name === 'no-options') {
    assert.deepEqual(find('Size'),{label:'Size',role:'popup',value:'100',options:[],enabled:false})
  } else {
    const options = ['100','150',after && name === 'options-change' ? '250' : '200']
    assert.deepEqual(find('Size'),{label:'Size',role:'popup',value:String(state.size),options,enabled:true})
  }
  assert.ok(!find('Sidebar'))
  assert.equal(tree.controls.length,hidden ? 4 : 5)
}

// The real AX driver must see an empty tree on every eligible sample.
// The producer supplies only its own test image buffer.
async function canvasTest(session,window,authorize,pid,expect) {
  const pixels = new Uint8Array(16*12*4)
  for (let i=0;i<16*12;i++) {
    const n=(i*79+Math.floor(i/17)*31)%197
    pixels.set([n,230-n,160,255],i*4)
  }
  const epoch = 'canvas', template = {width:16,height:12,pixels}
  const watcher=createVisualFallback({session,window,authorize,epoch,template,clock:()=>Number(now())/1e6})
  let seq=0,revision=0
  const hints=[]
  try {
    for (const [command,kind] of [['mark','located'],['blank',undefined],['blank','changed']]) {
      if (seq===2) await new Promise(resolve=>setTimeout(resolve,20))
      const start=now()
      const row=await expect('frame',command)
      const at=BigInt(row.uptime)
      assert.ok(start<=at && at<=now())
      const hint=await watcher.observe({pid,window,epoch,seq:++seq,atMs:Number(at)/1e6,
        width:128,height:80,format:'bgra8',pixels:Buffer.from(row.label,'base64')})
      assert.equal(hint?.kind,kind)
      if (!hint) continue
      assert.ok(hint.revision>revision && !('ref' in hint) && !('verified' in hint))
      revision=hint.revision
      assert.deepEqual(hint.box,{x:18,y:15,width:16,height:12})
      hints.push({kind,seq,ageMs:ms(now()-at)})
    }
  } finally { watcher.close() }
  return hints
}

async function scenario({name,goal,status,writes=[],withheld,before={},after={}}) {
  checkSession()
  const home = join(dir,name)
  mkdirSync(home,{mode:0o700})
  const file = journal(join(home,'audit'))
  const child = spawn(fixture,[name],{timeout:18000,stdio:['pipe','pipe','inherit'],
    env:{FREEDIVE_OWN_TEST_CHILD:'background-only',HOME:home,CFFIXED_USER_HOME:home,TMPDIR:home,LANG:'en_US.UTF-8'}})
  const exited = once(child,'exit')
  const alive = () => child.exitCode === null && child.signalCode === null && !child.killed
  const input = createInterface({input:child.stdout})[Symbol.asyncIterator]()
  const changes = [], events = [], approvals = [], reports = [], issues = []
  const expected = withheld ? [...writes,withheld] : writes
  const questions = [...expected,...(status==='done' ? ['done'] : [])]
  const verified = writes.length - Number(status==='unverified')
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
    const startState = {...initial,...before}
    const endState = {...startState,...after}
    const ready = await expect('ready')
    assert.deepEqual(ready.state,startState)
    assert.ok(alive() && !changes.length)
    session = await openDesktop({pid:child.pid,executable})
    assert.equal(session.windows.length,1)
    const [{window,title}] = session.windows
    assert.equal(title,'Garden')
    const authorize = t => alive() && t.pid===child.pid && t.window===window && t.title===title
    const tree = await session.inspect(window,authorize)
    if (name!=='canvas') checkTree(tree,name,startState,false)
    if (name==='canvas') {
      assert.ok(!tree.panel && !tree.controls.length)
      const hints=await canvasTest(session,window,authorize,child.pid,expect)
      assert.equal(changes.length,0)
      console.log(JSON.stringify({name,hints,controls:0,writes:0}))
    } else if (name==='probe') {
      await assert.rejects(session.inspect(window,()=>false),{code:'stale'})
      console.log(JSON.stringify({name,controls:tree.controls.length,unauthorizedRead:'stale',writes:0}))
    } else {
      const identity = 'PID '+child.pid+' · "Garden" ['+window+'] · '
      host = createDesktopHost({session,window,authorize,timeoutMs:10000,
        audit(event) { file.append(event); events.push(event) },
        onEffect:report=>reports.push(report),onIssue:issue=>issues.push(issue),
        async approve(q,signal) {
          try {
            const wanted = questions[approvals.length]
            assert.ok(wanted && !approvals.some(item=>item.id===q.id))
            assert.equal(q.goal,goal)
            assert.equal(q.step,approvals.length+1)
            assert.equal(q.kind,wanted==='done' ? 'done' : 'action')
            if (q.kind==='action') {
              const [label,suffix] = allowlist[wanted]
              assert.equal(q.label,label)
              const later = name==='late-editor' && wanted==='Inspector'
                ? '\nWait for 1 requested control to appear. Each later action requires separate approval.' : ''
              assert.equal(q.detail,identity+label+suffix+later)
              if (wanted===withheld && status==='stale') {
                const changed = await expect('invalidated','invalidate')
                assert.equal(changed.actions,writes.length)
                assert.deepEqual(changed.state,endState)
              }
            }
            assert.ok(!signal.aborted && alive())
            approvals.push({id:q.id,wanted})
            return {id:q.id,outcome:status==='denied' ? 'rejected' : 'allowed-once'}
          } catch (error) {
            approvalError = error
            return {id:q.id,outcome:'rejected'}
          }
        },
      })
      // Both timestamps use macOS monotonic uptime. Check the clocks before
      // computing a cross-process latency, excluding build and fixture setup.
      const probe = now()
      const clock = BigInt((await expect('state','state')).uptime)
      assert.ok(probe<=clock && clock<=now())
      assert.equal(changes.length,0)
      const start = now()
      const result = await host.submit(goal)
      const end = now()
      if (approvalError) throw approvalError
      const actual = await expect('state','state')
      const elapsedMs = ms(end-start)
      const callbacks = changes.map(c=>BigInt(c.uptime)-start)
      console.log(JSON.stringify({name,status:result.status,writes:result.dispatched,receipts:result.receipts,
        verified:result.verified,approvals:approvals.length,elapsedMs,firstCallbackMs:callbacks.length ? ms(callbacks[0]) : null,
        callbackMs:callbacks.map(ms),issues,verdicts:reports.map(r=>r.verdict)}))
      assert.deepEqual([result.status,result.dispatched,result.receipts,result.verified],
        [status,writes.length,writes.length,verified])
      assert.deepEqual(actual.state,endState)
      assert.deepEqual(changes.map(c=>c.label),writes)
      assert.ok(callbacks.every((t,i)=>t>0n && t<=end-start && (!i || t>callbacks[i-1])))
      // Assert the entire widget state at each callback, before later actions
      // could hide an unintended side effect or a deliberately reverted result.
      let intermediate = startState
      for (const [i,change] of changes.entries()) {
        intermediate = {...intermediate,...(status==='unverified' ? after : effect[change.label])}
        assert.equal(change.actions,i+1)
        assert.deepEqual(change.state,intermediate)
      }
      assert.deepEqual(approvals.map(q=>q.wanted),questions)
      assert.equal(reports.length,writes.length)
      assert.equal(reports.filter(r=>r.verdict==='success').length,verified)
      assert.ok(reports.every(r=>r.reads>0))
      assert.deepEqual(events.filter(e=>e.phase==='asked').map(e=>e.id),approvals.map(q=>q.id))
      for (const [i,{id}] of approvals.entries()) {
        const phases = ['asked',status==='denied' ? 'rejected' : 'allowed']
        if (i<writes.length) phases.push('released','dispatch','receipt')
        if (i<verified) phases.push('verified')
        assert.deepEqual(events.filter(e=>e.id===id).map(e=>e.phase),phases)
      }
      assert.equal(events.filter(e=>e.phase==='dispatch').length,writes.length)
      assert.equal(events.at(-1).status,status)
      const saved = readFileSync(file.path,'utf8')
      assert.doesNotMatch(saved,/Garden|Editor|Blue|Sea|Private draft|Red|Details|Size|Inspector|Sidebar|Expanded|"150"/)
      assert.deepEqual(saved.trim().split('\n').map(line=>JSON.parse(line).phase),events.map(e=>e.phase))
      await host.close()
      checkTree(await session.inspect(window,authorize),name,endState,true)
      const regions = await session.inspectRegions(window,authorize)
      assert.deepEqual(regions.regions.filter(r=>r.label==='Sidebar'),endState.sidebar ?
        [{label:'Sidebar',role:'text',count:1,complete:true}] : [])
      assert.doesNotMatch(JSON.stringify(regions),/Private draft|Blue|Sea|Expanded/)
    }
    await session.close()
    const closed = await expect('closed','close')
    assert.deepEqual(closed.state,endState)
    assert.deepEqual(changes.map(c=>c.label),writes)
    assert.deepEqual(await exited,[0,null])
  } catch (e) {
    console.error('P2 scenario failed',name)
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
  build()
  for (const test of scenarios) await scenario(test)
  console.log('P2 isolated AX scenarios passed:',scenarios.length)
} catch (e) {
  if (!(e instanceof SessionBlocked)) throw e
  console.error(e.message)
  process.exitCode = 2
} finally {
  rmSync(dir,{recursive:true,force:true})
}
