// Explicit local macOS test only. No NEXT, network, credentials, keyboard,
// pointer or foreground switching. This test takes no PID or driver path.
import assert from 'node:assert/strict'
import {execFileSync, spawn} from 'node:child_process'
import {copyFileSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {createInterface} from 'node:readline'
import {once} from 'node:events'
import {createDesktopHost, createDesktopKernel, openDesktop} from '../../packages/core/dist/desktop/index.js'
import {journal} from '../../packages/core/bin/audit.mjs'
import {readFileSync, readdirSync} from 'node:fs'

const host = process.argv.length === 4 && process.argv[3] === '--host'
const gui = process.argv.length === 4 && process.argv[3] === '--gui'
const p6 = process.argv.length === 4 && process.argv[3] === '--p6'
const p7 = process.argv.length === 4 && process.argv[3] === '--p7'
if (process.platform !== 'darwin' || (!host && !gui && !p6 && !p7 && process.argv.length !== 3) || process.argv[2] !== '--isolated') {
  throw Error('Requires macOS and --isolated')
}
const here = import.meta.dirname
const dir = mkdtempSync(join(realpathSync(tmpdir()),'freedive-sdk-ax-'))
const executable = join(dir,'FreediveDriver')
const bundle = join(dir,'Meadow.app','Contents')
const fixture = join(bundle,'MacOS','Meadow')
const apply = {action:'press',label:'Outline',expect:{label:'Outline active',checked:true}}
const sidebar = {action:'press',label:'Outline',result:{role:'text',label:'Sidebar',test:'equals',value:'Expanded'}}
const guides = {action:'press',label:'Guides',expect:{label:'Guides active',checked:true}}
const review = {action:'check',label:'Reviewed',checked:true}
const fill = {action:'fill',label:'Caption',value:'Blue 海'}
const filter = {...fill,result:{role:'list',label:'Results',test:'filter',value:fill.value}}
const selectRow = {action:'press',label:'Outline',result:{role:'table',label:'Results',test:'selected',value:fill.value}}
const filters = ['filter-hit','filter-silent','filter-wrong','filter-rollback']
const privateData = /Garden|Outline|Reviewed|Caption|Blue|Green|Guides|Sidebar|Collapsed|Expanded|Results/
// The host receives only these instructions. The expected actions below
// belong to the fixture's approval boundary and independent assertions.
const instructions = {
  ...Object.fromEntries(filters.map(key => [key,'Filter Results by "Blue 海" in Caption, then check Reviewed'])),
  selection:'Click Outline and verify Results selected "Blue 海", then check Reviewed',
  sidebar:'点击「Outline」并核验「Sidebar」等于“Expanded”，然后勾选 Reviewed，然后在 Caption 中输入“Blue 海”',
  complete:'先点击 Outline，再勾选 Reviewed，然后在 Caption 中输入“Blue 海”',
  subroles:'Click Outline, then check Reviewed, then type "Blue 海" into Caption',
  'subrole-change':'Click Outline then click Guides',
  dual:'Click Outline, then check Reviewed, then type "Blue 海" into Caption',
  denied:'点一下「Outline」按钮',
  stop:'先点击 Outline，然后勾选 Reviewed',
  noeffect:'点击 Guides',
  'wrong-text':'在 Caption 输入框里填入“Blue 海”',
  replace:'点击 Outline，然后点击 Guides',
  edit:'点击 Outline，再在 Caption 里输入“Blue 海”',
  intrude:'Click Outline then click Guides',
}
const invalidateDuringReview = ['replace','edit','intrude','subrole-change','filter-rollback']

class SessionBlocked extends Error {}
function checkSession() {
  const {state,trusted,displayAsleep} = JSON.parse(execFileSync(executable,['--check-session']))
  if (state !== 'available' || trusted !== true) {
    throw new SessionBlocked('session=' + state + ' AX=' + trusted + ' displayAsleep=' + displayAsleep)
  }
}

function build() {
  execFileSync(process.execPath,[join(here,'../../packages/core/native/build.mjs'),dir],{stdio:'inherit'})
  mkdirSync(join(bundle,'MacOS'),{recursive:true})
  writeFileSync(join(bundle,'Info.plist'),`<?xml version="1.0" encoding="UTF-8"?>
<plist version="1.0"><dict>
<key>CFBundleName</key><string>Meadow</string>
<key>CFBundleExecutable</key><string>Meadow</string>
<key>CFBundleIdentifier</key><string>local.freedive.Meadow</string>
<key>CFBundleVersion</key><string>1</string>
<key>CFBundlePackageType</key><string>APPL</string>
<key>NSHighResolutionCapable</key><true/>
<key>LSBackgroundOnly</key><true/>
</dict></plist>`)
  const main = join(dir,'main.swift')
  copyFileSync(join(here,'mixed_ax/Meadow.swift'),main)
  execFileSync('/usr/bin/swiftc',['-swift-version','6','-j','1','-D','RESIDENT_PROOF','-D','SDK_DESKTOP_PROOF',
    main,join(here,'resident/ChildGuard.swift'),'-o',fixture],{stdio:'inherit'})
}

// Replace only the UI in this opt-in test. The shipped JSONL coordinator,
// journal, approval gate, AX driver and effects are real. No request can
// target a process other than the child created by scenario() below.
async function graphical(child, name, actions, expect) {
  const home = join(dir,'test '+name)
  mkdirSync(home)
  const backend = spawn(process.execPath,[join(here,'../../packages/core/gui/host.mjs'),'--driver',executable],{
    env:{HOME:home,TMPDIR:tmpdir(),LANG:'en_US.UTF-8'},timeout:15000,stdio:['pipe','pipe','inherit']})
  const exit = once(backend,'exit')
  const input = createInterface({input:backend.stdout})[Symbol.asyncIterator]()
  const send = message => backend.stdin.write(JSON.stringify(message)+'\n')
  const next = async type => {
    const {value,done} = await input.next()
    assert.equal(done,false,'Unexpected GUI host shutdown')
    const event = JSON.parse(value)
    if (type) assert.equal(event.type,type,event.message)
    return event
  }
  const questions = []
  let changed = false, result
  try {
    await next('ready')
    const pid = child.pid
    assert.equal(child.exitCode,null)
    send({type:'list',pid})
    assert.equal((await next('state')).status,'listing')
    const catalog = await next('windows')
    assert.equal(catalog.pid,pid)
    assert.deepEqual(catalog.windows.map(row=>row.title),name === 'dialog' ? [] : ['Garden'])
    if (catalog.windows.length) {
      const [{window}] = catalog.windows
      send({type:'bind',pid,window})
      await next('state')
      assert.deepEqual(await next('bound'),{type:'bound',pid,window,title:'Garden',practice:false})
      send({type:'submit',goal:instructions[name]})
      assert.equal((await next('state')).status,'running')
      for (;;) {
        const e = await next()
        if (e.type === 'result') { result = e; break }
        if (e.type === 'released') continue
        if (e.type === 'state') {
          assert.equal(e.status,'running')
          assert.match(e.message,/已回读核验/)
          continue
        }
        assert.equal(e.type,'approval')
        questions.push(e.kind)
        assert.equal(e.step,questions.length)
        if (e.kind === 'action') {
          const action = actions[e.step-1]
          assert.ok(action)
          const expected = action === sidebar ? '点击「Outline」，核验文本「Sidebar」等于 "Expanded"' :
            action === filter ? '在「Caption」中输入 "Blue 海"，核验列表「Results」已按输入值筛选' :
            action === selectRow ? '点击「Outline」，核验表格「Results」已选中 "Blue 海"' :
            action.action === 'press' ? '点击「'+action.label+'」，核验「'+action.expect.label+'」已勾选' :
            action.action === 'fill' ? '在「Caption」中输入 "Blue 海"' : '勾选「Reviewed」'
          // The driver chooses a fresh, private numeric token for the sole window.
          assert.equal(e.detail.replace(/\[[1-9]\d*\]/u,'[window]'),expected+'\nPID '+pid+' · "Garden" [window]')
          if (e.step === 2 && invalidateDuringReview.includes(name)) {
            await expect('invalidated','invalidate')
            changed = true
          }
        } else {
          assert.equal(e.kind,'done')
          assert.ok(['complete','subroles','sidebar','filter-hit','selection'].includes(name))
        }
        assert.ok(child.exitCode === null && child.signalCode === null && !child.killed)
        // A delayed click after Stop may still be in the same input pipe.
        if (name === 'stop' && e.step === 2) send({type:'stop'})
        send({type:'decision',id:e.id,allow:name !== 'denied'})
        assert.equal((await next('withdraw')).id,e.id)
        if (name === 'stop' && e.step === 2) assert.equal((await next('state')).status,'stopping')
      }
    }
    send({type:'quit'})
    assert.deepEqual(await exit,[0,null])
    const folder = join(home,'.freedive','audit')
    const files = readdirSync(folder)
    assert.equal(files.length,1)
    const saved = readFileSync(join(folder,files[0]),'utf8')
    assert.doesNotMatch(saved,privateData)
    const rows = saved.trim().split('\n').map(line => JSON.parse(line))
    assert.equal(rows[0].phase,'catalog-allowed')
    assert.equal(rows.at(-1).phase,'closed')
    if (name === 'dialog') assert.deepEqual(rows.map(r=>r.phase),['catalog-allowed','closed'])
    else assert.deepEqual(rows.slice(1,3).map(r=>r.phase),['window-allowed','inspection'])
    return {result,changed,questions,events:rows.filter(row=>row.runId)}
  } finally {
    if (backend.exitCode === null && backend.signalCode === null) backend.kill()
    await exit
  }
}

async function scenario(name, actions, expectedWrites, expectedVerified, experiment) {
  checkSession()
  const child = spawn(fixture,['mixed',name],{stdio:['pipe','pipe','inherit'],timeout:18000,
    env:{FREEDIVE_OWN_TEST_CHILD:'background-only',TMPDIR:tmpdir(),LANG:'en_US.UTF-8'}})
  const exited = once(child,'exit')
  const lines = createInterface({input:child.stdout})[Symbol.asyncIterator]()
  const changes = []
  const events = [], questions = []
  const file = gui || experiment ? undefined : journal(join(dir,'audit'))
  const callbacks = []
  let session, kernel
  async function expect(kind, command) {
    if (command) child.stdin.write(command + '\n')
    for (;;) {
      const {value,done} = await lines.next()
      assert.ok(!done,'Test child ended before ' + kind)
      const record = JSON.parse(value)
      assert.equal(record.safe,true,record.reason)
      if (record.kind === 'change') { changes.push(record.label); callbacks.push(record); continue }
      assert.equal(record.kind,kind)
      return record
    }
  }

  try {
    const ready = await expect('ready')
    assert.equal(ready.pid,child.pid)
    assert.equal(ready.actions,0)
    assert.equal(ready.layout,'mixed')
    const alive = () => child.exitCode === null && child.signalCode === null && !child.killed
    assert.ok(alive())
    // Prove a real positive window before interpreting any empty catalog
    // (e.g. the dialog exclusion) or allowing the first scripted write.
    if (name === 'probe') {
      session = await openDesktop({pid:child.pid,executable})
      assert.equal(session.windows.length,1,'Positive AX window probe failed')
      const [{window,title}] = session.windows
      assert.equal(title,'Garden')
      const tree = await session.inspect(window,t=>alive() && t.pid===child.pid && t.window===window && t.title===title)
      assert.equal(tree.panel,false)
      assert.ok(tree.controls.some(c=>c.label==='Caption' && c.role==='text' && c.empty))
      await session.close()
      assert.equal((await expect('closed','close')).actions,0)
      assert.deepEqual(await exited,[0,null])
      console.log('positive AX window and control probe OK, no actions')
      return
    }
    if (experiment) {
      const {exercise} = p7 ? await import('./p7-goals.mjs') : await import('./p6-lookahead.mjs')
      await exercise({...experiment,name,executable,child,expect,alive,callbacks,
        goal:['denied','deny-next','stop'].includes(name)?instructions.complete:instructions[name],
        file:journal(join(dir,'audit'))})
      await expect('closed','close')
      assert.deepEqual(await exited,[0,null])
      return
    }
    const flow = gui ? await graphical(child,name,actions,expect) : undefined
    if (flow) {
      events.push(...flow.events)
      questions.push(...flow.questions)
    } else session = await openDesktop({pid:child.pid,executable})
    if (name === 'dialog') {
      if (session) {
        assert.deepEqual(session.windows,[])
        await session.close()
      }
      const closed = await expect('closed','close')
      assert.equal(closed.actions,0)
      assert.deepEqual(await exited,[0,null])
      console.log('dialog excluded, no actions')
      return
    }
    let changed = flow?.changed ?? false
    let selections = 0
    async function direct() {
      assert.equal(session.windows.length,1,'Expected the single Meadow test window')
      await assert.rejects(openDesktop({pid:child.pid,executable}),{code:'busy'})
      const [{window,title}] = session.windows
      assert.equal(title,'Garden')
      const authorize = target => alive() && target.pid === child.pid && target.window === window && target.title === title
      const tree = await session.inspect(window,authorize)
      assert.equal(tree.panel,false)
      const relevant = tree.controls.map(c => c.label)
      for (const label of ['Outline','Outline active','Guides','Guides active','Caption','Reviewed']) {
        assert.ok(relevant.includes(label),'Missing '+label+' in synthetic view '+JSON.stringify(tree.controls))
      }
      if (name === 'subroles') {
        const excluded = ['Outline Copy','Review','Caption Copy','Window toggle','Protected draft']
        assert.deepEqual(relevant.filter(label => excluded.includes(label)),[])
        const projection = await session.inspectRegions(window,authorize)
        assert.doesNotMatch(JSON.stringify(projection),/Protected draft|Caption Copy/)
      }
      if (name === 'sidebar') {
        const projection = await session.inspectRegions(window,authorize)
        const row = projection.regions.find(r => r.label === 'Sidebar')
        assert.deepEqual(row,{role:'text',label:'Sidebar',complete:true,count:1})
        assert.doesNotMatch(JSON.stringify(projection),/Collapsed|Expanded/)
        assert.ok(!relevant.includes('Sidebar'))
      }
      if (filters.includes(name) || name === 'selection') {
        const projection = await session.inspectRegions(window,authorize)
        const rows = projection.regions.filter(r=>r.label==='Results')
        assert.equal(rows.length,1)
        const [row] = rows
        assert.equal(row.role,name === 'selection' ? 'table' : 'list')
        assert.equal(row.complete,true)
        assert.equal(row.count,2)
        if (name === 'selection') assert.equal(row.selectedCount,1)
        assert.doesNotMatch(JSON.stringify(projection),/Blue|Green|"ref"|"items"/)
        assert.ok(!relevant.includes('Results'))
      }
      const options = {
        session,window,authorize,timeoutMs:10000,
        async approve(q,signal) {
          questions.push(q.kind)
          if (q.kind === 'action' && (filters.includes(name) || name === 'selection')) {
            const detail = q.step === 2 ? 'Check Reviewed' : name === 'selection'
              ? 'Press Outline → table "Results" selected "Blue 海"'
              : 'Fill Caption ← "Blue 海" → list "Results" filtered by input'
            assert.equal(q.detail,'PID '+child.pid+' · "Garden" ['+window+'] · '+detail)
          }
          if (q.kind === 'action' && q.step === 2 && invalidateDuringReview.includes(name)) {
            await expect('invalidated','invalidate')
            changed = true
          }
          // Scripted decisions are confined to the pinned, nonactivating child.
          const allowed = !signal.aborted && alive() && name !== 'denied' &&
            (q.kind === 'done' || q.detail.includes('PID '+child.pid+' · "Garden" ['+window+']') &&
              q.label.endsWith(' '+actions[q.step-1].label))
          return {id:q.id,outcome:allowed ? 'allowed-once' : 'rejected'}
        },
        audit:event => { file.append(event); events.push(event) },
      }
      const select = async view => {
        assert.doesNotMatch(JSON.stringify(view),/Blue|Garden|Caption Copy|Sidebar|Collapsed|Expanded/)
        selections++
        return view.choices.length ? '1:1' : 'done'
      }
      kernel = host
        ? createDesktopHost({...options,...(name === 'dual' ? {model:select,planner:select} : {})})
        : createDesktopKernel({...options,actions,model:async ({history,choices}) => {
          const action = actions[history.length]
          if (!action) return 'done'
          const index = choices.findIndex(v => v.endsWith(' ' + action.label))
          return index < 0 ? 'blocked' : '1:' + (index+1)
        }})
      return kernel.submit(host ? instructions[name] : 'Exercise the synthetic Meadow controls')
    }
    const outcome = flow ? flow.result : await direct()
    const actual = await expect('state','state')
    console.log(name, outcome.status, 'dispatch / receipt / readback',
      outcome.dispatched, outcome.receipts, outcome.verified, 'fixture callbacks',changes)
    assert.equal(outcome.dispatched,expectedWrites)
    assert.equal(outcome.receipts,expectedWrites)
    assert.equal(outcome.verified,expectedVerified)
    const sent = events.filter(e=>e.phase==='dispatch')
    assert.equal(sent.length,expectedWrites)
    for (const [i,op] of sent.entries()) {
      const trace = events.filter(e=>e.id===op.id).map(e=>e.phase)
      assert.deepEqual(trace,['asked','allowed','released','dispatch','receipt',
        ...(i < expectedVerified ? ['verified'] : [])])
    }
    assert.equal(events.at(-1).status,outcome.status)
    if (file) {
      const saved = readFileSync(file.path,'utf8')
      assert.doesNotMatch(saved,privateData)
      assert.deepEqual(saved.trim().split('\n').map(row => JSON.parse(row).phase),events.map(e => e.phase))
    }
    assert.equal(selections,name === 'dual' ? 8 : 0)
    assert.equal(actual.actions,changes.length)
    const positive = name === 'complete' || name === 'dual' || name === 'subroles' || name === 'sidebar'
    if (name === 'sidebar') {
      assert.equal(actual.sidebar,'Expanded')
      assert.equal(events.find(e=>e.phase==='verified')?.verdict,'success')
    }
    if (filters.includes(name) || name === 'selection') {
      const table = name === 'selection'
      const ok = table || name === 'filter-hit'
      const reverted = name === 'filter-rollback'
      assert.equal(outcome.status,ok ? 'done' : reverted ? 'stale' : 'unverified')
      assert.equal(changed,reverted)
      assert.deepEqual(questions,ok ? ['action','action','done'] : reverted ? ['action','action'] : ['action'])
      assert.deepEqual(actual.members,name === 'filter-hit' ? [0] : name === 'filter-wrong' ? [1] : [0,1])
      if (table) assert.deepEqual(actual.selection,[0])
      assert.deepEqual(changes,[table ? 'Outline' : 'Caption',...(ok ? ['Reviewed'] : [])])
      assert.deepEqual(actual.states,table ? ['Outline active','Reviewed'] : ok ? ['Reviewed'] : [])
      if (ok || reverted) assert.equal(events.find(e=>e.phase==='verified')?.verdict,'success')
      else assert.equal(events.at(-1).verdict,'partial')
    } else if (positive) {
      assert.equal(outcome.status,'done')
      assert.deepEqual(questions,['action','action','action','done'])
      assert.deepEqual(actual.states,['Outline active','Reviewed'])
      assert.deepEqual(changes,['Outline','Reviewed','Caption'])
    } else {
      assert.notEqual(outcome.status,'done')
      if (name === 'denied') assert.equal(outcome.status,'denied')
      else if (name === 'stop') {
        assert.equal(outcome.status,'cancelled')
        assert.deepEqual(questions,['action','action'])
        assert.equal(events.filter(e=>e.phase === 'cancelled').length,1)
      }
      else if (name === 'noeffect' || name === 'wrong-text') assert.equal(outcome.status,'unverified')
      else {
        assert.equal(changed,true)
        assert.equal(outcome.status,'stale')
      }
      assert.deepEqual(actual.states,expectedVerified ? ['Outline active'] : [])
      assert.deepEqual(changes,name === 'denied' ? [] :
        [name === 'noeffect' ? 'Guides' : name === 'wrong-text' ? 'Caption' : 'Outline'])
    }
    assert.equal(actual.text,positive || filters.includes(name) ? fill.value :
      name === 'wrong-text' ? fill.value+'!' : name === 'edit' ? 'Already edited' : '')
    assert.equal(actual.sheet,name === 'intrude' ? 'Unexpected' : '')
    await kernel?.close()
    await session?.close()
    await expect('closed','close')
    assert.deepEqual(await exited,[0,null])
  } finally {
    await kernel?.close()
    await session?.close()
    file?.close()
    if (child.exitCode === null && child.signalCode === null) child.kill()
    await exited
  }
}
async function previousScenarios() {
  await scenario('dialog',[],0,0)
  await scenario('complete',[apply,review,fill],3,3)
  await scenario('sidebar',[sidebar,review,fill],3,3)
  await scenario('filter-hit',[filter,review],2,2)
  await scenario('filter-silent',[filter,review],1,0)
  await scenario('filter-wrong',[filter,review],1,0)
  await scenario('filter-rollback',[filter,review],1,1)
  await scenario('selection',[selectRow,review],2,2)
  await scenario('subroles',[apply,review,fill],3,3)
  await scenario('subrole-change',[apply,guides],1,1)
  if (host) await scenario('dual',[apply,review,fill],3,3)
  if (gui) await scenario('stop',[apply,review],1,1)
  await scenario('denied',[apply],0,0)
  await scenario('noeffect',[guides],1,0)
  await scenario('wrong-text',[fill],1,0)
  await scenario('replace',[apply,guides],1,1)
  await scenario('edit',[apply,fill],1,1)
  await scenario('intrude',[apply,guides],1,1)
}
try {
  build()
  await scenario('probe',[],0,0)
  if (p7) {
    const {cases}=await import('./p7-goals.mjs')
    for (const entry of ['sdk','gui']) {
      for (const [name,row] of Object.entries(cases)) {
        // Counterbalance the two phrasings in fresh processes.
        const forms = row.literal ? (entry==='sdk' ? [true,false] : [false,true]) : [false]
        for (const literal of forms) await scenario(name,null,null,null,{entry,literal})
      }
    }
  } else if (p6) {
    for (const entry of ['sdk','gui']) {
      for (const mode of entry==='sdk'?['off','serial','overlap']:['off','overlap','serial'])
        await scenario('complete',null,null,null,{entry,mode})
      for (const name of ['denied','deny-next','stop','edit','replace','intrude'])
        await scenario(name,null,null,null,{entry,mode:'overlap'})
    }
  } else await previousScenarios()
} catch (error) {
  if (!(error instanceof SessionBlocked)) throw error
  console.error('BLOCKED before launching the next test child. '+error.message)
  process.exitCode = 2
} finally { rmSync(dir,{recursive:true,force:true}) }
