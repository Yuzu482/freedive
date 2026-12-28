import assert from 'node:assert/strict'
import {spawn, spawnSync} from 'node:child_process'
import {once} from 'node:events'
import {randomUUID} from 'node:crypto'
import {join} from 'node:path'
import {createInterface} from 'node:readline'
import {test} from 'node:test'
import {createCoordinator} from '../../packages/core/gui/coordinator.mjs'
import {openDesktop} from '../../packages/core/dist/desktop/index.js'
import {createModel} from '../../packages/core/dist/models/index.js'
import {advancedGoal,practiceGoal} from '../../packages/core/bin/practice.mjs'

const host = join(import.meta.dirname,'../../packages/core/gui/host.mjs')
const args = ['--permission','--allow-fs-read='+join(import.meta.dirname,'../../packages/core'),
  host,'--driver',join(import.meta.dirname,'never-run')]
const submit = {type:'submit',goal:'Check Grid'}
const reply = (q,allow = true) => ({type:'decision',id:q.id,allow})
const count = e => [e.status,e.dispatched,e.receipts,e.verified]

// Exercise the public pipe as a native UI would. Node's permission model
// denies spawning a driver or accessing the home directory in this test.
test('practice works through a fragmented UTF-8 pipe with no NEXT, helper, key or network', async t => {
  const child = spawn(process.execPath,args,{timeout:6000,windowsHide:true})
  const closed = once(child,'close')
  t.after(() => { if (child.exitCode === null && !child.signalCode) child.kill() })
  const input = createInterface({input:child.stdout})[Symbol.asyncIterator]()
  const send = message => {
    const line = Buffer.from(JSON.stringify(message)+'\n')
    for (let i = 0; i < line.length; i += 5) child.stdin.write(line.subarray(i,i+5))
  }
  const next = async type => {
    const {value} = await input.next()
    const e = JSON.parse(value)
    assert.equal(e.type,type)
    return e
  }
  await next('ready')
  send({type:'practice'})
  await next('state')
  await next('state')
  const g = await next('bound')
  assert.equal(g.goal,practiceGoal)
  send({type:'submit',goal:g.goal,model:{provider:'openai',model:'ignored'},reviewer:{invalid:true},lookahead:'overlap'})
  await next('state')
  let prev
  for (const [index,detail] of [/勾选「网格」/,/勾选「标尺」/,/在「标题」中输入 "海风"/,/点击「预览」，核验「预览 已启用」已勾选/,/确认结束/].entries()) {
    const question = await next('approval')
    assert.equal(question.step,index+1)
    assert.equal(question.kind,index === 4 ? 'done' : 'action')
    assert.match(question.detail,detail)
    if (prev) send(reply(prev,false))
    send(reply(question))
    assert.equal((await next('withdraw')).id,question.id)
    if (question.kind === 'action') assert.match((await next('state')).message,/已回读核验/)
    prev = question
  }
  assert.deepEqual(count(await next('result')),['done',4,4,4])
  send({type:'quit'})
  assert.deepEqual(await closed,[0,null])
})

test('practice requires just one layout press, shows both proofs and refuses redundant mandatory presses',async t=>{
  const h = harness(t,{open:openDesktop})
  await h.send({type:'practice'})
  const goal = '必须点击「应用布局」并核验「网格」已勾选且「标尺」已勾选'
  h.answer(()=>false)
  await h.send({type:'submit',goal})
  assert.deepEqual(count(h.last('result')),['denied',0,0,0])
  assert.equal(h.last('approval').detail,'必须点击「应用布局」，核验「网格」已勾选且「标尺」已勾选')
  h.answer()
  await h.send({type:'submit',goal})
  assert.deepEqual(count(h.last('result')),['done',1,1,1])
  await h.send({type:'submit',goal})
  assert.deepEqual(count(h.last('result')),['blocked',0,0,0])
  assert.match(h.last('result').message,/核验条件已满足.*未点击/u)
  await h.send({type:'submit',goal:goal.slice(2)})
  assert.deepEqual(count(h.last('result')),['done',0,0,0])
  assert.match(h.last('result').message,/没有写入/u)
  assert.deepEqual(h.events.filter(e=>e.type==='approval').map(e=>e.kind),['action','action','done','done'])
  assert.deepEqual(h.ops,[])
})

test('goal practice infers the missing opener and preserves approval boundaries in Chinese',async t=>{
  const h=harness(t,{open:openDesktop})
  await h.send({type:'practice'})
  h.answer()
  await h.send({type:'submit',goal:'目标：注释已勾选'})
  assert.deepEqual(count(h.last('result')),['done',2,2,2])
  const asks=h.events.filter(e=>e.type==='approval')
  assert.deepEqual(asks.map(q=>q.kind),['action','action','done'])
  assert.match(asks[0].detail,/推断.*展开[\s\S]*点击「高级」.*核验/)
  assert.doesNotMatch(asks[0].detail,/PID|海风|注释/)
  assert.equal(asks[1].detail,'勾选「注释」')
  await h.send({type:'submit',goal:'目标：注释已勾选'})
  assert.deepEqual(count(h.last('result')),['done',0,0,0])
  await h.send({type:'submit',goal:'目标：注释未勾选'})
  assert.deepEqual(count(h.last('result')),['done',1,1,1])
  assert.deepEqual(h.ops,[])
})

test('practice shares one entrance across goals and resumes only the rejected edit',async t=>{
  const h=harness(t,{open:openDesktop})
  await h.send({type:'practice'})
  const command={type:'submit',goal:'目标：注释已勾选；在说明中输入“海风”'}
  h.answer(q=>!q.detail.includes('在「说明」中输入'))
  await h.send(command)
  assert.deepEqual(count(h.last('result')),['denied',2,2,2])
  h.answer()
  await h.send(command)
  assert.deepEqual(count(h.last('result')),['done',1,1,1])
  await h.send(command)
  assert.deepEqual(count(h.last('result')),['done',0,0,0])
  const prompts=h.events.filter(e=>e.type==='approval')
  assert.deepEqual(prompts.map(p=>p.kind),['action','action','action','action','done','done'])
  assert.equal(new Set(prompts.map(p=>p.id)).size,prompts.length)
  assert.match(prompts[0].detail,/推断.*展开[\s\S]*点击「高级」[\s\S]*等待 2 个后续控件/)
  assert.doesNotMatch(prompts[0].detail,/海风|PID/)
  assert.equal(prompts[1].detail,'勾选「注释」')
  assert.equal(prompts[2].detail,'在「说明」中输入 "海风"')
  assert.equal(prompts[3].detail,prompts[2].detail)
  assert.match(prompts.at(-1).detail,/没有写入/)
  assert.deepEqual(h.ops,[])
})

test('practice learns unlocks across submissions, suggests without writing and forgets on release',async t=>{
  const h=harness(t,{open:openDesktop})
  const field='目标：在边距中输入“12”'
  const run=async goal=>{
    await h.send({type:'submit',goal})
    return h.last('result')
  }
  await h.send({type:'practice'})
  h.answer()
  for (let i=0;i<2;i++) {
    assert.deepEqual(count(await run('勾选自定义')),['done',1,1,1])
    assert.deepEqual(count(await run('取消勾选自定义')),['done',1,1,1])
    const blocked=await run(field)
    assert.deepEqual(count(blocked),['blocked',0,0,0])
    assert.doesNotMatch(blocked.message,/12/)
    assert.doesNotMatch(blocked.message,/自定义/)
  }
  // Two edits alone also fit a timer. The comparison comes from
  // user-requested work in the same window, never a synthetic click.
  assert.deepEqual(count(await run('勾选标尺')),['done',1,1,1])
  assert.deepEqual(count(await run('取消勾选标尺')),['done',1,1,1])
  const matched=await run(field)
  assert.deepEqual(count(matched),['blocked',0,0,0])
  assert.match(matched.message,/2 次.*勾选.*自定义.*边距.*对照.*未添加操作/)
  assert.match(matched.message,/提案时的证据强度 100%/)
  assert.doesNotMatch(matched.message,/12/)
  const before=h.events.length
  assert.deepEqual(count(await run('目标：标尺已勾选；在边距中输入“12”；自定义已勾选')),['done',3,3,3])
  const asks=h.events.slice(before).filter(e=>e.type==='approval')
  assert.deepEqual(asks.map(q=>q.kind),['action','action','action','done'])
  assert.match(asks[0].detail,/勾选「自定义」[\s\S]*2 次观察.*提案时的证据强度 100%.*回读核验/)
  assert.doesNotMatch(asks[0].detail,/12|PID/)
  assert.equal(asks[1].detail,'勾选「标尺」')
  assert.equal(asks[2].detail,'在「边距」中输入 "12"')
  await h.send({type:'release'})
  await h.send({type:'practice'})
  const clean=await run(field)
  assert.deepEqual(count(clean),['blocked',0,0,0])
  assert.doesNotMatch(clean.message,/自定义|12/)
  assert.deepEqual(h.ops,[])
})

test('goal mode retires an old GUI question and announces the new route before asking again',async t=>{
  const h=harness(t)
  h.controls.splice(0,h.controls.length,
    {role:'button',ref:'open',label:'高级',enabled:true},
    {role:'check',ref:'state',label:'高级 已启用',enabled:false,checked:false})
  await h.bind()
  let old
  h.answer(q=>{
    if (!old) {
      old=q
      h.controls.unshift({role:'check',ref:'notes',label:'注释',enabled:true,checked:false})
    } else h.send(reply(old,false))
    return true
  })
  await h.send({type:'submit',goal:'目标：勾选注释'})
  assert.deepEqual(count(h.last('result')),['done',1,1,1])
  assert.deepEqual(h.writes().map(c=>c.ref),['notes'])
  const retired=h.events.findIndex(e=>e.type==='withdraw'&&e.id===old.id)
  const notice=h.events.findIndex(e=>e.type==='state'&&e.message.includes('入口已变化'))
  const current=h.events.findIndex(e=>e.type==='approval'&&e.id!==old.id)
  assert.ok(retired>=0 && notice>retired && current>notice)
  assert.equal(h.events[current].detail.split('\n')[0],'勾选「注释」')
  assert.deepEqual(h.audit.filter(e=>e.id===old.id).map(e=>e.phase),['asked','allowed','replanned'])
})

test('goal mode in the GUI learns per window grant and forgets on release',async t=>{
  const h=harness(t)
  const opener={role:'button',ref:'palette',label:'Palette',enabled:true}
  const proof={role:'check',ref:'on',label:'Palette active',checked:false,enabled:false}
  const reset=()=>{proof.checked=false;h.controls.splice(0,h.controls.length,opener,proof)}
  reset()
  h.onWrite=cmd=>{
    if (cmd.ref==='palette') {
      proof.checked=true
      h.controls.unshift({role:'check',ref:'notes',label:'Notes',checked:false,enabled:true})
    }
  }
  await h.bind()
  h.answer()
  await h.send({type:'submit',goal:'Click Palette then check Notes'})
  assert.deepEqual(count(h.last('result')),['done',2,2,2])
  const goal={type:'submit',goal:'Goal: Check Notes'}
  reset()
  await h.send(goal)
  assert.deepEqual(count(h.last('result')),['done',2,2,2])
  assert.ok(h.events.some(e=>e.type==='approval' && e.detail.includes('推断的展开步骤')))
  await h.send({type:'release'})
  reset()
  await h.bind()
  await h.send(goal)
  assert.deepEqual(count(h.last('result')),['blocked',0,0,0])
  assert.match(h.last('result').message,/没有找到可核验的入口/)
  assert.equal(h.writes().length,4)
  assert.doesNotMatch(JSON.stringify(h.audit),/Palette|Notes/)
})

test('advanced practice reveals controls after the button proof and approves each write separately',async t=>{
  const steps = [], snapshots = []
  const h = harness(t,{
    makeModel(){ throw Error('unexpected provider') },
    makeJournal(){ throw Error('unexpected journal') },
    open({pid,signal,transport,executable}) {
      assert.equal(executable,undefined)
      return openDesktop({pid,signal,transport:{
        async request(c,until) {
          const result = await transport.request(c,until)
          if (c.op==='write') steps.push([c.action,c.ref])
          if (c.op==='read') snapshots.push({writes:steps.length,controls:result.controls})
          return result
        },
        close:()=>transport.close(),
      }})
    },
  })
  await h.send({type:'practice'})
  h.answer()
  await h.send({type:'submit',goal:advancedGoal,model:{invalid:true},reviewer:{invalid:true}})
  assert.deepEqual(count(h.last('result')),['done',3,3,3])
  assert.deepEqual(steps,[['press','advanced'],['check','comments'],['fill','description']])
  const questions = h.events.filter(e=>e.type==='approval')
  assert.deepEqual(questions.map(q=>q.kind),['action','action','action','done'])
  assert.equal(new Set(questions.map(q=>q.id)).size,4)
  assert.match(questions[0].detail,/点击「高级」/)
  assert.match(questions[0].detail,/出现/)
  assert.match(questions[1].detail,/勾选「注释」/)
  assert.match(questions[2].detail,/在「说明」中输入 "海风"/)
  assert.doesNotMatch(JSON.stringify(questions.slice(0,2)),/海风/)
  assert.doesNotMatch(JSON.stringify(questions),/PID 42|练习文档/)
  const first = snapshots.find(s=>s.writes===1)
  assert.ok(first.controls.some(c=>c.ref==='expanded' && !c.enabled && c.checked))
  for (const s of [...snapshots.filter(s=>!s.writes),first])
    assert.ok(!s.controls.some(c=>c.ref==='comments' || c.ref==='description'))
  const last = snapshots.at(-1).controls
  assert.equal(last.find(c=>c.ref==='comments').checked,true)
  assert.equal(last.find(c=>c.ref==='description').value,'海风')
})

test('denial in advanced practice keeps verified progress and cannot transfer a previous approval',async t=>{
  const h = harness(t,{open:openDesktop})
  const submit = {type:'submit',goal:advancedGoal}
  await h.send({type:'practice'})
  h.answer(q=>q.step===1)
  await h.send(submit)
  assert.deepEqual(count(h.last('result')),['denied',1,1,1])
  const denied = h.last('approval')
  assert.match(denied.detail,/勾选「注释」/)
  const start = h.events.length
  h.answer(q=>{
    h.send(reply(denied))
    return q.step===1
  })
  await h.send(submit)
  assert.deepEqual(count(h.last('result')),['denied',1,1,1])
  const next = h.events.slice(start).filter(e=>e.type==='approval')
  assert.equal(next.length,2)
  assert.notEqual(next[0].id,denied.id)
  assert.match(next[0].detail,/勾选「注释」/)
  assert.match(next[1].detail,/说明/)
  h.answer()
  await h.send(submit)
  assert.deepEqual(count(h.last('result')),['done',1,1,1])
  await h.send({type:'practice'})
  await h.send({type:'submit',goal:'勾选注释'})
  assert.deepEqual(count(h.last('result')),['blocked',0,0,0])
})

test('GUI distinguishes absent controls from unstable identities without replaying the opener',async t=>{
  for (const mode of ['absent','unstable']) {
    const h = harness(t)
    h.controls.push({role:'button',ref:'advanced',label:'Advanced',enabled:true})
    h.onWrite=()=>{
      h.controls[0].checked=true
      if (mode==='unstable') {
        let reads=0
        h.beforeRead=()=>{
          if (++reads<2) return
          h.controls[3]={role:'check',ref:'note'+reads,label:'Notes',enabled:true,checked:false}
        }
      }
    }
    await h.bind()
    h.answer()
    await h.send({type:'submit',goal:'Click Advanced and verify Grid is checked, then check Notes'})
    const result = h.last('result')
    assert.notEqual(result.status,'done')
    assert.deepEqual(count(result).slice(1),[1,1,1])
    assert.match(result.message,mode==='absent' ? /未出现.*已停止.*不会重复点击/ : /不稳定.*已停止.*不会重复点击/)
    assert.deepEqual(h.writes().map(c=>c.ref),['advanced'])
    assert.deepEqual(h.events.filter(e=>e.type==='approval').map(e=>e.kind),['action'])
    assert.equal(h.audit.filter(e=>e.phase==='verified').length,1)
    assert.doesNotMatch(JSON.stringify(h.audit),/Advanced|Notes/)
  }
})

test('grouped indicators report partial counts without authorizing another write or logging labels',async t=>{
  const h=harness(t)
  h.controls.push({role:'button',ref:'layout',label:'Layout',enabled:true},
    {role:'check',ref:'rulers',label:'Rulers',enabled:false,checked:false})
  h.onWrite=()=>{ h.controls[0].checked=true }
  await h.bind()
  h.answer()
  await h.send({type:'submit',goal:'Must click Layout and verify Grid is checked and Rulers is checked'})
  assert.deepEqual(count(h.last('result')),['unverified',1,1,0])
  assert.match(h.last('result').message,/已满足 1\/2 项.*解除授权.*不会重试/)
  assert.equal(h.audit.find(e=>e.phase==='finished')?.verdict,'partial')
  assert.doesNotMatch(JSON.stringify(h.audit),/Layout|Rulers/)
  assert.ok(h.last('released'))
  assert.deepEqual(h.writes().map(c=>c.ref),['layout'])
})

test('malformed or oversized IPC closes the stream without leaking source data', () => {
  for (const input of ['bad-key\n',Buffer.from([0xff,0x0a]),'a'.repeat(65537)]) {
    const result = spawnSync(process.execPath,args,{timeout:4000,windowsHide:true,input,encoding:'utf8'})
    assert.equal(result.status,1)
    assert.equal(result.stdout.trim(),'{"type":"ready"}')
    assert.equal(result.stderr,'')
  }
  const end = spawnSync(process.execPath,args,{input:'{"type":"practice"}\n{"type":"decision","allow":true',
    timeout:4000,encoding:'utf8',windowsHide:true})
  assert.equal(end.status,0)
  assert.doesNotMatch(end.stdout,/allowed|dispatch/)
})

function harness(t, extras = {}) {
  const events = [], audit = [], ops = []
  const controls = [
    {role:'check',label:'Grid',ref:'private-ref',enabled:true,checked:false},
    {role:'text',label:'Title',ref:'other-ref',enabled:true,value:''},
  ]
  const fixture = {
    controls,events,audit,ops,
    windows:[{window:'1',title:'Private window'}],closed:0,
    last:type => events.findLast(e => e.type === type),
    writes:() => ops.filter(c => c.op === 'write'),
  }
  const app = createCoordinator({
    send(e) { events.push(e); fixture.onEvent?.(e) },
    driver:'fixed-by-host',
    makeJournal:() => ({
      append(e) { audit.push(e); if (e.phase === fixture.fail) throw Error('private-error') },
      close() { fixture.closed++ },
    }),
    open({pid,signal,executable}) {
      assert.equal(executable,'fixed-by-host')
      let revision = 0
      return openDesktop({pid,signal,transport:{
        async request(c) {
          ops.push(c)
          const ack = {id:c.id,ok:true}
          if (fixture.inactive) return {id:c.id,ok:false,error:'inactive'}
          if (c.op === 'list') return {...ack,windows:fixture.windows}
          if (c.op === 'read') {
            fixture.beforeRead?.()
            return {...ack,revision:++revision,controls:structuredClone(controls),panel:!!fixture.panel,
              ...(c.observeRegions && fixture.regions ? {regions:structuredClone(fixture.regions)} : {})}
          }
          if (c.op === 'write') {
            if (fixture.delay) await fixture.delay
            if (!fixture.ignored) {
              const control = controls.find(row=>row.ref===c.ref)
              if (c.action === 'fill') control.value = c.value
              else if (c.action === 'check') control.checked = c.checked
              fixture.onWrite?.(c)
            }
            return {...ack,delivered:true}
          }
          throw Error('unexpected-command')
        },
        close() {},
      }})
    },...extras,
  })
  fixture.send = app.receive
  fixture.list = async (pid = 77) => {
    await app.receive({type:'list',pid})
    const [entry] = fixture.last('windows').windows
    return {type:'bind',pid,window:entry.window}
  }
  fixture.bind = async () => { await app.receive(await fixture.list()); assert.equal(events.at(-1).type,'bound') }
  fixture.answer = (callback = () => true) => {
    fixture.onEvent = e => {
      if (e.type === 'approval') {
        const answer = callback(e)
        if (answer !== undefined) app.receive(reply(e,answer))
      }
    }
  }
  t.after(async () => {
    await app.close()
    assert.doesNotMatch(JSON.stringify(audit),/Private window|private-ref|Grid|Title|private-draft|private-key/)
    assert.doesNotMatch(JSON.stringify(events),/private-error|private-key|private-ref/)
  })
  return fixture
}

function orderHarness(t) {
  const h=harness(t,{makeModel:()=>{ throw Error('memory commands must be local') }})
  h.controls.push({role:'check',label:'Rulers',ref:'rulers',enabled:true,checked:false})
  h.connect=async (instance='42424242',pid=77)=>{
    await h.send({type:'list',pid,instance})
    const {window}=h.last('windows').windows[0]
    await h.send({type:'bind',pid,window})
    assert.equal(h.events.at(-1).type,'bound')
  }
  h.manage=async (goal=':memory on')=>{
    const count=h.ops.length
    await h.send({type:'submit',goal,model:{provider:'test'}})
    assert.equal(h.ops.length,count)
    return h.events.at(-1).status
  }
  h.run=async (learn=false,decide)=>{
    for (const row of h.controls) if (row.role==='check') row.checked=false
    const start=h.writes().length, at=h.events.length
    h.answer(q=>decide ? decide(q) : true)
    await h.send({type:'submit',goal:learn ? 'Check Rulers then check Grid' : 'Goals: Check Grid; Check Rulers'})
    const questions=h.events.slice(at).filter(e=>e.type==='approval')
    assert.equal(questions.slice(1).some(e=>'canCorrect' in e),false)
    return {status:h.last('result').status,correct:!!questions[0]?.canCorrect,refs:h.writes().slice(start).map(x=>x.ref)}
  }
  const first={status:'done',correct:false,refs:['rulers','private-ref']}
  h.normal={status:'done',correct:false,refs:['private-ref','rulers']}
  h.suggested={...first,correct:true}
  h.teach=async ()=>{
    assert.deepEqual(await h.run(true),first)
    assert.deepEqual(await h.run(true),first)
  }
  return h
}

test('P9 GUI explicit opt-in spans new grants of one process only, supports scoped and global erase',async t=>{
  const h=orderHarness(t)
  await h.connect()
  await h.teach()
  assert.equal(await h.manage(),'idle')
  assert.deepEqual(await h.run(),h.normal)
  await h.teach()
  for (const pair of [['42424243',77],['42424242',78]]) {
    await h.connect(...pair)
    assert.equal(await h.manage(),'idle')
    assert.deepEqual(await h.run(),h.normal)
  }
  await h.teach()
  await h.connect()
  assert.deepEqual(await h.run(),h.suggested)
  assert.equal(await h.manage(':forget'),'idle')
  assert.deepEqual(await h.run(),h.normal)
  await h.connect('42424242',78)
  assert.deepEqual(await h.run(),h.suggested)
  assert.equal(await h.manage(':forget-all'),'idle')
  assert.deepEqual(await h.run(),h.normal)
  await h.teach()
  assert.equal(await h.manage(':memory off'),'idle')
  await h.teach()
  assert.equal(await h.manage(),'idle')
  assert.deepEqual(await h.run(),h.normal)
  assert.equal(await h.manage(':memory on extra'),'blocked')
  const before = h.writes().length
  await h.send({type:'submit',goal:'Workflow: Check Grid → :forget-all'})
  assert.equal(h.events.at(-1).status,'blocked')
  assert.equal(h.writes().length,before)
  assert.doesNotMatch(JSON.stringify(h.audit),/4242424|Rulers|memory on/u)
})

test('P9 GUI corrects only an exact live hint rejection, never a grant or a normal refusal',async t=>{
  const h=orderHarness(t)
  await h.connect()
  await h.manage()
  await h.teach()
  const deny={status:'denied',correct:true,refs:[]}
  let old
  assert.deepEqual(await h.run(false,q=>{ old=q; return false }),deny)
  assert.match(old.detail,/顺序建议/u)
  assert.deepEqual(await h.run(false,q=>{
    void h.send({...reply(old,false),correction:'order'})
    void h.send({...reply(q,true),correction:'order'})
    void h.send({...reply(q,false),correction:'order',extra:true})
    return false
  }),deny)
  assert.equal(h.audit.some(row=>row.order==='correction'),false)
  assert.deepEqual(await h.run(false,q=>{ void h.send({...reply(q,false),correction:'order'}) }),deny)
  assert.deepEqual(await h.run(),h.normal)
  assert.deepEqual(h.audit.filter(row=>row.order).map(row=>[row.phase,row.order]),[
    ['asked','suggested'],['asked','suggested'],['asked','suggested'],['rejected','correction']])
})

test('P9 GUI unknown process birth does not share evidence and failed opt-in revokes access',async t=>{
  const h=orderHarness(t)
  await h.connect('')
  await h.manage()
  await h.teach()
  assert.deepEqual(await h.run(),h.suggested)
  await h.connect('')
  await h.manage()
  assert.deepEqual(await h.run(),h.normal)
  h.fail='order-enabled'
  assert.equal(await h.manage(),'error')
  assert.equal(h.last('released').type,'released')
})

async function resumeWindow(h,pid,continuation=h.last('released').continuation) {
  assert.ok(continuation)
  const before=h.writes().length
  await h.send({type:'list',pid,continuation})
  const {window}=h.last('windows').windows[0]
  await h.send({type:'bind',pid,window})
  assert.equal(h.events.at(-1).type,'bound')
  assert.equal(h.writes().length,before)
  return h.last('bound').nextGoal
}

test('P8 GUI issues a fresh choice and a draft, never a write or previous authority, on A → B → A',async t=>{
  const h=harness(t)
  await h.bind()
  h.answer()
  await h.send({type:'submit',goal:'跨窗：Check Grid → Type "left→right" into Title → Uncheck Grid'})
  assert.equal(h.closed,1)
  assert.equal(h.writes().length,1)
  assert.doesNotMatch(JSON.stringify(h.events),/left|right|Uncheck/)
  assert.match(h.last('released').message,/1\/3/)
  const old=h.last('approval')
  const goal=await resumeWindow(h,88)
  assert.equal(goal,'Type "left→right" into Title')
  h.answer(q=>{
    h.send(reply(old))
    assert.match(q.detail,/2\/3.*核验 1/)
    return true
  })
  await h.send({type:'submit',goal})
  assert.equal(h.closed,2)
  assert.equal(h.controls[1].value,'left→right')
  assert.match(h.last('released').message,/2\/3/)
  const last=await resumeWindow(h,77)
  assert.equal(last,'Uncheck Grid')
  h.answer()
  await h.send({type:'submit',goal:last})
  assert.deepEqual(count(h.last('result')),['done',1,1,1])
  assert.match(h.last('result').message,/3\/3.*累计核验 3/)
  assert.equal(h.controls[0].checked,false)
  const verified=h.audit.filter(e=>e.phase==='verified')
  assert.deepEqual(verified.map(e=>e.stage),[1,2,3])
  assert.ok(verified[0].taskId)
  assert.equal(new Set(verified.map(e=>e.taskId)).size,1)
  assert.doesNotMatch(JSON.stringify(h.audit),/left|right|Uncheck|continuation/)
  assert.equal(new Set(h.events.filter(e=>e.type==='approval').map(e=>e.id)).size,6)
})

for (const kind of ['release','stop','reuse','practice','edit','rejected','failure','audit','panel','closed-during-handoff']) {
  test('P8 GUI no stale continuation on '+kind,async t=>{
    const h=harness(t)
    await h.bind()
    h.answer(()=>kind!=='rejected')
    if (kind==='failure') h.ignored=true
    if (kind==='audit') h.fail='closed'
    if (kind==='closed-during-handoff') {
      const save=h.audit.push.bind(h.audit)
      h.audit.push=e=>{ if(e.phase==='closed') h.send({type:'release'}); return save(e) }
    }
    if (kind==='panel') h.answer(()=>{h.panel=true})
    await h.send({type:'submit',goal:'Workflow: Check Grid → Type "private-draft" into Title → Uncheck Grid'})
    if (['rejected','failure','audit','panel','closed-during-handoff'].includes(kind)) {
      assert.ok(!h.last('released')?.continuation)
      if (kind==='panel') {
        assert.equal(h.last('result').status,'stale')
        assert.equal(h.last('withdraw').id,h.last('approval').id)
        assert.equal(h.writes().length,0)
      }
      return
    }
    const {continuation}=h.last('released')
    assert.ok(continuation)
    if (kind==='reuse'||kind==='edit') {
      await resumeWindow(h,88)
      if (kind==='edit') {
        await h.send({type:'submit',goal:'Check Grid'})
        assert.deepEqual(count(h.last('result')),['done',0,0,0])
        assert.doesNotMatch(h.last('result').message,/跨窗/)
        return
      }
    } else if (kind!=='practice') await h.send({type:kind})
    const before=h.ops.length
    await h.send({type:kind==='practice'?'practice':'list',pid:88,continuation})
    assert.equal(h.ops.length,before)
    assert.equal(h.last('state').status,'error')
    assert.equal(h.writes().length,1)
  })
}

test('P8 malformed stage boundaries never start an otherwise valid prefix',async t=>{
  const h=harness(t)
  await h.bind()
  h.answer()
  for (const input of ['Check Grid','Check Grid →','Check Grid → → Uncheck Grid',
    'Check Grid → Type “private-draft into Title',Array(17).fill('Check Grid').join(' → ')]) {
    await h.send({type:'submit',goal:'跨窗：'+input})
    assert.equal(h.last('state').status,'blocked')
  }
  assert.equal(h.last('approval'),undefined)
  assert.equal(h.writes().length,0)
})

test('P8 practice resets its controls between grants and never resolves a provider',async t=>{
  const h=harness(t,{open:openDesktop,makeModel:()=>assert.fail('no model in practice')})
  await h.send({type:'practice'})
  h.answer()
  await h.send({type:'submit',goal:'跨窗：勾选网格 → 勾选标尺',model:{}})
  const {continuation}=h.last('released')
  assert.ok(continuation)
  await h.send({type:'practice',continuation})
  assert.equal(h.last('bound').nextGoal,'勾选标尺')
  assert.equal(h.last('approval').kind,'done')
  await h.send({type:'submit',goal:h.last('bound').nextGoal,model:{}})
  assert.deepEqual(count(h.last('result')),['done',1,1,1])
  assert.match(h.last('result').message,/2\/2.*累计核验 2/)
  assert.equal(h.audit.length,0)
  assert.equal(h.ops.length,0)
})

test('the practice document accepts equivalent goals and preserves the first draft',async t=>{
  const h=harness(t,{open:openDesktop,makeModel(){throw Error('no model in practice')}})
  await h.send({type:'practice'})
  h.answer()
  await h.send({type:'submit',goal:'我想显示网格和标尺，再把标题设为“海风”'})
  assert.deepEqual(count(h.last('result')),['done',3,3,3])
  assert.deepEqual(h.events.filter(e=>e.type==='approval' && e.kind==='action').map(e=>e.detail),
    ['勾选「网格」','勾选「标尺」','在「标题」中输入 "海风"'])
  await h.send({type:'submit',goal:'Turn on the grid and rulers, then set the title to "海风"'})
  assert.deepEqual(count(h.last('result')),['done',0,0,0])
  await h.send({type:'submit',goal:'把标题改成“新草稿”'})
  assert.deepEqual(count(h.last('result')),['blocked',0,0,0])
  assert.match(h.last('result').message,/保留原值/)
  await h.send({type:'submit',goal:'我想打开分页符'})
  assert.deepEqual(count(h.last('result')),['blocked',0,0,0])
  assert.match(h.last('result').message,/没有找到对应控件/)
})

test('local clarification needs a fresh, exact request and never signs a duplicate name',async t=>{
  const h=harness(t)
  h.controls.push({role:'check',label:'显示网格',ref:'extra',enabled:true,checked:false})
  await h.bind()
  h.answer()
  await h.send({type:'submit',goal:'我想打开网格'})
  assert.deepEqual(count(h.last('result')),['blocked',0,0,0])
  assert.match(h.last('result').message,/引号.*「Grid」.*「显示网格」/)
  assert.equal(h.last('approval'),undefined)
  h.controls.reverse()
  await h.send({type:'submit',goal:'勾选「Grid」'})
  assert.deepEqual(count(h.last('result')),['done',1,1,1])
  assert.deepEqual(h.writes().map(c=>c.ref),['private-ref'])
  h.controls[0].label='Grid'
  await h.send({type:'submit',goal:'取消勾选「Grid」'})
  assert.deepEqual(count(h.last('result')),['blocked',0,0,0])
  assert.match(h.last('result').message,/同名.*唯一/)
  assert.equal(h.writes().length,1)
  assert.doesNotMatch(JSON.stringify(h.audit),/显示网格|同名|候选/)
})

test('separate grants for titles and controls reject old catalog, wrong PID and duplicate titles',async t => {
  const h = harness(t)
  await h.send(submit)
  assert.equal(h.ops.length,0)
  const old = await h.list()
  assert.deepEqual(h.ops.map(c=>c.op),['list'])
  const fresh = await h.list()
  assert.notEqual(fresh.window,old.window)
  await h.send(old)
  assert.equal(h.last('state').status,'error')
  await h.send({...await h.list(),pid:78})
  h.windows.push({window:'2',title:'ＰＲＩＶＡＴＥ  WINDOW '})
  await h.send(await h.list())
  assert.match(h.last('state').message,/同名/)
  assert.ok(h.ops.every(c=>c.op === 'list'))
  assert.equal(h.closed,4)
})

test('stop withdraws approval immediately and replay cannot grant another step',async t => {
  const h = harness(t)
  await h.bind()
  const ask = Promise.withResolvers()
  h.answer(q => { ask.resolve(q) })
  const first = h.send(submit)
  const old = await ask.promise
  h.send({type:'stop'})
  assert.equal(h.last('withdraw').id,old.id)
  await first
  assert.deepEqual(count(h.last('result')),['cancelled',0,0,0])
  h.answer(q => {
    h.send(reply(old)); h.send(reply(q,'true')); h.send({...reply(q),extra:true})
    return false
  })
  await h.send(submit)
  assert.deepEqual(count(h.last('result')),['denied',0,0,0])
  assert.equal(h.writes().length,0)
  assert.equal(h.audit.filter(e=>e.phase === 'cancelled').length,1)
  assert.equal(h.audit.filter(e=>e.phase === 'rejected').length,1)
})

test('application change aborts the old prompt and drains the prior session first', async t => {
  const h = harness(t)
  await h.bind()
  const ask = Promise.withResolvers()
  h.answer(q => { ask.resolve(q) })
  const first = h.send(submit)
  const old = await ask.promise
  await h.list(78)
  await first
  h.send(reply(old))
  assert.equal(h.last('withdraw').id,old.id)
  assert.equal(h.last('windows').pid,78)
  assert.equal(h.writes().length,0)
  assert.equal(h.closed,1)
  assert.ok(!h.last('result'))
})

test('a changed control or a panel during a live question prevents dispatch',async t => {
  for (const change of [h => { h.controls[0].ref = 'new-ref' }, h => { h.panel = true }]) {
    const h = harness(t)
    await h.bind()
    h.answer(() => { change(h); return true })
    await h.send(submit)
    assert.equal(h.last('result').status,'stale')
    assert.equal(h.writes().length,0)
  }
})

test('a missing audit write or unverified effect releases the grant and never retries',async t => {
  for (const mode of ['audit','ignored']) {
    const h = harness(t)
    await h.bind()
    h.answer()
    if (mode === 'audit') h.fail = 'dispatch'
    else h.ignored = true
    await h.send(submit)
    assert.deepEqual(count(h.last('result')),mode === 'audit' ? ['audit-error',0,0,0] : ['unverified',1,1,0])
    assert.equal(h.closed,1)
    await h.send(submit)
    assert.equal(h.last('state').status,'blocked')
    assert.equal(h.writes().length,mode === 'audit' ? 0 : 1)
  }
})

test('release during a delivered write waits for receipt, flags uncertainty and prevents repetition',async t => {
  const h = harness(t)
  await h.bind()
  const delay = Promise.withResolvers()
  h.delay = delay.promise
  h.answer()
  const task = h.send(submit)
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(h.writes().length,1)
  const releasing = h.send({type:'release'})
  assert.equal(h.closed,0)
  delay.resolve()
  await Promise.all([task,releasing])
  assert.equal(h.closed,1)
  assert.match(h.last('released').message,/未核验/)
  assert.equal(h.audit.find(e=>e.phase === 'finished').receipts,1)
  assert.equal(h.writes().length,1)
})

test('invalid configuration stays local and never silently falls back to the default executor',async t => {
  const h = harness(t)
  await h.bind()
  for (const model of [
    {provider:'deepseek',model:'sample'},
    {provider:'openai',model:'sample',apiKey:'private-key',baseURL:'https://invalid.test'},
    {provider:'compatible',model:'sample',baseURL:'http://example.invalid',apiKey:'private-key'},
    {provider:'ollama',model:'sample',fetch:'override'},
  ]) {
    await h.send({...submit,model})
    assert.equal(h.last('state').status,'error')
  }
  assert.equal(h.ops.length,2)
  assert.equal(h.writes().length,0)
})

test('both configured slots use the SDK stream parser, with public labels only and a real approval trail',async t => {
  const payloads = []
  const h = harness(t,{makeModel:config => createModel({...config,fetch:async (url,request) => {
    const {model} = JSON.parse(request.body)
    payloads.push({url,model,body:request.body})
    const content = payloads.length <= 2 ? '1:1' : 'done'
    if (model === 'local') return new Response(JSON.stringify({model,done:true,done_reason:'stop',
      message:{role:'assistant',content}})+'\n',{headers:{'content-type':'application/x-ndjson'}})
    const data = {choices:[{index:0,finish_reason:'stop',delta:{content}}]}
    return new Response('data: '+JSON.stringify(data)+'\n\ndata: [DONE]\n\n',{headers:{'content-type':'text/event-stream'}})
  }})})
  await h.bind()
  h.answer()
  await h.send({type:'submit',goal:'Type "private-draft" into Title',
    model:{provider:'ollama',model:'local'},reviewer:{provider:'deepseek',model:'review',apiKey:'private-key'}})
  assert.deepEqual(count(h.last('result')),['done',1,1,1])
  assert.equal(h.controls[1].value,'private-draft')
  assert.deepEqual(payloads.map(p=>p.model).sort(),['local','local','review','review'])
  assert.doesNotMatch(JSON.stringify(payloads),/Private window|private-draft|private-key|Grid|private-ref/)
  assert.equal(h.events.find(e=>e.kind === 'action').detail,'在「Title」中输入 "private-draft"\nPID 77 · "Private window" [1]')
  const id = h.events.find(e=>e.kind === 'action').id
  assert.deepEqual(h.audit.filter(e=>e.id === id).map(e=>e.phase),
    ['asked','allowed','released','dispatch','receipt','verified'])
})

const twoChecks = {type:'submit',goal:'打开行号和自动换行',
  model:{provider:'ollama',model:'executor'},reviewer:{provider:'ollama',model:'reviewer'}}

test('GUI rejects an invalid planning mode, a second provider or a missing executor before reading',async t => {
  const h=harness(t)
  await h.bind()
  for (const lookahead of ['auto',true,null,{mode:'overlap',model:twoChecks.model}]) {
    await h.send({...twoChecks,lookahead})
    assert.equal(h.last('state').status,'error')
  }
  await h.send({...twoChecks,lookahead:'overlap',model:null})
  assert.equal(h.last('state').status,'error')
  assert.deepEqual(h.ops.map(c=>c.op),['list','read'])
  assert.equal(h.last('approval'),undefined)
})

// Hold the end of one advisory response, never the current vote. A complete
// record in a still-open stream cannot approve a second operation.
async function planningWindow(t,{veto=false}={}) {
  const gate=Promise.withResolvers(), models=[], requests=[], reviews=[]
  const h=harness(t,{makeModel:({model})=>{
    models.push(model)
    return async function* (request,signal) {
      const calls=model==='reviewer' ? reviews : requests
      calls.push({request,signal})
      if (veto && calls===reviews && calls.length===2) { yield 'blocked'; return }
      yield request.choices.length ? '1:1\n' : 'done'
      if (calls===requests && calls.length===2 && !request.history.length) await gate.promise
    }
  }})
  h.controls[0].label='行号'
  h.controls[1].value='private-draft'
  h.controls.push({role:'check',label:'自动换行',ref:'private-wrap',enabled:true,checked:false})
  h.onWrite=()=>h.controls.reverse()
  await h.bind()
  h.answer()
  return {h,gate,models,requests,reviews}
}

for (const mode of ['off','serial','overlap']) {
  test('GUI plans with the executor only and requires fresh approval after readback, mode '+mode,async t=>{
    const {h,gate,models,requests,reviews}=await planningWindow(t)
    const job=h.send(mode==='off' ? twoChecks : {...twoChecks,lookahead:mode})
    try {
      await new Promise(resolve=>setImmediate(resolve))
      assert.deepEqual(models,['executor','reviewer'])
      if (mode!=='off') {
        assert.equal(requests.length,2)
        assert.equal(reviews.length,1)
        assert.deepEqual(requests[1].request.history,[])
        assert.deepEqual(requests[1].request.choices,['Check 自动换行'])
        assert.equal(h.events.filter(e=>e.type==='approval').length,1)
        assert.deepEqual(h.writes().map(op=>op.ref),mode==='serial' ? [] : ['private-ref'])
        assert.equal(h.controls.find(c=>c.label==='行号').checked,mode==='overlap')
        assert.equal(h.controls.find(c=>c.label==='自动换行').checked,false)
      }
    } finally { gate.resolve() }
    await job
    assert.deepEqual(count(h.last('result')),['done',2,2,2])
    assert.equal(requests.length,mode==='off'?3:4)
    assert.equal(reviews.length,3)
    assert.doesNotMatch(JSON.stringify([requests,reviews]),/Private window|private-ref|private-wrap|private-draft|Title/)
    const prompts=h.events.filter(e=>e.type==='approval')
    assert.deepEqual(prompts.map(q=>q.kind),['action','action','done'])
    assert.equal(new Set(prompts.map(q=>q.id)).size,3)
    assert.deepEqual(h.writes().map(op=>op.ref),['private-ref','private-wrap'])
    for(const q of prompts.slice(0,2)) assert.deepEqual(h.audit.filter(e=>e.id===q.id).map(e=>e.phase),
      ['asked','allowed','released','dispatch','receipt','verified'])
    assert.ok(h.audit.findIndex(e=>e.phase==='verified')<h.audit.findIndex(e=>e.id===prompts[1].id))
  })
}

test('GUI stop aborts the plan after the first verified edit and ignores the late stream',async t=>{
  const {h,gate,requests}=await planningWindow(t)
  const job=h.send({...twoChecks,lookahead:'overlap'})
  try {
    await new Promise(resolve=>setImmediate(resolve))
    assert.equal(h.audit.filter(e=>e.phase==='verified').length,1)
    h.send({type:'stop'})
    assert.equal(requests[1].signal.aborted,true)
  } finally { gate.resolve() }
  await job
  assert.deepEqual(count(h.last('result')),['cancelled',1,1,1])
  assert.deepEqual(h.writes().map(op=>op.ref),['private-ref'])
  assert.equal(h.events.filter(e=>e.type==='approval').length,1)
})

test('GUI reviewer can veto the freshly observed successor despite a matching earlier suggestion',async t=>{
  const {h,gate,reviews}=await planningWindow(t,{veto:true})
  gate.resolve()
  await h.send({...twoChecks,lookahead:'overlap'})
  assert.equal(reviews.length,2)
  assert.deepEqual(count(h.last('result')),['blocked',1,1,1])
  assert.deepEqual(h.writes().map(op=>op.ref),['private-ref'])
})

test('a delayed reviewer veto withdraws the question and cannot be overruled by the UI',async t => {
  const review = Promise.withResolvers()
  const h = harness(t,{makeModel:() => () => review.promise})
  await h.bind()
  const ask = Promise.withResolvers()
  h.answer(q => { ask.resolve(q) })
  const task = h.send({...submit,reviewer:{provider:'ollama',model:'local'}})
  const q = await ask.promise
  review.resolve('blocked')
  await task
  h.send(reply(q))
  assert.equal(h.last('withdraw').id,q.id)
  assert.equal(h.writes().length,0)
  assert.equal(h.last('result').status,'blocked')
})

test('quitting at the first question revokes the grant and drains its audit before the pipe closes',async t => {
  const h = harness(t)
  await h.bind()
  const ask = Promise.withResolvers()
  h.answer(q => { ask.resolve(q) })
  const pending = h.send(submit)
  const q = await ask.promise
  const end = h.send({type:'quit'})
  h.send(reply(q))
  await Promise.all([pending,end])
  assert.deepEqual(h.audit.slice(-3).map(e=>e.phase),['cancelled','finished','closed'])
  assert.equal(h.writes().length,0)
  assert.equal(h.closed,1)
  await h.send({type:'list',pid:98})
  assert.equal(h.ops.filter(c=>c.op === 'list').length,1)
})

test('grants fail closed on a modal or missing catalog audit and never expose field values',async t => {
  const h = harness(t)
  h.fail = 'catalog-allowed'
  await h.send({type:'list',pid:77})
  assert.equal(h.ops.length,0)
  assert.equal(h.last('state').status,'error')
  h.fail = null
  h.panel = true
  h.controls[1].value = 'private contents'
  await h.send(await h.list())
  assert.match(h.last('state').message,/弹层/)
  assert.equal(h.closed,2)
  assert.equal(h.last('bound'),undefined)
  assert.doesNotMatch(JSON.stringify(h.events),/private contents/)
})

test('completion needs a fresh decision and a final independent observation even when initially satisfied',async t => {
  const h = harness(t)
  h.controls[0].checked = true
  await h.bind()
  h.answer(() => { h.controls[0].checked = false; return true })
  await h.send(submit)
  assert.equal(h.last('approval').kind,'done')
  assert.notEqual(h.last('result').status,'done')
  assert.equal(h.writes().length,0)
  h.answer()
  await h.send(submit)
  assert.deepEqual(count(h.last('result')),['done',1,1,1])
  assert.equal(h.writes().length,1)
})

test('stop arriving in the same input burst as submit prevents any new observation', async t => {
  const h = harness(t)
  await h.bind()
  const pending = h.send(submit)
  h.send({type:'stop'})
  await pending
  assert.deepEqual(count(h.last('result')),['cancelled',0,0,0])
  assert.deepEqual(h.ops.map(c=>c.op),['list','read'])
  assert.equal(h.last('approval'),undefined)
})

test('Chinese filters show the exact proof to the user and a partial result releases the window',async t => {
  for (const updates of [false,true]) {
    const h = harness(t)
    const list = {ref:'private-list',role:'list',label:'记录',complete:true,selectionKnown:false,
      items:['private-draft','other-item'],selected:[]}
    h.regions = [list]
    h.onWrite = c => {
      if (updates && c.action==='fill') list.items=['private-draft']
    }
    await h.bind()
    h.answer()
    await h.send({type:'submit',goal:'在「Title」中输入“private-draft”并筛选「记录」，然后勾选 Grid'})
    const prompts = h.events.filter(e=>e.type==='approval')
    assert.match(prompts[0].detail,/在「Title」中输入 "private-draft"，核验列表「记录」已按输入值筛选/u)
    assert.deepEqual(prompts.map(p=>p.kind),updates ? ['action','action','done'] : ['action'])
    assert.deepEqual(h.writes().map(w=>w.regionRefs),updates ? [['private-list'],['private-list']] : [['private-list']])
    const outcome = h.last('result')
    assert.deepEqual(count(outcome),updates ? ['done',2,2,2] : ['unverified',1,1,0])
    assert.equal(h.controls[0].checked,updates)
    if (!updates) {
      assert.match(outcome.message,/仅部分生效.*不会重试/u)
      assert.ok(h.last('released'))
      assert.equal(h.audit.find(e=>e.phase==='finished').verdict,'partial')
    }
    assert.doesNotMatch(JSON.stringify(h.events),/other-item|private-list/)
    assert.doesNotMatch(JSON.stringify(h.audit),/other-item|private-list|记录/)
  }
})

test('Chinese named text proof is separate from an implicit checkbox indicator',async t => {
  const h = harness(t)
  h.controls.push({role:'button',label:'展开',ref:'toggle',enabled:true})
  h.regions=[{ref:'read-only',role:'text',label:'侧栏',complete:true,items:['已收起'],selected:[]}]
  h.onWrite=()=>{h.regions[0].items=['已展开']}
  await h.bind()
  h.answer()
  await h.send({type:'submit',goal:'点击「展开」并核验「侧栏」等于“已展开”'})
  assert.deepEqual(count(h.last('result')),['done',1,1,1])
  assert.match(h.events.find(e=>e.type==='approval').detail,/点击「展开」，核验文本「侧栏」等于 "已展开"/u)
  assert.doesNotMatch(JSON.stringify(h.events),/已收起|read-only/)
  assert.doesNotMatch(JSON.stringify(h.audit),/侧栏|已收起|已展开/)
})

test('a failed native listing releases its PID before a new explicit catalog request',async () => {
  // A nonexistent helper fails asynchronously. No real desktop is touched.
  const options = {pid:process.pid,executable:join(import.meta.dirname,'absent-'+randomUUID())}
  await assert.rejects(openDesktop(options),{code:'unavailable'})
  await assert.rejects(openDesktop(options),{code:'unavailable'})
})

test('inactive desktops fail at listing or approval and require a fresh grant after recovery',async t => {
  const h=harness(t)
  h.inactive=true
  await h.send({type:'list',pid:77})
  assert.match(h.last('state').message,/锁定.*重新选择窗口/u)
  assert.equal(h.last('windows'),undefined)
  h.inactive=false
  await h.bind()
  h.answer(()=>{ h.inactive=true; return true })
  await h.send(submit)
  assert.ok(h.last('released'))
  assert.match(h.last('result').message,/锁定.*重新选择窗口/u)
  assert.equal(h.writes().length,0)
  assert.ok(!h.audit.some(e=>e.phase==='dispatch'))
  h.inactive=false
  await h.send(submit)
  assert.equal(h.last('state').status,'blocked')
  assert.equal(h.writes().length,0)
  await h.bind()
  h.answer()
  await h.send(submit)
  assert.deepEqual(count(h.last('result')),['done',1,1,1])
})

test('inactive after a receipt keeps the unknown result and releases the GUI grant without retry',async t => {
  const h = harness(t)
  await h.bind()
  h.onWrite = () => { h.inactive = true }
  h.answer()
  await h.send(submit)
  const result = h.last('result')
  assert.deepEqual(count(result),['unverified',1,1,0])
  assert.match(result.message,/尚未核验.*解除授权.*不会重试/u)
  assert.ok(h.last('released'))
  assert.equal(h.audit.find(e=>e.phase==='finished')?.verdict,'unknown')
  assert.equal(h.audit.filter(e=>e.phase==='receipt').length,1)
  assert.equal(h.audit.filter(e=>e.phase==='verified').length,0)
  h.inactive = false
  await h.send(submit)
  assert.equal(h.last('state').status,'blocked')
  assert.equal(h.writes().length,1)
})

test('table selection must survive the second approval and uses a read-only proof',async t => {
  for (const reset of [false,true]) {
    const h = harness(t)
    const table = {ref:'secret-table',role:'table',label:'Results',complete:true,
      items:['Blue 海','Green'],selectionKnown:true,selected:[1]}
    h.regions = [table]
    h.controls.push({role:'button',label:'Outline',ref:'open-outline',enabled:true})
    h.onWrite = c => { if (c.action==='press') table.selected=[0] }
    await h.bind()
    h.answer(e=>{
      if (reset && e.step===2) table.selected=[1]
      return true
    })
    await h.send({type:'submit',goal:'Click Outline and verify Results selected "Blue 海", then check Grid'})
    const questions = h.events.filter(e=>e.type==='approval')
    assert.match(questions[0].detail,/点击「Outline」，核验表格「Results」已选中 "Blue 海"/u)
    assert.deepEqual(questions.map(q=>q.kind),reset ? ['action','action'] : ['action','action','done'])
    assert.deepEqual(count(h.last('result')),reset ? ['stale',1,1,1] : ['done',2,2,2])
    assert.deepEqual(h.writes().map(c=>c.action),reset ? ['press'] : ['press','check'])
    for (const op of h.writes()) assert.deepEqual(op.regionRefs,['secret-table'])
    assert.equal(h.controls[0].checked,!reset)
    assert.doesNotMatch(JSON.stringify(h.events),/secret-table|Green/)
    assert.doesNotMatch(JSON.stringify(h.audit),/Results|secret-table|Blue|Green/)
  }
})
