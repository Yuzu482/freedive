// Opt-in integration with real headless Godot widgets. This is a fixture
// transport, not an AX client or an instance of the graphical Project Manager.
import assert from 'node:assert/strict'
import {spawn,execFileSync} from 'node:child_process'
import {once} from 'node:events'
import {copyFileSync,existsSync,mkdtempSync,readFileSync,realpathSync,renameSync,rmSync,writeFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {setTimeout as wait} from 'node:timers/promises'
import {createDesktopHost,createEffectLearning,openDesktop} from '../../../packages/core/dist/desktop/index.js'
import {journal} from '../../../packages/core/bin/audit.mjs'

assert.ok(process.platform==='darwin' && process.argv.length===3 && process.argv[2]==='--isolated')
const bundle = '/Applications/Godot.app'
execFileSync('/usr/bin/codesign',['--verify','--strict',bundle])
const bin = join(bundle,'Contents/MacOS/Godot')
const query = 'FD-QA-27'
const original = [query,'FD-OTHER-93']
const filter = {action:'fill',label:'Filter Projects',value:query,
  result:{role:'list',label:'Projects',test:'filter',value:query}}
const memory = createEffectLearning()
const expected = {
  plain:['done',1,1,'success'], denied:['denied',0,0], silent:['unverified',1,0,'partial'],
  signal:['done',2,2,'success'], delayed:['done',2,2,'success'], rollback:['unverified',1,0,'unknown'],
  wrong:['unverified',1,0,'partial'], 'approval-reset':['stale',1,1,'success'],
}

async function scenario(mode) {
  const dir = mkdtempSync(join(realpathSync(tmpdir()),'freedive-godot-'))
  copyFileSync(join(import.meta.dirname,'Effect.gd'),join(dir,'Effect.gd'))
  writeFileSync(join(dir,'project.godot'),'config_version=5\n[application]\nconfig/name="Freedive effect test"\n')
  const child = spawn(bin,['--headless','--no-header','--audio-driver','Dummy','--max-fps','60',
    '--path',dir,'--quit-after','1200','--script','res://Effect.gd','--',dir,mode],{
    cwd:dir,env:{PATH:'/usr/bin:/bin',HOME:dir,CFFIXED_USER_HOME:dir,TMPDIR:dir+'/',
      XDG_DATA_HOME:dir,XDG_CONFIG_HOME:dir,XDG_CACHE_HOME:dir,LANG:'en_US.UTF-8'},
    timeout:25000,stdio:['ignore','ignore','inherit'],
  })
  const exit = once(child,'exit')
  const alive = () => child.pid>1 && child.exitCode===null && child.signalCode===null && !child.killed
  const audit = journal(join(dir,'audit'))
  let n = 0, session, kernel, revision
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
    assert.equal(row.mode,'headless')
    assert.match(row.version,/^4\.7\.2\b/u)
    return row
  }
  try {
    const initial = await exchange()
    assert.deepEqual(initial.items,original)
    assert.equal(initial.text,'')
    const reports = [], approvals = [], events = []
    const [status,writes,verified,verdict] = expected[mode]
    const reset = mode === 'approval-reset'
    session = await openDesktop({pid:child.pid,transport:{
      async request(c) {
        assert.ok(alive() && c.pid===child.pid)
        const ack = {id:c.id,ok:true}
        if (c.op==='list') return {...ack,windows:[{title:'Garden',window:'1'}]}
        assert.equal(c.window,'1')
        if (c.op==='read') {
          const row = await exchange('read')
          revision = row.revision
          assert.equal(!!c.observeRegions,mode!=='plain')
          return {...ack,revision,panel:false,controls:[
            {ref:'draft',role:'text',label:filter.label,enabled:true,value:row.text},
            {ref:'check',role:'check',label:'Reviewed',enabled:true,checked:row.checked},
          ],...(c.observeRegions ? {regions:[{ref:'list',role:'list',label:'Projects',
            items:row.items,selected:[],selectionKnown:false,complete:true}]} : {})}
        }
        assert.equal(c.op,'write')
        assert.equal(c.revision,revision)
        revision = undefined
        assert.deepEqual(c.regionRefs,mode==='plain' ? undefined : ['list'])
        const step = approvals.length
        assert.ok(step>=1 && step<=writes && approvals.at(-1)==='action')
        if (step===1) assert.deepEqual([c.action,c.ref,c.value],['fill','draft',query])
        else assert.deepEqual([c.action,c.ref,c.checked],['check','check',true])
        const row = await exchange(c.action)
        assert.equal(row.writes,step)
        return {...ack,delivered:true}
      },close(){},
    }})
    kernel = createDesktopHost({
      session,window:'1',learning:memory,
      authorize:t=>alive() && t.pid===child.pid && t.window==='1' && t.title==='Garden',
      audit:e=>{audit.append(e);events.push(e)},onEffect:e=>reports.push(e),
      async approve(q,signal) {
        const action = q.step===1 ? 'Fill Filter Projects ← "FD-QA-27"' +
          (mode==='plain' ? '' : ' → list "Projects" filtered by input') : 'Check Reviewed'
        const ok = !signal.aborted && alive() && q.step===approvals.length+1 &&
          (q.kind==='action' ? q.step<=writes+Number(reset) && q.detail==='PID '+child.pid+' · "Garden" [1] · '+action :
            status==='done' && q.step===writes+1)
        approvals.push(q.kind)
        if (reset && ok && q.step===2) {
          const restored = await exchange('reset-list')
          assert.deepEqual(restored.items,original)
          assert.equal(restored.writes,1)
        }
        return {id:q.id,outcome:ok ? 'allowed-once' : 'rejected'}
      },
    })
    const at = performance.now()
    const result = await kernel.submit(mode==='plain' ? 'Type "FD-QA-27" into Filter Projects' :
      'Filter Projects by "FD-QA-27" in Filter Projects, then check Reviewed')
    const elapsedMs = +(performance.now()-at).toFixed(2)
    const final = await exchange('read')
    assert.deepEqual([result.status,result.dispatched,result.receipts,result.verified],[status,writes,writes,verified])
    assert.equal(reports[0]?.verdict,verdict)
    assert.equal(reports.length,writes)
    assert.deepEqual([final.text,final.checked,final.writes,final.signals],
      [writes ? query : '',writes===2,writes,Number(writes===2 || mode==='rollback' || reset)])
    assert.deepEqual(final.items,writes===2 ? [query] : mode==='wrong' ? [original[1]] : original)
    assert.deepEqual(approvals,[...Array(Math.max(1,writes)+Number(reset)).fill('action'),
      ...(status==='done' ? ['done'] : [])])
    assert.equal(events.filter(e=>e.phase==='dispatch').length,writes)
    assert.equal(events.filter(e=>e.phase==='allowed').length,mode==='denied' ? 0 : approvals.length)
    for (const [i,e] of events.filter(e=>e.phase==='dispatch').entries()) {
      assert.deepEqual(events.filter(x=>x.id===e.id).map(x=>x.phase),
        ['asked','allowed','released','dispatch','receipt',...(i<verified ? ['verified'] : [])])
    }
    const saved = readFileSync(audit.path,'utf8')
    assert.doesNotMatch(saved,/FD-|Filter Projects|Garden|Reviewed/)
    assert.deepEqual(saved.trim().split('\n').map(line=>JSON.parse(line).phase),events.map(e=>e.phase))
    assert.equal(events.at(-1).status,status)
    console.log(JSON.stringify({mode,version:initial.version,status,elapsedMs,writes,verified,receipts:result.receipts,
      approvals,reports,events:events.map(e=>e.phase),signals:final.signals,rows:final.items.length,
      checked:final.checked,history:memory.predict(filter)}))
  } finally {
    await kernel?.close()
    await session?.close()
    audit.close()
    if (alive()) await exchange('close')
    const stopped = await exit
    rmSync(dir,{recursive:true,force:true})
    assert.deepEqual(stopped,[0,null])
  }
}
for (const mode of Object.keys(expected)) await scenario(mode)
assert.deepEqual(memory.predict(filter),{success:2,partial:2,ineffective:0,support:4,consistent:false,prediction:'unknown'})
