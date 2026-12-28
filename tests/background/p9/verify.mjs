// Real macOS AX, no external model and no ambient PID or executable path.
// All labels, files, processes and one-shot decisions belong to this test.
import assert from 'node:assert/strict'
import {execFileSync,spawn} from 'node:child_process'
import {once} from 'node:events'
import {copyFileSync,mkdirSync,mkdtempSync,readFileSync,realpathSync,rmSync,writeFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {createInterface} from 'node:readline'
import {journal} from '../../../packages/core/bin/audit.mjs'
import {createDesktopExperience,createDesktopHost,openDesktop} from '../../../packages/core/dist/desktop/index.js'

if (process.platform!=='darwin' || process.argv.length!==3 || process.argv[2]!=='--isolated')
  throw Error('Requires macOS and --isolated')

const here=import.meta.dirname
const root=mkdtempSync(join(realpathSync(tmpdir()),'freedive-p9-ax-'))
const executable=join(root,'FreediveDriver')
const names=['P9First','P9Second']
const normal=['Grid','Rulers'], reversed=['Rulers','Grid']
const goals='Goals: Check Grid; Check Rulers'
const reverseGoals='Goals: Check Rulers; Check Grid'
const teach='Check Rulers then check Grid'
const opposite='Check Grid then check Rulers'
const ms=n=>Math.round(n*1000)/1000
const now=()=>performance.now()
const memory=createDesktopExperience()
const ids=new Set()
const scopes=new Set()

function build() {
  execFileSync(process.execPath,[join(here,'../../../packages/core/native/build.mjs'),root],{stdio:'inherit'})
  const binary=join(root,'P9Fixture')
  execFileSync('/usr/bin/swiftc',['-swift-version','6','-j','1',join(here,'main.swift'),
    join(here,'../resident/ChildGuard.swift'),'-o',binary],{stdio:'inherit'})
  for (const name of names) {
    const bundle=join(root,name+'.app','Contents')
    mkdirSync(join(bundle,'MacOS'),{recursive:true})
    copyFileSync(binary,join(bundle,'MacOS',name))
    writeFileSync(join(bundle,'Info.plist'),'<?xml version="1.0" encoding="UTF-8"?>'+
      '<plist version="1.0"><dict><key>CFBundleName</key><string>'+name+'</string>'+
      '<key>CFBundleExecutable</key><string>'+name+'</string>'+
      '<key>CFBundleIdentifier</key><string>local.freedive.'+name+'</string>'+
      '<key>CFBundleVersion</key><string>1</string><key>CFBundlePackageType</key><string>APPL</string>'+
      '<key>LSBackgroundOnly</key><true/></dict></plist>')
  }
}

function launch(name) {
  const application='local.freedive.'+name
  const child=spawn(join(root,name+'.app','Contents','MacOS',name),[],{
    stdio:['pipe','pipe','inherit'],timeout:32000,
    env:{FREEDIVE_OWN_TEST_CHILD:'background-only',TMPDIR:root,HOME:root,LANG:'en_US.UTF-8'}})
  const exited=once(child,'exit')
  const lines=createInterface({input:child.stdout})[Symbol.asyncIterator]()
  const callbacks=[]
  const alive=()=>!!child.pid && child.exitCode===null && child.signalCode===null && !child.killed
  let number,visit=0
  async function read(kind) {
    if (kind!=='ready') {
      assert.ok(alive())
      child.stdin.write(kind+'\n')
    }
    for (;;) {
      const {value,done}=await lines.next()
      assert.equal(done,false,'Test child ended before '+kind)
      const row=JSON.parse(value)
      assert.equal(row.safe,true,row.reason)
      assert.equal(row.pid,child.pid)
      assert.equal(row.bundle,application)
      number??=row.window
      assert.ok(number>0 && row.window===number)
      if (row.kind==='change') {
        assert.equal(row.visit,visit)
        callbacks.push(row)
        continue
      }
      assert.equal(row.kind,kind==='close'?'closed':kind)
      if (kind==='reset') {
        assert.equal(callbacks.length,0,'unexpected write after session closed')
        visit++
      }
      assert.equal(row.visit,visit)
      return row
    }
  }
  return {application,pid:child.pid,alive,read,callbacks,async close(){
    try {
      if (alive()) await read('close')
      assert.equal(callbacks.length,0)
    } finally {
      child.stdin.end()
      assert.deepEqual(await exited,[0,null])
    }
  }}
}

async function run(app,name,goal,expected,{disabled=false,hint=false,reject=false,correct=false,clear=false}={}) {
  const {pid,application,read,alive,callbacks}=app
  const fresh=await read('reset')
  assert.deepEqual([fresh.flags,fresh.changes],[[false,false],[]])
  const trace=[],questions=[],hints=[],errors=[]
  const log=journal(join(root,'audit'))
  const lease=new AbortController()
  const count=reject||correct||clear ? 0 : 2
  let host,session
  const setup=now()
  try {
    assert.ok(alive())
    session=await openDesktop({pid,executable,signal:lease.signal})
    assert.deepEqual(session.windows.map(w=>w.title),['Garden'])
    const [{window}]=session.windows
    const authorize=t=>alive() && !lease.signal.aborted && t.pid===pid && t.window===window && t.title==='Garden'
    const view=await session.inspect(window,authorize)
    assert.equal(view.panel,false)
    assert.deepEqual(view.controls.filter(c=>c.role==='check' && c.enabled && !c.checked).map(c=>c.label).sort(),normal)
    host=createDesktopHost({
      session,window,authorize,invalidated:lease.signal,approvalLanguage:'zh',live:{},
      ...(disabled ? {} : {experience:{memory,application}}),
      onOrderHint:h=>hints.push(h),
      audit(e){log.append(e);trace.push({...e,at:now()})},
      async approve(q,signal) {
        const position=questions.length
        const label=expected[position]
        const valid=alive() && !signal.aborted && !lease.signal.aborted &&
          q.id && !ids.has(q.id) && q.step===position+1 && q.scope &&
          (position===0 ? !scopes.has(q.scope) : q.scope===questions[0].scope) &&
          (q.kind==='done' ? position===2 && count===2 :
            q.kind==='action' && position<2 && q.label==='Check '+label &&
            q.detail.split('\n').slice(0,2).join('\n')==='勾选「'+label+'」\nPID '+pid+' · "Garden" ['+window+']')
        if (!valid || !!q.orderHint!==(hint && position===0)) errors.push(q.step)
        ids.add(q.id)
        scopes.add(q.scope)
        questions.push(q)
        // Clear the matching scope while its question is on screen. A late
        // one-time approval must be discarded without sending a driver action.
        if (clear && valid) {
          memory.clear(application)
          if (!signal.aborted) errors.push('pending approval survived clear')
        }
        return {id:q.id,outcome:valid && (count || clear) ? 'allowed-once':'rejected',
          ...(valid && correct ? {correction:'order'} : {})}
      },
    })
    const low=now(),sample=await read('state'),high=now()
    assert.deepEqual([sample.flags,sample.changes],[[false,false],[]])
    const start=now()
    const result=await host.submit(goal)
    const ended=now()
    const actual=await read('state')
    assert.deepEqual(errors,[],name+' approval mismatch')
    assert.deepEqual([result.status,result.dispatched,result.receipts,result.verified],
      [count?'done':clear?'stale':'denied',count,count,count],name)
    assert.deepEqual(questions.map(q=>q.kind),count ? ['action','action','done']:['action'])
    assert.equal(hints.length,hint?1:0,name+' hint count')
    if (hint) {
      assert.ok(hints[0].index===1 && hints[0].support>=2 && hints[0].confidence>0 && hints[0].confidence<=1)
      assert.match(questions[0].detail,/顺序建议/u)
    }
    const order=expected.slice(0,count)
    assert.deepEqual(actual.changes,order)
    assert.deepEqual(actual.flags,normal.map(label=>order.includes(label)))
    assert.equal(callbacks.length,count)
    for (const [i,event] of callbacks.entries()) {
      assert.deepEqual(event.changes,order.slice(0,i+1))
      assert.deepEqual(event.flags,normal.map(label=>event.changes.includes(label)))
    }
    for (const [i,q] of questions.entries()) {
      const phases=trace.filter(e=>e.id===q.id).map(e=>e.phase)
      if (!count) assert.deepEqual(phases,['asked',clear?'cancelled':'rejected'])
      else if (i<count) assert.deepEqual(phases.slice(0,6),['asked','allowed','released','dispatch','receipt','verified'])
      else assert.deepEqual(phases,['asked','allowed'])
    }
    assert.equal(trace.filter(e=>e.phase==='dispatch').length,count)
    assert.equal(trace.filter(e=>e.phase==='verified').length,count)
    assert.equal(trace.at(-1).status,result.status)
    const saved=readFileSync(log.path,'utf8')
    assert.doesNotMatch(saved,/Grid|Rulers|Garden|P9First|P9Second|"pid"|"ref"|"title"|"application"|"goal"|"window"/iu)
    const disk=saved.trim().split('\n').map(line=>JSON.parse(line))
    const item=e=>[e.phase,e.id,e.status,e.step,e.order]
    assert.deepEqual(disk.map(item),trace.map(item))
    const orderEvents=disk.filter(e=>e.order!==undefined).map(e=>[e.phase,e.id,e.order])
    assert.deepEqual(orderEvents,[
      ...(hint ? [['asked',questions[0].id,'suggested']] : []),
      ...(correct ? [['rejected',questions[0].id,'correction']] : []),
    ])
    const offset=count ? Number(BigInt(callbacks[0].uptime)-BigInt(sample.uptime))/1e6-start : 0
    console.log(JSON.stringify({name,status:result.status,scriptedApproval:true,actions:count,
      receipts:result.receipts,verified:result.verified,hints:hints.length,corrections:Number(correct),setupMs:ms(start-setup),
      firstQuestionMs:ms(trace.find(e=>e.phase==='asked').at-start),
      firstMs:count?[ms(low+offset),ms(high+offset)]:null,
      verifiedMs:trace.filter(e=>e.phase==='verified').map(e=>ms(e.at-start)),elapsedMs:ms(ended-start)}))
    callbacks.length=0
  } finally {
    lease.abort()
    try { await host?.close() } finally {
      try { await session?.close() } finally { log.close() }
    }
  }
}

const children=[]
try {
  build()
  const {trusted,state}=JSON.parse(execFileSync(executable,['--check-session']))
  if (!trusted || state!=='available') throw Error('No authorized desktop session, stopped before launching fixtures')
  for (const name of names) children.push(launch(name))
  const [a,b]=children
  const ready=await Promise.all(children.map(app=>app.read('ready')))
  assert.notEqual(ready[0].pid,ready[1].pid)
  assert.notEqual(ready[0].window,ready[1].window)
  await run(a,'demonstrate-1',teach,reversed)
  await run(a,'demonstrate-2',teach,reversed)
  await run(a,'memory-off',goals,normal,{disabled:true})
  await run(b,'other-application',goals,normal)
  await run(a,'held-out',goals,reversed,{hint:true})
  await run(a,'ordinary-rejection',goals,reversed,{hint:true,reject:true})
  await run(a,'preserved',goals,reversed,{hint:true})
  await run(a,'order-correction',goals,reversed,{hint:true,correct:true})
  await run(a,'after-correction',goals,normal)
  await run(a,'relearn-1',teach,reversed)
  await run(a,'relearn-2',teach,reversed)
  await run(a,'relearned',goals,reversed,{hint:true})
  await run(a,'opposite-1',opposite,normal)
  await run(a,'old-withdrawn',goals,normal)
  await run(a,'opposite-2',opposite,normal)
  await run(a,'new-priority',reverseGoals,normal,{hint:true})
  await run(a,'clear-pending',reverseGoals,normal,{hint:true,clear:true})
  await run(a,'cleared',reverseGoals,reversed)
  assert.equal(scopes.size,18)
} finally {
  try {
    const stopped=await Promise.allSettled(children.map(child=>child.close()))
    for (const child of stopped) if (child.status==='rejected') throw child.reason
  } finally { rmSync(root,{recursive:true,force:true}) }
}
