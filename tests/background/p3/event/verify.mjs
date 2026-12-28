// Local-only regression with Godot's headless LineEdit and ItemList.
// This transport maps one approved insert to the fixture's internal input
// queue. It neither drives the graphical Project Manager nor sends OS keys.
import assert from 'node:assert/strict'
import {execFileSync,spawn} from 'node:child_process'
import {once} from 'node:events'
import {copyFileSync,existsSync,mkdtempSync,readFileSync,realpathSync,renameSync,rmSync,writeFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {setTimeout as wait} from 'node:timers/promises'
import {journal} from '../../../../packages/core/bin/audit.mjs'

if (process.platform!=='darwin' || process.argv.length!==3 || process.argv[2]!=='--isolated')
  throw Error('Requires macOS and --isolated')

const {createDesktopHost,openDesktop} = await import('../../../../packages/core/dist/desktop/index.js')
const bundle = '/Applications/Godot.app'
const bin = join(bundle,'Contents/MacOS/Godot')
execFileSync('/usr/bin/codesign',['--verify','--strict',bundle])
assert.equal(execFileSync('/usr/libexec/PlistBuddy',['-c','Print :CFBundleShortVersionString',
  join(bundle,'Contents/Info.plist')],{encoding:'utf8'}).trim(),'4.7.2')

const query = 'FD-QA-27'
const original = [query,'FD-OTHER-93']
const scenarios = [
  {mode:'set',status:'unverified',steps:['fill'],writes:1,verdicts:['partial']},
  {mode:'caret',status:'unverified',steps:['insert'],writes:1,verdicts:['partial']},
  {mode:'events',status:'done',steps:['insert','check','done'],writes:2,verdicts:['success','success']},
  {mode:'denied',status:'denied',steps:['insert'],writes:0,verdicts:[]},
  {mode:'missing',status:'blocked',steps:[],writes:0,verdicts:[]},
  {mode:'blur',status:'stale',steps:['insert'],writes:0,verdicts:[]},
  {mode:'rollback',status:'stale',steps:['insert','check'],writes:1,verdicts:['success']},
]

async function scenario({mode,status,steps,writes,verdicts}) {
  const dir = mkdtempSync(join(realpathSync(tmpdir()),'freedive-input-'))
  copyFileSync(join(import.meta.dirname,'Event.gd'),join(dir,'Event.gd'))
  writeFileSync(join(dir,'project.godot'),'config_version=5\n[application]\nconfig/name="Freedive input test"\n')
  const audit = journal(join(dir,'audit'))
  const child = spawn(bin,['--headless','--no-header','--audio-driver','Dummy','--max-fps','60',
    '--path',dir,'--quit-after','1200','--script','res://Event.gd','--',dir,mode],{
    cwd:dir,env:{PATH:'/usr/bin:/bin',HOME:dir,CFFIXED_USER_HOME:dir,TMPDIR:dir+'/',
      XDG_DATA_HOME:dir,XDG_CONFIG_HOME:dir,XDG_CACHE_HOME:dir,LANG:'en_US.UTF-8'},
    timeout:25000,stdio:['ignore','ignore','inherit'],
  })
  const exit = once(child,'exit')
  const alive = () => child.pid>1 && child.exitCode===null && child.signalCode===null && !child.killed
  let n = 0, session, host, prior, failure
  const approvals = [], events = [], reports = [], issues = [], sent = []
  async function exchange(command) {
    if (command) {
      assert.ok(alive())
      writeFileSync(join(dir,'next'),command)
      renameSync(join(dir,'next'),join(dir,++n+'.cmd'))
      if (command==='close') return
    }
    const path = join(dir,n+'.json')
    for (let i=0;i<800 && alive() && !existsSync(path);i++) await wait(8)
    const row = JSON.parse(readFileSync(path))
    assert.equal(row.revision,n)
    assert.equal(row.display,'headless')
    assert.equal(row.version,'4.7.2-stable (official)')
    return row
  }
  const goal = (mode==='set' ? 'Filter Projects by "FD-QA-27" in Filter Projects' :
    'Insert "FD-QA-27" into Filter Projects and filter Projects') + ', then check Reviewed'
  async function request(c,signal) {
    assert.ok(!signal.aborted && alive() && c.pid===child.pid)
    const ack = {id:c.id,ok:true}
    if (c.op==='list') return {...ack,windows:[{title:'Garden',window:'1'}]}
    assert.equal(c.window,'1')
    if (c.op==='read') {
      assert.equal(c.observeRegions,true)
      prior = await exchange('read')
      return {...ack,revision:prior.revision,panel:false,controls:[
        {ref:'draft',role:'text',label:'Filter Projects',enabled:true,value:prior.text,
          ...(prior.canInsert ? {canInsert:true} : {})},
        {ref:'check',role:'check',label:'Reviewed',enabled:true,checked:prior.checked},
      ],regions:[{ref:'list',role:'list',label:'Projects',items:prior.items,
        selected:[],selectionKnown:false,complete:true}]}
    }
    assert.equal(c.op,'write')
    assert.equal(c.revision,prior.revision)
    assert.deepEqual(c.regionRefs,['list'])
    assert.ok(sent.length<writes && approvals.length===sent.length+1)
    assert.equal(c.action,steps[sent.length])
    assert.equal(events.at(-1).id,approvals.at(-1).id)
    assert.equal(events.at(-1).phase,'dispatch')
    if (sent.length===0) {
      assert.deepEqual([c.ref,c.value,prior.text,prior.checked],['draft',query,'',false])
      assert.deepEqual(prior.items,original)
      if (c.action==='insert') assert.equal(prior.canInsert,true)
    } else {
      assert.deepEqual([c.ref,c.checked,prior.text,prior.checked],['check',true,query,false])
      assert.deepEqual(prior.items,[query])
      assert.equal(prior.signals,1)
      assert.equal(reports[0]?.verdict,'success')
    }
    prior = undefined
    sent.push(c.action)
    const receipt = await exchange(c.action)
    assert.equal(receipt.writes,sent.length)
    return {...ack,delivered:true}
  }
  try {
    const initial = await exchange()
    assert.deepEqual(initial.items,original)
    assert.deepEqual([initial.text,initial.checked,initial.signals,initial.writes,initial.canInsert],
      ['',false,0,0,mode!=='missing'])
    session = await openDesktop({pid:child.pid,transport:{
      async request(c,signal) {
        try { return await request(c,signal) }
        catch (error) { failure = error; throw error }
      },close(){},
    }})
    host = createDesktopHost({
      session,window:'1',timeoutMs:10000,
      authorize:t=>alive() && t.pid===child.pid && t.window==='1' && t.title==='Garden',
      audit:e=>{audit.append(e); events.push(e)},
      onEffect:e=>reports.push(e),onIssue:issue=>issues.push(issue),
      async approve(q,signal) {
        try {
          const step = steps[approvals.length]
          assert.ok(step && alive() && !signal.aborted && !approvals.some(a=>a.id===q.id))
          assert.equal(q.goal,goal)
          assert.equal(q.step,approvals.length+1)
          assert.equal(q.kind,step==='done' ? 'done' : 'action')
          if (step!=='done') {
            const label = step==='check' ? 'Check Reviewed' : (step==='insert' ? 'Insert ' : 'Fill ')+'Filter Projects'
            const suffix = step==='check' ? '' : ' ← "FD-QA-27" → list "Projects" filtered by input'
            assert.equal(q.label,label)
            assert.equal(q.detail,'PID '+child.pid+' · "Garden" [1] · '+label+suffix)
          }
          if (mode==='blur') {
            const lost = await exchange('blur')
            assert.deepEqual([lost.canInsert,lost.text,lost.writes],[false,'',0])
          }
          if (mode==='rollback' && step==='check') {
            assert.equal(reports[0]?.verdict,'success')
            const restored = await exchange('restore')
            assert.deepEqual(restored.items,original)
            assert.equal(restored.writes,1)
          }
          assert.ok(alive() && !signal.aborted)
          approvals.push({id:q.id,step})
          return {id:q.id,outcome:mode==='denied' ? 'rejected' : 'allowed-once'}
        } catch (error) {
          failure = error
          return {id:q.id,outcome:'rejected'}
        }
      },
    })
    const at = performance.now()
    const result = await host.submit(goal)
    const elapsedMs = +(performance.now()-at).toFixed(2)
    if (failure) throw failure
    const final = await exchange('read')
    const verified = verdicts.filter(v=>v==='success').length
    const edited = mode==='events' || mode==='rollback'
    assert.deepEqual([result.status,result.dispatched,result.receipts,result.verified],[status,writes,writes,verified])
    assert.deepEqual(sent,steps.slice(0,writes))
    assert.deepEqual(reports.map(r=>r.verdict),verdicts)
    assert.ok(reports.every(r=>r.reads>0))
    if (mode==='missing') assert.deepEqual(issues,['unavailable'])
    assert.deepEqual([final.text,final.checked,final.writes,final.signals,final.keyPairs],
      [writes ? query : '',mode==='events',writes,Number(edited),edited ? query.length : 0])
    assert.deepEqual(final.items,mode==='events' ? [query] : original)
    assert.deepEqual(approvals.map(a=>a.step),steps)
    assert.deepEqual(events.filter(e=>e.phase==='asked').map(e=>e.id),approvals.map(a=>a.id))
    assert.equal(events.filter(e=>e.phase==='dispatch').length,writes)
    for (const [i,{id}] of approvals.entries()) {
      const phases = ['asked',status==='denied' ? 'rejected' : 'allowed']
      if (i<writes) phases.push('released','dispatch','receipt')
      if (i<verified) phases.push('verified')
      assert.deepEqual(events.filter(e=>e.id===id).map(e=>e.phase),phases)
    }
    assert.equal(events.at(-1).status,status)
    const saved = readFileSync(audit.path,'utf8')
    assert.doesNotMatch(saved,/FD-|Filter Projects|Garden|Reviewed/)
    const records = saved.trim().split('\n').map(line=>JSON.parse(line))
    assert.deepEqual(records.map(e=>[e.phase,e.id,e.status]),events.map(e=>[e.phase,e.id,e.status]))
    console.log(JSON.stringify({mode,version:initial.version,display:initial.display,status,elapsedMs,
      writes:sent.length,verified,receipts:result.receipts,approvals:steps,issues,verdicts,
      events:events.map(e=>e.phase),signals:final.signals,keyPairs:final.keyPairs,
      rows:[initial.items.length,final.items.length],checked:final.checked}))
  } catch (error) {
    console.error('Godot input scenario failed',mode,issues,events.map(e=>e.phase))
    throw error
  } finally {
    await host?.close()
    await session?.close()
    audit.close()
    if (alive()) await exchange('close')
    const stopped = await exit
    rmSync(dir,{recursive:true,force:true})
    assert.deepEqual(stopped,[0,null])
  }
}
for (const item of scenarios) await scenario(item)
