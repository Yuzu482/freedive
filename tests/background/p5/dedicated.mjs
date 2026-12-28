// Explicit live test for a disposable, externally isolated Mac only. A signature,
// environment variables and a temporary HOME cannot prove desktop isolation.
// A trusted operator supplies and reviews the templates, never an agent.
import assert from 'node:assert/strict'
import {execFileSync,spawn} from 'node:child_process'
import {randomBytes} from 'node:crypto'
import {closeSync,constants,fstatSync,lstatSync,mkdirSync,mkdtempSync,openSync,readFileSync,realpathSync} from 'node:fs'
import {join,resolve} from 'node:path'
import {createInterface} from 'node:readline/promises'
import {journal} from '../../../packages/core/bin/audit.mjs'

const root=resolve(import.meta.dirname,'../../..')
const settings={
  blender:{binary:'/Applications/Blender.app/Contents/MacOS/Blender',bundle:'org.blenderfoundation.blender',
    labels:['Viewport Overlays','Grid visible','Grid hidden'],
    goal:'Hide viewport overlays once in the disposable factory scene'},
  zed:{binary:'/Applications/Zed.app/Contents/MacOS/zed',bundle:'dev.zed.Zed',
    labels:['Project Panel','Panel hidden','Panel visible'],
    goal:'Show the project panel once in the disposable empty project'},
}

function keys(o,names) {
  assert(o && typeof o==='object' && !Array.isArray(o))
  assert.deepEqual(Object.keys(o).sort(),names.sort())
}

async function profile(path,app,paired) {
  // A paired profile contains two whole windows. Require an owner-only
  // regular file, and validate the same descriptor we read.
  const file=openSync(path,constants.O_RDONLY|constants.O_NOFOLLOW|constants.O_NONBLOCK)
  let src
  try {
    const stat=fstatSync(file)
    assert(stat.isFile() && stat.size<=(paired ? 96*1024*1024 : 400000) &&
      stat.uid===process.getuid() && !(stat.mode & (paired ? 0o077 : 0o022)))
    src=JSON.parse(readFileSync(file,'utf8'))
  } finally { closeSync(file) }
  const changed=Object.hasOwn(src,'buttonAfter')
  keys(src,['app','button','before','after',...(changed?['buttonAfter']:[]),...(paired?['referenceFrames']:[])])
  assert.equal(src.app,app)
  const {labels}=settings[app]
  function decode(o,kind='field') {
    keys(o,kind==='field' ? ['width','height','bgra','area'] : ['width','height','bgra'])
    const {width,height,bgra}=o
    assert([width,height].every(n=>Number.isInteger(n) && n>=6 && n<=(kind==='window'?16384:128)))
    assert(width*height<=4096*2160 && typeof bgra==='string' && bgra.length===4*Math.ceil(4*width*height/3))
    const pixels=Buffer.from(bgra,'base64')
    assert(pixels.length===4*width*height && pixels.toString('base64')===bgra)
    return {width,height,pixels}
  }
  function field(key,i) {
    const template=decode(src[key])
    const {area}=src[key]
    keys(area,['x','y','width','height'])
    assert(area.width<=256 && area.height<=256 && area.x>=3 && area.y>=3)
    return {label:labels[i],template,area}
  }
  const data={button:field('button',0),before:field('before',1),after:field('after',2),scales:[1]}
  if (changed) data.buttonAfter=decode(src.buttonAfter,'face')
  const templates=[data.button.template,data.before.template,data.after.template,...(changed?[data.buttonAfter]:[])]
  assert.equal(new Set(templates.map(t=>t.pixels.toString('base64'))).size,templates.length)
  const {canvasPixels,referencePixels}=await import('../../../packages/core/dist/desktop/canvas-pixels.js')
  if (paired) {
    assert(changed)
    keys(src.referenceFrames,['before','after'])
    const before=decode(src.referenceFrames.before,'window'),after=decode(src.referenceFrames.after,'window')
    data.referenceFrames={before,after}
    const reader=referencePixels(data,data.buttonAfter,data.referenceFrames,true)
    try {
      // The external helper captures one pixel per point and excludes the
      // title bar and resize edges. Check the actual hits, not search areas.
      const {box,marker}=reader.projection
      for (const r of [box,marker]) assert(r.x>=8 && r.y>=44 &&
        r.x+r.width<=before.width-8 && r.y+r.height<=before.height-8)
      assert(box.x+box.width<marker.x || marker.x+marker.width<box.x ||
        box.y+box.height<marker.y || marker.y+marker.height<box.y)
      assert.equal(reader.observe(before,'before',()=>true)?.state,'before')
      assert.equal(reader.observe(after,'after',()=>true)?.state,'after')
    } finally { reader.close() }
  } else canvasPixels(data,data.buttonAfter).close()
  return data
}

function preflight() {
  assert.equal(process.env.FD_TEST_NETWORK,'isolated-no-internet')
  const check=(exe,args)=>JSON.parse(execFileSync(exe,args,{timeout:70000,stdio:['ignore','pipe','ignore']}))
  const gate=check(process.execPath,[join(import.meta.dirname,'apps.mjs'),'--preflight'])
  assert(gate.consoleOwner && gate.dedicatedDeclared && !gate.blockers.length && gate.apps.length===2)
  assert(gate.apps.every(a=>a.matches && a.signed && a.processPresent===false))
  const helper=name=>{
    const file=join(root,'.build/freedive-driver',name)
    const st=lstatSync(file)
    assert(realpathSync(file)===file && st.isFile() && st.uid===process.getuid() && !(st.mode&0o022))
    return file
  }
  const driver=helper('FreediveDriver'),peer=helper('FreediveWindow')
  const p=check(peer,['--check']), d=check(driver,['--check-session'])
  assert([p.ok,p.ax,p.screen,p.post,p.session,d.trusted].every(v=>v===true))
  assert(d.state==='available' && d.displayAsleep===false)
  return {driver,peer}
}

async function run(app,patterns,motion,paired) {
  assert(process.platform==='darwin' && process.stdin.isTTY && process.stderr.isTTY && process.getuid()!==0)
  const {createExternalCanvasKernel,openDesktop}=await import('../../../packages/core/dist/desktop/index.js')
  const {bundle,binary,goal,labels}=settings[app]
  const halt=new AbortController(), stop=()=>halt.abort()
  const tty=createInterface({input:process.stdin,output:process.stderr,historySize:0})
  tty.on('SIGINT',stop)
  tty.on('close',stop)
  for (const sig of ['SIGINT','SIGHUP','SIGTERM']) process.on(sig,stop)
  const challenge=()=>randomBytes(6).toString('hex')
  async function confirm(message,answer,signal=halt.signal) {
    const active=AbortSignal.any([signal,halt.signal,AbortSignal.timeout(120000)])
    try {
      const reply=await tty.question(message+'\nType '+answer+' exactly, anything else denies: ',{signal:active})
      return reply===answer && !active.aborted
    } catch { return false }
  }
  let child,session,kernel,file
  const alive=()=>child?.pid>1 && child.exitCode===null && child.signalCode===null && !child.killed
  try {
    assert(await confirm('Only on an independently verified dedicated, disposable Mac with no personal data or internet.\n'+
      'I have reviewed the templates, enabled permissions and approve launching one fresh '+app+' child for: '+goal,
      'LAUNCH '+app+' '+challenge()))
    const {driver,peer}=preflight()
    halt.signal.throwIfAborted()
    const dir=mkdtempSync('/private/tmp/freedive-dedicated-')
    const home=join(dir,'home'),project=join(home,'EmptyProject')
    mkdirSync(project,{mode:0o700,recursive:true})
    file=journal(join(dir,'audit'))
    console.error('Private audit:',file.path)
    const args=app==='blender' ? ['--factory-startup','--disable-autoexec','--offline-mode']
      : ['--user-data-dir',join(home,'zed-data'),project]
    child=spawn(binary,args,{stdio:'ignore',cwd:home,env:{HOME:home,CFFIXED_USER_HOME:home,
      TMPDIR:home,PATH:'/usr/bin:/bin:/usr/sbin:/sbin',LANG:'en_US.UTF-8'}})
    child.once('error',stop)
    child.once('exit',stop)
    assert(alive())
    const pid=child.pid
    assert(await confirm('Prepare just the new blank window, dismiss startup panels and leave it frontmost.\n'+
      'Use a separate console. Confirm '+labels[1]+' and no other work in this account.','READY '+challenge()))
    assert(alive())
    session=await openDesktop({pid,executable:driver})
    assert(session.pid===pid && session.windows.length===1)
    const [{window,title}]=session.windows
    const authorize=t=>alive() && !halt.signal.aborted && t.pid===pid && t.window===window && t.title===title
    const observed=await session.inspect(window,authorize)
    assert(!observed.panel && observed.controls.length===0)
    // A window number can only be supplied for the freshly launched PID.
    // The helper independently checks the owner, visibility and AX identity.
    let number
    const effects=[]
    if (paired) {
      const answer=await tty.question('Enter the current CGWindowID for PID '+pid+
        ' or AUTO for unique-window selection. Cancel if unsure.\n',
        {signal:AbortSignal.any([halt.signal,AbortSignal.timeout(120000)])})
      if (answer!=='AUTO') {
        assert(/^[1-9]\d{0,9}$/.test(answer) && Number(answer)<0xffffffff)
        number=Number(answer)
      }
      assert(authorize({pid,window,title}))
    }
    const events=[],approved=new Set()
    kernel=createExternalCanvasKernel({...patterns,session,window,authorize,goal,bundle,motion,scope:'isolated-front',
      ...(paired ? {adaptive:true,staged:'paired',number,onEffect:r=>effects.push(r)} : {}),
      executable:peer,disposable:true,dedicatedDesktop:true,invalidated:halt.signal,timeoutMs:300000,
      audit(e) { file.append(e); events.push(e) },
      async approve(q,signal) {
        const deny={id:q.id,outcome:'rejected'}
        const current=()=>alive() && !signal.aborted && !halt.signal.aborted &&
          events.at(-1)?.phase==='asked' && events.at(-1).id===q.id
        if (!current() || approved.has(q.id) || typeof q.id!=='string' || !/^[\w:.-]{1,160}$/.test(q.id)) return deny
        const action=q.kind==='action'
        if (action ? approved.size || q.label!=='Canvas '+labels[0] :
          q.kind!=='done' || approved.size!==1 || !events.some(e=>e.phase==='verified' && approved.has(e.id))) return deny
        const message=action ? 'Review this one click, its window, position and expected visible effect.\n'+JSON.stringify(q.detail)
          : 'Personally confirm the independent visible result: '+labels[2]
        if (!(await confirm(message,(action?'ALLOW ':'CONFIRM ')+q.id,signal)) || !current()) return deny
        approved.add(q.id)
        return {id:q.id,outcome:'allowed-once'}
      },
    })
    const {status,dispatched,receipts,verified}=await kernel.submit(goal)
    const [effect]=effects
    console.log(JSON.stringify({app,motion,status,dispatched,receipts,verified,phases:events.map(e=>e.phase),
      ...(paired ? {staged:'paired',effect} : {})}))
    if (status!=='done' || dispatched!==1 || receipts!==1 || verified!==1 || approved.size!==2 ||
        events.at(-1)?.phase!=='finished' || events.at(-1).verdict!=='success' ||
        paired && (effects.length!==1 || effect?.action!=='canvasPress' || effect.verdict!=='success' ||
          'failure' in effect || !Number.isInteger(effect.reads) || effect.reads<3 || effect.reads>7))
      process.exitCode=1
  } finally {
    stop()
    tty.close()
    await kernel?.close().catch(()=>{})
    await session?.close().catch(()=>{})
    if (alive()) child.kill('SIGTERM')
    file?.close()
    for (const sig of ['SIGINT','SIGHUP','SIGTERM']) process.off(sig,stop)
  }
}

try {
  const [mode,app,path]=process.argv.slice(2)
  const paired=mode==='--check-paired-profile'||mode==='--dedicated-paired'
  assert(process.argv.length===5 && (paired || ['--dedicated','--dedicated-motion','--check-profile'].includes(mode)) &&
    Object.hasOwn(settings,app))
  const patterns=await profile(path,app,paired)
  if (mode==='--check-profile'||mode==='--check-paired-profile')
    console.log(JSON.stringify({app,profile:'structurally-valid',launched:0,events:0}))
  else await run(app,patterns,paired || mode==='--dedicated-motion',paired)
} catch {
  console.error('Stopped. Check arguments, the trusted local profile, native helpers, isolation and operator confirmation.')
  process.exitCode=2
}
