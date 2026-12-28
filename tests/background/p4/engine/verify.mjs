// Headless game-engine control, a simulated window transport and real local
// SubViewport input. The only visual evidence is the board's CPU Image.
import assert from 'node:assert/strict'
import {execFileSync,spawn} from 'node:child_process'
import {randomUUID} from 'node:crypto'
import {once} from 'node:events'
import {copyFileSync,existsSync,mkdtempSync,readFileSync,realpathSync,renameSync,rmSync,writeFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {setTimeout as wait} from 'node:timers/promises'
import {journal} from '../../../../packages/core/bin/audit.mjs'

if (process.platform!=='darwin' || process.argv.length!==3 || process.argv[2]!=='--isolated')
  throw Error('Requires macOS and --isolated')
const {createCanvasKernel,openDesktop}=await import('../../../../packages/core/dist/desktop/index.js')
const app='/Applications/Godot.app'
execFileSync('/usr/bin/codesign',['--verify','--strict',app])
assert.equal(execFileSync('/usr/libexec/PlistBuddy',['-c','Print :CFBundleShortVersionString',
  join(app,'Contents/Info.plist')],{encoding:'utf8'}).trim(),'4.7.2')

function glyph(kind) {
  const pixels=new Uint8Array(16*16*4)
  for (let i=0;i<256;i++) {
    const k=20+(i*79+Math.floor(i/17)*31)%201
    pixels.set([[k,250-k,54,255],[200,k,245-k,255],[245-k,55,k,255]][kind],i*4)
  }
  return {width:16,height:16,pixels}
}

async function run(mode,status) {
  const dir=mkdtempSync(join(realpathSync(tmpdir()),'freedive-viewport-'))
  copyFileSync(join(import.meta.dirname,'Canvas.gd'),join(dir,'Canvas.gd'))
  writeFileSync(join(dir,'project.godot'),'config_version=5\n[application]\nconfig/name="Freedive canvas test"\n')
  const audit=journal(join(dir,'audit')),epoch=randomUUID()
  const child=spawn(join(app,'Contents/MacOS/Godot'),['--headless','--no-header','--audio-driver','Dummy',
    '--max-fps','60','--path',dir,'--quit-after','1200','--script','res://Canvas.gd','--',dir,mode,epoch],{
    cwd:dir,env:{PATH:'/usr/bin:/bin',HOME:dir,CFFIXED_USER_HOME:dir,TMPDIR:dir+'/',
      XDG_DATA_HOME:dir,XDG_CONFIG_HOME:dir,XDG_CACHE_HOME:dir,LANG:'en_US.UTF-8'},
    timeout:25000,stdio:['ignore','ignore','inherit'],
  })
  const exit=once(child,'exit'),pid=child.pid
  const alive=()=>pid>1 && child.exitCode===null && child.signalCode===null && !child.killed
  const window='1',title='Headless',width=224,height=144,goal='Open Inspector and verify Preview'
  const authorize=t=>alive() && t.pid===pid && t.window===window && t.title===title
  const approvals=[],events=[],reports=[]
  let turn=0,revision=0,seq=0,checks=0,attempts=0,atMs,ref,session,kernel,point,failure
  async function exchange(op,data={}) {
    assert.ok(alive())
    const path=join(dir,String(++turn))
    writeFileSync(path+'.next',JSON.stringify({op,pid,turn,ref,epoch,...data}))
    renameSync(path+'.next',path+'.cmd')
    if (op==='close') return
    for (let i=0; i<1000 && alive() && !existsSync(path+'.json'); i++) await wait(3)
    const row=JSON.parse(readFileSync(path+'.json'))
    assert.deepEqual([row.op,row.pid,row.turn,row.epoch],[op,pid,turn,epoch])
    if (op==='open') ref=row.ref
    assert.equal(row.ref,ref)
    return row
  }
  // SDK failures are intentionally mapped to safe outcomes. Surface any
  // broken fixture assertions separately, including in negative cases.
  const check=fn=>async (...args)=>{
    try { return await fn(...args) }
    catch (e) { failure??=e; throw e }
  }
  try {
    const {version,display}=await exchange('open')
    assert.deepEqual([version,display],['4.7.2-stable (official)','headless'])
    assert.match(ref,/^\d+$/)
    const request=check(async (c,signal)=>{
      assert.ok(!signal.aborted && c.pid===pid && alive())
      const ack={id:c.id,ok:true}
      if (c.op==='list') return {...ack,windows:[{window,title}]}
      assert.equal(c.window,window)
      if (c.op==='read') {
        assert.ok(c.observeCanvas && checks===seq && seq===revision)
        return {...ack,revision:++revision,panel:false,controls:[],canvas:{ref,width,height,foreground:false}}
      }
      assert.equal(c.op,'validateCanvas')
      assert.deepEqual([c.revision,c.ref,c.frameWidth,c.frameHeight],[revision,ref,width,height])
      assert.ok(revision===seq && ++checks===seq && performance.now()-atMs<=120)
      assert.ok(c.box.x>=24 && c.box.y>=52 && c.box.x+16<=112 && c.box.y+16<=116)
      assert.deepEqual(c.resultBox,{x:168,y:104,width:16,height:16})
      return {...ack,valid:true}
    })
    session=await openDesktop({pid,transport:{request,close(){}}})
    const area={x:156,y:92,width:40,height:40}
    kernel=createCanvasKernel({
      mode:'host',goal,session,window,epoch,authorize,scales:[1],timeoutMs:9000,
      button:{label:'Inspector',template:glyph(0),area:{x:24,y:52,width:88,height:64}},
      before:{label:'Idle',template:glyph(1),area},after:{label:'Preview',template:glyph(2),area},
      audit(e){audit.append(e);events.push(e)},onEffect:r=>reports.push(r.verdict),
      capture:check(async (target,signal)=>{
        assert.ok(authorize(target) && !signal.aborted && revision===seq+1)
        atMs=performance.now() // Conservative lower bound, before the engine samples.
        const row=await exchange('frame')
        assert.ok(!signal.aborted && row.seq===++seq && !('active' in row || 'x' in row || 'downs' in row))
        const pixels=Buffer.from(row.rgba,'base64')
        assert.equal(pixels.length,width*height*4)
        for (let i=0;i<pixels.length;i+=4) {
          const red=pixels[i]; pixels[i]=pixels[i+2]; pixels[i+2]=red
        }
        return {pid,window,epoch,seq,atMs,width,height,pixels,format:'bgra8'}
      }),
      approve:check(async (q,signal)=>{
        assert.ok(alive() && !signal.aborted && !approvals.includes(q.id))
        assert.equal(q.goal,goal)
        assert.equal(q.kind,approvals.length ? 'done':'action')
        if (q.kind==='action') {
          assert.equal(checks,2)
          assert.equal(q.label,'Canvas Inspector')
          point=/\((\d+), (\d+)\)/u.exec(q.detail).slice(1).map(Number)
          if (mode==='shift') await exchange('shift')
        }
        approvals.push(q.id)
        return {id:q.id,outcome:mode==='denied'?'rejected':'allowed-once'}
      }),
      press:check(async (c,signal)=>{
        assert.ok(!signal.aborted && alive() && ++attempts===1 && ['positive','ineffective'].includes(mode))
        assert.deepEqual([c.pid,c.window,c.epoch,c.width,c.height,c.seq,c.atMs],[pid,window,epoch,width,height,3,atMs])
        assert.deepEqual([c.id,c.x,c.y,checks],[approvals[0],...point,3])
        assert.equal(events.at(-1).phase,'dispatch')
        assert.ok(performance.now()-atMs<=120)
        const {id}=c
        const reply=await exchange('click',{id,seq,x:c.x,y:c.y})
        assert.deepEqual([reply.id,reply.seq],[id,seq])
        return {id,seq,delivered:true}
      }),
    })
    const start=performance.now()
    const r=await kernel.submit(goal)
    const elapsedMs=+(performance.now()-start).toFixed(2)
    if (failure) throw failure
    const {active,downs,ups}=await exchange('state')
    const verified=Number(mode==='positive'),clicks=Number(mode==='ineffective'||verified===1)
    assert.deepEqual([r.status,r.dispatched,r.receipts,r.verified],[status,clicks,clicks,verified])
    assert.deepEqual([attempts,downs,ups,active],[clicks,clicks,clicks,!!verified])
    assert.equal(seq,({positive:7,denied:2,shift:3,ineffective:8})[mode])
    assert.equal(checks,seq-Number(mode==='shift'))
    assert.deepEqual(reports,clicks?[verified?'success':'ineffective']:[])
    assert.equal(approvals.length,1+verified)
    for (const [i,id] of approvals.entries()) {
      const phases=['asked',mode==='denied'?'rejected':'allowed']
      if (!i && clicks) phases.push('released','dispatch','receipt')
      if (!i && verified) phases.push('verified')
      assert.deepEqual(events.filter(e=>e.id===id).map(e=>e.phase),phases)
    }
    const saved=readFileSync(audit.path,'utf8')
    assert.doesNotMatch(saved,/Inspector|Headless|Preview|Idle|rgba|pixels|"x"|"y"/)
    assert.ok(!saved.includes(epoch))
    assert.deepEqual(saved.trim().split('\n').map(s=>JSON.parse(s).phase),events.map(e=>e.phase))
    assert.equal(events.at(-1).status,status)
    console.log(JSON.stringify({mode,display,version,status,elapsedMs,frames:seq,checks,downs,ups,active,
      dispatched:r.dispatched,receipts:r.receipts,verified,approvals:approvals.length,reports}))
  } catch (error) {
    console.error('Headless canvas case failed',mode,events.map(e=>e.phase))
    throw error
  } finally {
    await kernel?.close()
    await session?.close()
    audit.close()
    if (alive()) await exchange('close')
    const stopped=await exit
    rmSync(dir,{recursive:true,force:true})
    assert.deepEqual(stopped,[0,null])
  }
}
for (const [mode,status] of Object.entries({positive:'done',denied:'denied',shift:'stale',ineffective:'unverified'}))
  await run(mode,status)
console.log('Godot headless canvas scenarios passed 4')
