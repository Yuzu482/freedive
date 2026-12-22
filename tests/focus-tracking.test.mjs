import test from 'node:test'
import assert from 'node:assert/strict'
import {mkdtempSync,writeFileSync,rmSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {setTimeout as delay} from 'node:timers/promises'
import {startFocus,startEarlyCheckboxFocus,startControlFocus} from '../src/host/focus.ts'

const scope=[{pid:100,window_id:101,title:'Garden'},{pid:100,window_id:102,title:'Garden'}]

async function sourceFor(t,capable,options){
  const dir=mkdtempSync(join(tmpdir(),'fd-pins-'))
  const path=join(dir,'observer')
  writeFileSync(path,`#!${process.execPath}
let generation=1,pinned
const send=(event,fields={})=>console.log(JSON.stringify({event,generation,index:0,...fields}))
const early=process.argv.includes('--early-checkbox-press')&&${!!options?.early}
send('ready',{launches:[12,12],index:undefined,checkboxTracking:${capable},earlyPress:early})
send('observed')
require('node:readline').createInterface({input:process.stdin}).on('line',s=>{
  if(s==='check')return send('checked')
  const q=JSON.parse(s)
  if(Array.isArray(q))return
  if(q.releaseCheckboxes){
    if(q.releaseCheckboxes===pinned)pinned=undefined
    return
  }
  if(q.index!==0||q.boxes.length!==2||q.coverage!==3)return send('denied')
  if(q.start&&!pinned)pinned=q.key
  if(q.key!==pinned)return send('denied')
  if(q.local){
    if(!early || q.start || q.local.completed!==1 ||
       (q.local.press ? q.local.ref!=='unique' : q.local.ref!==undefined))return send('denied')
    if(q.local.press)send('content',{affected:[0]})
  }
  if(q.rebind){
    generation++
    send('lost',{index:undefined})
    send('observed')
  }
  send('matched')
})
`,{mode:0o700})
  const channel=options&&startEarlyCheckboxFocus(path,scope,{registry:{},allow:options.allow??(()=>true)})
  const source=channel?.focus??startFocus(path,scope)
  t.after(()=>{source.close();rmSync(dir,{recursive:true,force:true})})
  for(let i=0;i<100&&!source.current();i++)await delay(20)
  assert.ok(source.current())
  return channel??source
}

test('tracking IPC respects window index, key, release and focus replacement during a pending reply',
  {skip:process.platform==='win32'},async t=>{
    const focus=await sourceFor(t,true)
    const before=focus.current()
    const q={key:'one',start:true,coverage:3,boxes:[{label:'Notes'},{label:'Grid'}]}
    assert.equal(await focus.trackCheckboxes(100,102,q),false)
    assert.equal(await focus.trackCheckboxes(100,101,q),true)
    const other={...q,key:'two'}
    focus.forgetCheckboxes('foreign')
    assert.equal(await focus.trackCheckboxes(100,101,other),false)
    focus.forgetCheckboxes('one')
    assert.equal(await focus.trackCheckboxes(100,101,other),true)
    assert.equal(await focus.trackCheckboxes(100,101,{...other,start:false,rebind:['Grid']}),false)
    assert.notEqual(focus.current(),before)
    assert.equal(await focus.confirm(before),false)
    assert.equal(await focus.confirm(focus.current()),true)
    focus.close()
    assert.equal(focus.trackCheckboxes,undefined)
  })

test('old focus binaries leave the optional channel disabled',{skip:process.platform==='win32'},async t=>{
  const focus=await sourceFor(t,false)
  assert.equal(focus.trackCheckboxes,undefined)
  assert.equal(focus.forgetCheckboxes,undefined)
  assert.equal(await focus.confirm(focus.current()),true)
})

test('the private IPC writer requires capability, current ticket, scope, direction, grant and revision',
  {skip:process.platform==='win32'},async t=>{
    const off=new AbortController(),signal=off.signal
    let allowed=true
    const w=scope[0]
    const old=await sourceFor(t,true,{early:false})
    const chan=await sourceFor(t,true,{early:true,allow:()=>allowed})
    const q={key:'one',start:true,coverage:3,boxes:[{label:'Notes',checked:false},{label:'Grid',checked:false}]}
    const expected={...q,start:false,completed:1,boxes:[{label:'Notes',checked:true},q.boxes[1]]}
    for(const s of [old,chan]){
      assert.ok(await s.focus.trackCheckboxes(100,101,q))
      const rev=s.focus.revision(100,101)
      // Injection into the read-only API must never reach the writer branch.
      assert.ok(await s.focus.trackCheckboxes(100,101,{...expected,local:{press:true,completed:1,ref:'unique'}}))
      assert.equal(s.focus.revision(100,101),rev)
    }
    assert.equal(await old.earlyCheckboxes.sample(w,expected,signal),false)
    const {sample,press}=chan.earlyCheckboxes
    const action={pid:100,window_id:101,label:'Grid',ordinal:2,ref:'unique',checked:true,
      revision:chan.focus.revision(100,101)}
    assert.ok(await sample(w,expected,signal))
    assert.equal(await sample(scope[1],expected,signal),false)
    assert.equal(await sample({...w,title:'other'},expected,signal),false)
    for(const change of [{pid:99},{window_id:102},{label:'Notes'},{checked:false},{revision:-1},{ordinal:3}]){
      assert.equal(await press(w,expected,{...action,...change},signal),false)
    }
    allowed=false
    assert.equal(await press(w,expected,action,signal),false)
    allowed=true
    assert.ok(await press(w,expected,action,signal))
    assert.notEqual(chan.focus.revision(100,101),action.revision)
    assert.equal(await press(w,expected,action,signal),false)
    off.abort()
    assert.equal(await sample(w,expected,signal),false)
    assert.equal(await press(w,expected,{...action,revision:chan.focus.revision(100,101)},signal),false)
  })


// This synthetic helper accepts only flow frames. The generic probe and
// checkbox channels must never be able to manufacture such a request.
test('AX flow IPC requires capability, exact ticket, write opt-in and a fresh grant',
  {skip:process.platform==='win32'},async t=>{
    const dir=mkdtempSync(join(tmpdir(),'fd-flow-'))
    t.after(()=>rmSync(dir,{recursive:true,force:true}))
    async function open(capable,accelerate){
      const path=join(dir,'observer-'+Number(capable)+Number(accelerate))
      writeFileSync(path,`#!${process.execPath}
let key
const send=(event,fields={})=>console.log(JSON.stringify({event,generation:1,index:0,...fields}))
send('ready',{launches:[12,12],index:undefined,flowAccess:${capable}&&process.argv[2]==='--ax-control-flow'})
send('observed')
require('node:readline').createInterface({input:process.stdin}).on('line',line=>{
  if(line==='check')return send('checked')
  const q=JSON.parse(line)
  if(Array.isArray(q))return
  if(q.releaseFlow){if(q.releaseFlow===key)key=undefined;return}
  if(q.index!==0||!q.flowKey||!q.steps)return send('denied')
  if(q.phase==='before'&&!key)key=q.flowKey
  send(key===q.flowKey?'matched':'denied')
})
`,{mode:0o700})
      const out=startControlFocus(path,scope,{accelerate,rules:[],registry:{},allow:()=>grant})
      t.after(out.close)
      for(let i=0;i<100&&!out.focus.current();i++)await delay(20)
      assert.ok(out.focus.current())
      return out
    }
    let grant=true
    const s=new AbortController().signal
    const old=await open(false,true),serial=await open(true,false),hot=await open(true,true)
    const before={flowKey:'one',phase:'before',steps:[{kind:'button'},{kind:'draft'}],completed:0}
    const apply={...before,phase:'apply',ref:'ref',completed:1}
    const w=scope[0]
    assert.equal(await old.axFlow.check(w,before,s),false)
    assert.equal(await serial.axFlow.check(w,before,s),true)
    assert.equal(await serial.axFlow.check(w,apply,s),false)
    assert.equal(await hot.axFlow.check(w,before,s),true)
    assert.equal(await hot.focus.probe(w.pid,w.window_id,apply,false),false)
    assert.equal(await hot.axFlow.check(scope[1],apply,s),false)
    assert.equal(await hot.axFlow.check({...w,title:'other'},apply,s),false)
    assert.equal(await hot.axFlow.check(w,apply,AbortSignal.abort()),false)
    grant=false
    assert.equal(await hot.axFlow.check(w,apply,s),false)
    grant=true
    assert.equal(await hot.axFlow.check(w,apply,s),true)
    hot.axFlow.forget('one')
    assert.equal(await hot.axFlow.check(w,apply,s),false)
    hot.close()
    assert.equal(await hot.axFlow.check(w,before,s),false)
  })
