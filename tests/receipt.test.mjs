import {test} from 'node:test'
import assert from 'node:assert/strict'
import {setImmediate as flush} from 'node:timers/promises'
import {ReceiptWait,simpleReceipt} from '../src/host/receipt.ts'

const target={pid:19,window_id:32,name:'App',bundle:'test',title:'项目'}
const ensure=(label,checked=true)=>({op:'ensure',label,checked})
const plan={instruction:'勾选项目中的声音',window:target,steps:[ensure('声音')]}

test('simple completion covers the entire user instruction and never accepts an extra goal',()=>{
  const matches=(instruction,steps=plan.steps)=>simpleReceipt({...plan,instruction,steps})
  assert.ok(matches(plan.instruction))
  assert.ok(matches('勾选 项目 的 声音。'))
  assert.ok(matches('取消勾选项目的声音',[ensure('声音',false)]))
  assert.ok(matches('勾选项目中的声音、字体',[ensure('声音'),ensure('字体')]))
  assert.ok(matches('Check Sound and Format in 项目',[ensure('Sound'),ensure('Format')]))
  assert.ok(matches('在 项目 的 标题 中输入“Dive11”。',[{op:'type',label:'标题',text:'Dive11'}]))
  const mixed=[ensure('声音'),{op:'type',label:'标题',text:'Dive11'}]
  const exact='先勾选 项目 的 声音，再在同一窗口的 标题 中输入“Dive11”'
  assert.ok(matches(exact,mixed))
  assert.ok(!matches(exact+'，然后提交',mixed))
  assert.ok(!matches(exact.replace('Dive11','Dive'),mixed))
  for(const text of ['不要勾选项目中的声音','勾选项目中的声音并回复原因','勾选项目中的声音、字体','取消勾选项目的声音',
      '勾选项目中的声音。如果已勾选不要重复操作。检查字体。','勾选其他项目中的声音','勾选声音']){
    assert.equal(matches(text),false,text)
  }
  assert.equal(matches('勾选项目的声音、字体',[ensure('声音'),ensure('字体',false)]),false)
  assert.equal(matches('在项目的标题中输入“Dive11”',[{op:'type',label:'标题',text:'Dive1'}]),false)
})

function observer(){
  let ticket=target,version=7
  const active=new Set()
  const focus={current:()=>ticket,revision:()=>version,subscribe(fn){active.add(fn);return ()=>active.delete(fn)}}
  return {focus,active,emit(other=false){if(!other)version++;for(const fn of active)fn()},switch(){ticket={...ticket}}}
}
test('change is provisional, deduplicated, scoped to the observed window and unable to conclude',async()=>{
  const o=observer(), events=[]
  const wait=new ReceiptWait({finishOnVerified:'simple',onReceipt:v=>events.push(v)},1)
  wait.begin(o.focus,target,plan)
  await flush()
  o.emit(true)
  assert.equal(events.length,1)
  o.emit();o.emit()
  assert.equal(wait.settle(true,o.focus),false)
  assert.equal(events.length,2)
  wait.receive()
  o.emit()
  assert.equal(o.active.size,0)
  assert.equal(wait.settle(false,o.focus),false)
  wait.stop()
  assert.deepEqual(events.map(e=>e.phase),['waiting','window-changed','received','unverified'])
  assert.doesNotMatch(JSON.stringify(events),/声音|项目|pid|window_id/)
  assert.ok(events.every(e=>Object.isFrozen(e)&&e.index===1))
})

test('only a matching ticket, receipt and verified AX result together allow terminal success',async()=>{
  for(const variant of ['match','switch','stopped','slow','exception','denied','wrong-goal']){
    const o=observer(),events=[]
    let aborted=0,late
    const finishOnVerified=(_,signal)=>{
      signal.addEventListener('abort',()=>aborted++)
      if(variant==='slow')return new Promise(resolve=>{late=resolve})
      if(variant==='exception')throw Error('diagnostics')
      return variant!=='denied'
    }
    const wait=new ReceiptWait({finishOnVerified:variant==='wrong-goal'?'simple':finishOnVerified,
      onReceipt:v=>{events.push(v.phase);if(variant==='exception')throw Error('telemetry')}},2)
    wait.begin(o.focus,target,variant==='wrong-goal'?{...plan,instruction:'请再解释原因'}:plan)
    await flush()
    if(variant==='switch')o.switch()
    if(variant==='stopped')wait.stop()
    wait.receive()
    assert.equal(wait.settle(true,o.focus),variant==='match',variant)
    late?.(true)
    await flush()
    assert.equal(wait.settle(true,o.focus),false)
    assert.equal(aborted,variant==='wrong-goal'?0:1)
    assert.equal(o.active.size,0)
    assert.deepEqual(events,variant==='stopped'?['waiting','interrupted']:['waiting','received','verified'])
  }
})

test('a pinned checkbox is a transient hint, never a receipt or permission to skip the real readback',async()=>{
  for(const variant of ['opt-in','off','revoke','switch','abort','broken']){
    const o=observer(),events=[]
    let callback,live,cleared=0,authorized=true
    o.focus.watchCheckbox=(pid,id,key,ok,hit)=>{
      if(variant==='broken')throw Error('offline')
      assert.deepEqual([pid,id,key],[19,32,'probe'])
      callback=hit
      live=ok
      return ()=>cleared++
    }
    const wait=new ReceiptWait({observePendingCheckbox:variant!=='off',finishOnVerified:'simple',
      onReceipt:e=>events.push(e.phase)},7)
    wait.begin(o.focus,target,plan,{id:'probe',allowed:()=>authorized})
    await flush()
    if(variant==='switch')o.switch()
    if(variant==='revoke')authorized=false
    if(variant==='abort')wait.stop()
    callback?.();callback?.()
    o.emit()
    assert.equal(events.includes('checkbox-observed'),variant==='opt-in')
    if(variant==='opt-in')assert.deepEqual(events,['waiting','checkbox-observed'])
    assert.equal(wait.settle(true,o.focus),false)
    wait.receive()
    assert.equal(wait.settle(false,o.focus),false)
    assert.equal(events.at(-1),variant==='abort'?'interrupted':'unverified')
    if(live)assert.equal(live(),false)
    assert.equal(cleared,variant==='off'||variant==='broken'?0:1)
    assert.equal(o.active.size,0)
  }
})
