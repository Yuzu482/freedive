// Explicit, private, nonactivating AppKit test. Never accepts a PID, driver,
// file path or model. All documents, applications and logs are disposable.
import assert from 'node:assert/strict'
import {execFileSync,spawn} from 'node:child_process'
import {once} from 'node:events'
import {copyFileSync,existsSync,mkdirSync,mkdtempSync,readFileSync,realpathSync,rmSync,utimesSync,writeFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {createInterface} from 'node:readline'
import {createDesktopWorkflow,openDesktop} from '../../../packages/core/dist/desktop/index.js'
import {journal} from '../../../packages/core/bin/audit.mjs'
import {createCoordinator} from '../../../packages/core/gui/coordinator.mjs'

if (process.platform!=='darwin' || process.argv.length!==3 || process.argv[2]!=='--isolated')
  throw Error('Requires macOS and --isolated')
const here=import.meta.dirname
const root=mkdtempSync(join(realpathSync(tmpdir()),'freedive-p8-ax-'))
const executable=join(root,'FreediveDriver')
const samples=join(root,'samples')
const apps=['P8Shelf','P8Reader']
const now=()=>performance.now()
const ms=n=>Math.round(n*1000)/1000
// The journal phase "inspection" is public. The control name "Inspect" is private.
const privateData=/Garden|Pine|Cedar|Locate|Open Note|Inspect(?!ion")|Repeat|Record|Loaded|P8Shelf|P8Reader|"pid"|"ref"|"title"|"window"|"goal"|"controls"/i
const stages=[
  {app:0,goal:'Click Locate and verify Located is checked',ops:[['Locate','Located']]},
  {app:1,goal:'Click Open Note and verify Loaded is checked, then click Inspect and verify Repeated is checked',
    ops:[['Open Note','Loaded'],['Inspect','Repeated']]},
  {app:0,goal:'Click Record and verify Recorded is checked',ops:[['Record','Recorded']]},
]
const cases={
  complete:{status:'done',actions:4,completed:3},
  alternate:{status:'done',actions:4,completed:3},
  'window-refusal':{status:'denied'},
  'action-refusal':{status:'denied'},
  'old-window':{status:['denied','stale']},
  'old-approval':{status:['denied','stale']},
  panel:{status:'stale',change:true},
  replace:{status:'stale',change:true},
  window:{status:'stale',change:true},
  switch:{status:'stale',interrupt:'invalidate'},
  stop:{status:'cancelled',interrupt:'stop'},
  'change-goal':{status:'replaced',interrupt:'replace'},
  unique:{status:'unverified',actions:3,verified:2},
}
function build() {
  execFileSync(process.execPath,[join(here,'../../../packages/core/native/build.mjs'),root],{stdio:'inherit'})
  const binary=join(root,'P8Fixture')
  execFileSync('/usr/bin/swiftc',['-swift-version','6','-j','1',join(here,'main.swift'),
    join(here,'../resident/ChildGuard.swift'),'-o',binary],{stdio:'inherit'})
  for (const app of apps) {
    const bundle=join(root,app+'.app','Contents')
    mkdirSync(join(bundle,'MacOS'),{recursive:true})
    copyFileSync(binary,join(bundle,'MacOS',app))
    writeFileSync(join(bundle,'Info.plist'),'<?xml version="1.0" encoding="UTF-8"?>'+
      '<plist version="1.0"><dict><key>CFBundleName</key><string>'+app+'</string>'+
      '<key>CFBundleExecutable</key><string>'+app+'</string>'+
      '<key>CFBundleIdentifier</key><string>local.freedive.'+app+'</string>'+
      '<key>CFBundleVersion</key><string>1</string><key>CFBundlePackageType</key><string>APPL</string>'+
      '<key>LSBackgroundOnly</key><true/></dict></plist>')
  }
}

function prepare(name) {
  const files=name==='alternate'?['Pine.txt','Cedar.txt']:['Cedar.txt','Pine.txt']
  mkdirSync(samples,{mode:0o700})
  for (const [i,file] of files.entries()) {
    const path=join(samples,file)
    writeFileSync(path,i && name!=='unique'?'Frost\nLake\nFrost\n':'Sky\nViolet\n',{flag:'wx',mode:0o600})
    const day=Date.UTC(2026,1,1+i)/1000
    utimesSync(path,day,day)
  }
  return files[1]
}

function launch(app) {
  const child=spawn(join(root,app+'.app','Contents','MacOS',app),[],{
    stdio:['pipe','pipe','inherit'],timeout:32000,
    env:{FREEDIVE_OWN_TEST_CHILD:'background-only',TMPDIR:root,HOME:root,LANG:'en_US.UTF-8'}})
  const exited=once(child,'exit')
  const lines=createInterface({input:child.stdout})[Symbol.asyncIterator]()
  const callbacks=[]
  const alive=()=>!!child.pid && child.exitCode===null && child.signalCode===null && !child.killed
  async function read(kind,command) {
    if (command) {
      assert.ok(alive())
      child.stdin.write(command+'\n')
    }
    for (;;) {
      const {value,done}=await lines.next()
      assert.equal(done,false,'Test child ended before '+kind)
      const row=JSON.parse(value)
      assert.equal(row.safe,true,row.reason)
      assert.equal(row.pid,child.pid)
      assert.equal(row.bundle,'local.freedive.'+app)
      assert.ok(row.window>0)
      if (row.kind==='change') {callbacks.push(row);continue}
      assert.equal(row.kind,kind)
      return row
    }
  }
  return {pid:child.pid,alive,read,callbacks,async close() {
    try {
      if (alive()) await read('closed','close')
    } finally {
      child.stdin.end()
      assert.deepEqual(await exited,[0,null])
    }
  }}
}

async function probe(pair) {
  for (const [i,app] of pair.entries()) {
    const session=await openDesktop({pid:app.pid,executable})
    try {
      assert.deepEqual(session.windows.map(w=>w.title),['Garden'])
      const [{window}]=session.windows
      const view=await session.inspect(window,t=>app.alive() && t.pid===app.pid && t.title==='Garden' && t.window===window)
      assert.equal(view.panel,false)
      for (const [action,flag] of stages.filter(s=>s.app===i).flatMap(s=>s.ops)) {
        assert.ok(view.controls.some(c=>c.role==='button' && c.label===action && c.enabled))
        assert.ok(view.controls.some(c=>c.role==='check' && c.label===flag && !c.checked))
      }
      assert.deepEqual((await app.read('state','state')).changes,[])
    } finally { await session.close() }
  }
  console.log('Positive two-process AX probe passed, no actions')
}

function measurements() {
  const verified=[],asked=[]
  let started,submitted,t0,t1,sample
  return {
    async begin(firstApp) {
      t0=now()
      sample=await firstApp.read('state','state')
      t1=now()
      started=now()
    },
    submit(){submitted??=now()},
    recorded(event) {
      if (event.phase==='verified') verified.push(now())
      if (event.phase==='asked') asked.push(now())
    },
    finish(first,ended) {
      const delta=Number(BigInt(first.uptime)-BigInt(sample.uptime))/1e6-submitted
      assert.ok(verified.length && asked.length && asked[0]>=submitted && verified.at(-1)<=ended)
      return {setupMs:ms(submitted-started),firstQuestionMs:ms(asked[0]-submitted),
        firstMs:[ms(t0+delta),ms(t1+delta)],verifiedMs:verified.map(t=>ms(t-submitted)),
        elapsedMs:ms(ended-submitted)}
    },
  }
}

async function exercise(name,pair,expected) {
  const {status,actions=1,verified=actions,completed=1,change,interrupt}=cases[name]
  const trace=[],questions=[],grants=[],contexts=[],progress=[],failures=[]
  const file=journal(join(root,'audit'))
  const timing=measurements()
  let task,nextTask,withdrawn,interruption,triggered,abortAt
  const work=stages.map(s=>({pid:pair[s.app].pid,goal:s.goal}))
  const seen=new Set()
  function remember(q) {
    task??=q.taskId
    assert.ok(task && q.taskId && q.id && !seen.has(q.id))
    seen.add(q.id)
    if (q.taskId===task) return false
    assert.equal(interrupt,'replace')
    nextTask??=q.taskId
    assert.equal(q.taskId,nextTask)
    assert.equal(q.stage,1)
    return true
  }
  // Wait for cancellation, then deliberately return the late allow. A
  // successful test never uses this answer, even if the window ID repeats.
  const workflow=createDesktopWorkflow({
    approvalLanguage:'zh',
    open:async(pid,signal)=>{
      const app=pair.find(row=>row.pid===pid)
      assert.ok(app?.alive() && !signal.aborted)
      return openDesktop({pid,executable,signal})
    },
    selectWindow:async(q,signal)=>{
      const restarted=remember(q)
      assert.equal(q.stage,restarted ? 1 : grants.length+1)
      assert.equal(q.pid,work[q.stage-1].pid)
      assert.ok(pair.every(row=>row.alive()) && !signal.aborted)
      assert.deepEqual(q.windows.map(w=>w.title),['Garden'])
      assert.equal(q.progress.completed,q.stage-1)
      assert.equal(q.progress.verified,[0,1,3][q.stage-1])
      const [{window}]=q.windows
      grants.push({id:q.id,window})
      if (q.stage===2 && name==='window-refusal') return {id:q.id}
      if (q.stage===2 && name==='old-window') return {id:grants[0].id,window}
      return {id:q.id,window}
    },
    live:{intervalMs:80,onContext:e=>contexts.push(e)},
    onProgress:p=>progress.push(p),
    audit(event) {
      assert.doesNotMatch(JSON.stringify(event),privateData)
      trace.push(event)
      file.append(event)
      timing.recorded(event)
    },
    async approve(q,signal) {
      const restarted=remember(q)
      const stage=stages[q.stage-1]
      const op=stage.ops[q.step-1]
      const window=grants[q.stage-1].window
      const pid=pair[stage.app].pid
      const valid=restarted ? q.kind==='done' && q.step===1 : q.kind==='done' ? q.step===stage.ops.length+1 : !!op && q.kind==='action' &&
        q.detail==='点击「'+op[0]+'」，核验「'+op[1]+'」已勾选\nPID '+pid+' · "Garden" ['+window+']'
      if (!valid || !pair.every(row=>row.alive()) || signal.aborted) {
        failures.push('approval mismatch')
        return {id:q.id,outcome:'rejected'}
      }
      questions.push({id:q.id,kind:q.kind,scope:q.scope,stage:q.stage})
      if (q.stage===2 && q.step===1) {
        if (name==='action-refusal') return {id:q.id,outcome:'rejected'}
        if (name==='old-approval') return {id:questions[0].id,outcome:'allowed-once'}
        if (change || interrupt) {
          triggered=now()
          withdrawn=Promise.withResolvers()
          const timer=setTimeout(()=>withdrawn.resolve(false),3000)
          signal.addEventListener('abort',()=>{abortAt=now();withdrawn.resolve(true)},{once:true})
          try {
            if (change) {
              const mutation=await pair[1].read('changed',name)
              assert.equal(mutation.mutation,name)
            } else interruption=interrupt==='replace' ?
              workflow.replace([{pid:pair[0].pid,goal:'Check Located'}]) : workflow[interrupt]()
            if (!await withdrawn.promise) failures.push('approval not withdrawn')
          } catch { failures.push('fixture mutation failed') }
          finally { clearTimeout(timer) }
          return {id:q.id,outcome:'allowed-once'}
        }
      }
      return {id:q.id,outcome:'allowed-once'}
    },
  })
  try {
    await timing.begin(pair[0])
    timing.submit()
    const result=await workflow.submit(work)
    const ended=now()
    const next=await interruption
    if (interrupt==='replace') {
      assert.ok(nextTask && nextTask!==task)
      assert.deepEqual([next.taskId,next.status,next.completed,next.dispatched,next.receipts,next.verified],
        [nextTask,'done',1,0,0,0])
      assert.ok(contexts.some(e=>e.taskId===nextTask && e.stage===1 &&
        e.controls.some(c=>c.label==='Located' && c.checked)))
    }
    if (withdrawn) assert.equal(await withdrawn.promise,true,'stale approval survived')
    assert.deepEqual(failures,[])
    assert.ok([status].flat().includes(result.status),name+' ended '+result.status)
    assert.equal(result.taskId,task)
    assert.deepEqual([result.completed,result.dispatched,result.receipts,result.verified],
      [completed,actions,actions,verified])
    assert.equal(grants.length,completed===3||nextTask?3:2)
    // Each helper chooses its own window token namespace. Only the grant must be new.
    assert.ok(grants.every(g=>/^[1-9]\d*$/.test(g.window)))
    assert.equal(new Set(grants.map(g=>g.id)).size,grants.length)
    assert.equal(new Set(questions.map(q=>q.scope)).size,new Set(questions.map(q=>q.stage)).size+Number(!!nextTask))
    assert.ok(progress.some(p=>p.completed===1 && p.verified===1))
    assert.ok(contexts.some(e=>e.taskId===task && e.stage===1 && e.controls.some(c=>c.label==='Locate')))
    assert.doesNotMatch(JSON.stringify(contexts),/"ref"|"value"|"options"|Pine|Cedar|Garden/)
    if (completed===3) {
      assert.ok(contexts.some(e=>e.stage===3 && e.controls.some(c=>c.label==='Located' && c.checked)))
      assert.deepEqual(questions.map(q=>q.kind),['action','done','action','action','done','action','done'])
    }
    if (name==='panel') assert.ok(contexts.some(e=>e.stage===2 && e.changed && e.panel))
    if (name==='replace') assert.ok(contexts.filter(e=>e.stage===2 && e.changed).length>=2)
    if (change || interrupt) assert.ok(abortAt>=triggered)
    const [a,b]=await Promise.all(pair.map(app=>app.read('state','state')))
    assert.deepEqual(a.changes,completed===3?['Locate','Record']:['Locate'])
    assert.deepEqual(a.flags,[true,completed===3])
    assert.deepEqual(b.changes,actions>=3?['Open Note','Inspect']:[])
    assert.deepEqual(b.flags,[actions>=3,completed===3])
    assert.equal(a.file,expected)
    assert.equal(b.file,actions>=3?expected:'')
    assert.equal(readFileSync(join(samples,'selection'),'utf8'),expected)
    assert.equal(existsSync(join(samples,'receipt')),completed===3)
    if (completed===3) assert.equal(readFileSync(join(samples,'receipt'),'utf8'),expected)
    const callbacks=pair.flatMap(app=>app.callbacks).sort((a,b)=>Number(BigInt(a.uptime)-BigInt(b.uptime)))
    assert.equal(callbacks.length,actions)
    assert.deepEqual(callbacks.map(row=>row.changes.at(-1)),['Locate','Open Note','Inspect','Record'].slice(0,actions))
    const sent=trace.filter(e=>e.phase==='dispatch')
    assert.equal(sent.length,actions)
    assert.equal(trace.filter(e=>e.phase==='window-asked').length,grants.length)
    assert.equal(trace.filter(e=>e.phase==='verified').length,verified)
    assert.ok(trace.every(e=>e.taskId===task && e.stage>=1 && e.stage<=grants.length ||
      nextTask && e.taskId===nextTask && e.stage===1))
    for (const {id,stage} of sent) {
      assert.ok(questions.some(q=>q.id===id && q.kind==='action' && q.stage===stage))
      assert.deepEqual(trace.filter(e=>e.id===id).map(e=>e.phase).slice(0,5),
        ['asked','allowed','released','dispatch','receipt'])
    }
    const saved=readFileSync(file.path,'utf8')
    assert.doesNotMatch(saved,privateData)
    const disk=saved.trim().split('\n').map(line=>JSON.parse(line))
    const position=e=>[e.phase,e.taskId,e.stage]
    assert.deepEqual(disk.map(position),trace.map(position))
    if (nextTask) {
      const boundary=disk.findIndex(row=>row.taskId===nextTask)
      assert.ok(boundary>0)
      assert.equal(disk[boundary-1].phase,'window-ended')
      assert.equal(disk[boundary-1].status,'replaced')
      assert.equal(disk[boundary].phase,'window-asked')
      assert.ok(disk.slice(boundary).every(row=>row.taskId===nextTask && row.stage===1 &&
        row.phase!=='dispatch' && row.phase!=='receipt' && row.phase!=='verified'))
      assert.equal(disk.at(-1).status,'done')
    }
    console.log(JSON.stringify({name,status:result.status,scriptedApproval:true,completed,actions,verified,
      receipts:result.receipts,windows:grants.length,contexts:contexts.length,
      ...timing.finish(callbacks[0],ended),
      ...(nextTask?{nextStatus:next.status,nextVerified:next.verified}:{}),
      ...(abortAt?{withdrawalMs:ms(abortAt-triggered)}:{})}))
  } finally {
    try { await workflow.close() } finally { file.close() }
  }
}

// Exercise the real GUI coordinator and drivers with an in-process panel.
// No shortcut registration, visible panel or real user approval.
async function gui(pair,expected) {
  let index=0, latest, observed, window, count, ended, mismatch=false
  const timing=measurements()
  const files=[], grants=new Set(), ids=new Set()
  const controller=createCoordinator({
    driver:executable,makeModel:()=>assert.fail('unexpected model'),
    makeJournal(){
      const log=journal(join(root,'audit'))
      files.push(log.path)
      return {...log,append(event){log.append(event);timing.recorded(event)}}
    },
    async open(options) {
      const app=pair[stages[index].app]
      assert.ok(app.alive() && app.pid===options.pid && options.executable===executable)
      const session=await openDesktop(options)
      assert.deepEqual(session.windows.map(w=>w.title),['Garden'])
      window=session.windows[0].window
      return session
    },
    send(event) {
      latest=event
      if (event.type!=='approval') return
      const {ops,app}=stages[index]
      const op=ops[count++]
      const suffix=op && '点击「'+op[0]+'」，核验「'+op[1]+'」已勾选\nPID '+pair[app].pid+' · "Garden" ['+window+']'
      const allow=pair.every(a=>a.alive()) && !ids.has(event.id) && event.step===count &&
        event.detail.startsWith('跨窗任务 '+(index+1)+'/3 · 此前已核验 '+[0,1,3][index]+' 次操作\n') &&
        (op ? event.kind==='action' && event.detail.endsWith('\n'+suffix)
            : event.kind==='done' && count===ops.length+1)
      ids.add(event.id)
      if (!allow) mismatch=true
      controller.receive({type:'decision',id:event.id,allow})
    },
  })
  try {
    let continuation
    await timing.begin(pair[0])
    for (const stage of stages) {
      const pid=pair[stage.app].pid
      count=0
      await controller.receive({type:'list',pid,continuation})
      assert.equal(latest.type,'windows')
      const token=latest.windows[0].window
      assert.ok(!grants.has(token))
      grants.add(token)
      await controller.receive({type:'bind',pid,window:token})
      assert.equal(latest.type,'bound')
      assert.equal(latest.nextGoal,index ? stage.goal : undefined)
      const goal=index ? latest.nextGoal : '跨窗：'+stages.map(s=>s.goal).join(' → ')
      timing.submit()
      await controller.receive({type:'submit',goal})
      ended=now()
      assert.ok(!mismatch)
      assert.equal(count,stage.ops.length+1)
      if (++index<stages.length) {
        assert.equal(latest.type,'released')
        assert.ok(latest.continuation && latest.continuation!==continuation)
        continuation=latest.continuation
      }
    }
    assert.equal(latest.type,'result')
    assert.equal(latest.status,'done')
    assert.match(latest.message,/3\/3.*累计核验 4/)
    observed=await Promise.all(pair.map(a=>a.read('state','state')))
  } finally { await controller.close() }
  assert.deepEqual(observed.map(a=>a.changes),[['Locate','Record'],['Open Note','Inspect']])
  assert.ok(observed.every(a=>a.file===expected && a.flags.every(Boolean)))
  assert.equal(readFileSync(join(samples,'receipt'),'utf8'),expected)
  assert.equal(files.length,3)
  const audit=files.flatMap(path=>{
    const saved=readFileSync(path,'utf8')
    assert.doesNotMatch(saved,privateData)
    const rows=saved.trim().split('\n').map(line=>JSON.parse(line))
    assert.deepEqual(rows.slice(0,3).map(e=>e.phase),['catalog-allowed','window-allowed','inspection'])
    assert.equal(rows.at(-1).phase,'closed')
    return rows
  })
  const verified=audit.filter(e=>e.phase==='verified')
  assert.deepEqual(verified.map(e=>e.stage),[1,2,2,3])
  assert.ok(verified[0].taskId && verified.every(e=>e.taskId===verified[0].taskId))
  for (const phase of ['allowed','receipt','dispatch'])
    assert.equal(audit.filter(e=>e.phase===phase && ids.has(e.id)).length,phase==='allowed'?7:4)
  console.log(JSON.stringify({name:'gui',status:'done',scriptedApproval:true,completed:3,
    actions:4,verified:verified.length,receipts:4,windows:files.length,
    ...timing.finish(pair[0].callbacks[0],ended)}))
}

async function run(name) {
  const {trusted,state}=JSON.parse(execFileSync(executable,['--check-session']))
  if (!trusted || state!=='available') throw Error('No authorized desktop session, stopped before launching fixtures')
  const expected=prepare(name)
  const pair=[]
  try {
    for (const app of apps) pair.push(launch(app))
    const ready=await Promise.all(pair.map(app=>app.read('ready')))
    assert.notEqual(ready[0].pid,ready[1].pid)
    assert.notEqual(ready[0].window,ready[1].window)
    assert.ok(ready.every(r=>!r.changes.length))
    if (name==='complete') await probe(pair)
    if (name==='gui') await gui(pair,expected)
    else await exercise(name,pair,expected)
  } finally {
    const stopped=await Promise.allSettled(pair.map(app=>app.close()))
    for (const result of stopped) if (result.status==='rejected') throw result.reason
    rmSync(samples,{recursive:true,force:true})
  }
}

try {
  build()
  for (const name of Object.keys(cases)) await run(name)
  await run('gui')
} finally { rmSync(root,{recursive:true,force:true}) }
