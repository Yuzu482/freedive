import {test} from 'node:test'
import assert from 'node:assert/strict'
import {registerHooks} from 'node:module'
const base=new URL('../src/',import.meta.url).href
const hook=registerHooks({resolve(spec,ctx,next){
  if(ctx.parentURL?.startsWith(base)&&spec.startsWith('.')&&spec.endsWith('.js'))
    return next(spec.slice(0,-3)+'.ts',ctx)
  return next(spec,ctx)
}})
const {ControlTask,readName,actions}=await import('../src/host/light-commands.ts')
const {waitForButtonChange}=await import('../src/host/button-effect.ts')
const {report}=await import('../src/standalone/driver.ts')
const {buttonAudit}=await import('../src/standalone/button-audit.ts')
hook.deregister()

const window={pid:38,window_id:14,title:'Atlas'}
const frame=(x,y=1)=>({x,y,w:60,h:20})
function row(i,label,role='AXButton',more={}){
  return {element_index:i,role,parent_index:0,depth:1,label,frame:frame(i*80),enabled:true,actions:['AXPress'],...more}
}
function scene(id,patch=()=>{},label='Layers'){
  const elements=[{element_index:0,role:'AXWindow',label:window.title},row(1,label),
    row(2,label+' active','AXCheckBox',{value:'0'}),row(3,'Grids active','AXCheckBox',{value:'0'}),row(4,'Layers Copy')]
  const raw={pid:38,window_id:14,window_title:window.title,snapshot_id:id,elements,
    tree_markdown:'- [0] AXWindow "Atlas"\n  - [1] AXButton "'+label+'"\n'}
  patch(elements,raw)
  for(const e of elements)if(e.actions)e.element_token??=id+'-private-'+e.element_index
  return raw
}
function click({label='Layers',before,after,receipt=true,enabled=true,followup,preview}={}){
  const t=new ControlTask(window,{task:'点击 '+label,button:enabled?{label,title:window.title,followup:!!followup}:undefined,
    allow:(command,row)=>command.op==='click'&&row.role==='AXButton'&&row.label===label,dynamic:{}})
  const boot=t.execute({op:'observe'})
  boot.next()
  const view=boot.next(scene('preview',before,label)).value.view
  const step=view.rows.find(r=>r.label===label)
  const g=t.execute({op:'plan',rev:view.rev,steps:[{op:'click',ref:step.ref}]})
  assert.equal(g.next().value.name,readName)
  const w=g.next(scene('preflight',before,label)).value
  assert.equal(w.name,actions[0])
  assert.equal(w.args.element_token,'preflight-private-1')
  if(preview){
    assert.ok(!JSON.stringify(w).includes('marker'))
    assert.ok(t.pendingButton)
    assert.equal(JSON.stringify(t.pendingButton).includes('private-'),false)
    Object.assign(t.pendingButton,preview)
  }
  assert.equal(g.next(receipt).value.name,readName)
  assert.equal(t.pendingButton,undefined)
  let result=g.next(scene('readback',after,label))
  if(followup && !preview){
    assert.equal(result.value.name,readName)
    assert.equal(result.value.afterButtonChange,true)
    result=g.next(followup==='timeout'?undefined:scene('followup',followup,label))
  }
  assert.ok(result.done)
  assert.equal(t.verifiedPlan(),result.value.status==='verified')
  assert.equal(result.value.progress.length,1)
  assert.ok(!JSON.stringify(result.value).includes('private-'))
  return result.value
}
const mark=rows=>{rows[2].value='1'}
function layer(title='Layers',role='AXSheet'){
  return (rows,s)=>{
    rows.push(row(9,'Back','AXButton',{depth:3}))
    s.tree_markdown+='  - '+role+' ('+title+')\n    - AXUnknown "Back"\n      - [9] AXButton "Back" [actions=[press]]\n'
  }
}
const content=(rows,s)=>{
  rows.push(row(10,'Layers Options','AXButton',{depth:2}))
  s.tree_markdown+='  - AXUnknown = "Layers"\n    - AXStaticText = "Layers"\n  - AXUnknown "Layers Options"\n    - [10] AXButton "Layers Options" [actions=[press]]\n'
}
const both=(a,b)=>(rows,s)=>{a(rows,s);b(rows,s)}
for(const [effect,after] of [['linked-state',mark],['overlay',layer()],['content',content]]){
  test('only the pinned, fresh, single-click plan may verify '+effect,()=>{
    const out=click({after})
    assert.equal(out.status,'verified')
    assert.equal(out.progress[0].effect,effect)
    assert.equal(click({after,enabled:false}).status,'delivered-unverified')
    assert.equal(click({after,receipt:false}).status,'delivered-unverified')
  })
}
test('a button can itself toggle a known AX value or selection',()=>{
  for(const [key,value,changed] of [['value','1','0'],['selected',false,true]]){
    const {progress}=click({before:r=>{r[1][key]=value},after:r=>{r[1][key]=changed}})
    assert.equal(progress[0].effect,'button-state')
    assert.equal(progress[0].status,'verified')
  }
})
test('a model claim and delivery without observed change cannot yield a panel success',()=>{
  const t={reads:3,readbacks:1,dispatched:1,input:{mode:'act',goal:'点击 Layers'},
    verified:[{label:'Layers',op:'click',status:'verified'}]}
  assert.equal(report(t,'Atlas',{kind:'success',text:'done'}).ok,false)
})

for(const [kind,after] of [
  ['no change',()=>{}],['only focus',r=>{r[1].focused=true}],
  ['unrelated',r=>{r[3].value='1'}],['unchanged marker',()=>{}],
  ['stale snapshot',both(mark,(_,s)=>s.snapshot_id='preflight')],
  ['stale token',both(mark,r=>r[1].element_token='preflight-private-1')],
  ['foreign title',both(mark,(_,s)=>s.window_title='Other')],
  ['partial controls',both(mark,(_,s)=>s.elements_complete=false)],
  ['truncated list',both(mark,(_,s)=>s.total_element_count=99)],
  ['missing target',both(mark,r=>r.splice(1,1))],
  ['same-name button',both(mark,r=>r.push(row(9,'Layers')))],
  ['duplicate indicator',both(mark,r=>r.push(row(9,'Layers active','AXCheckBox',{value:'0'})))],
  ['another parent',both(mark,r=>r[2].parent_index=4)],
  ['unknown parent',both(mark,r=>r[2].parent_index=84)],
  ['changed frame',both(mark,r=>r[1].frame.x++)],
  ['unrelated toggle at same time',both(mark,r=>r[3].value='1')],
  ['stray warning',both(mark,(_,s)=>s.tree_markdown+='  - AXStaticText = "Error: failed to open"\n')],
  ['permission dialog with marker',both(mark,layer('Access request'))],
  ['different sheet',layer('Other')],
  ['invented overlay',(_,s)=>s.tree_markdown+='  - AXSheet (Layers)\n    - [9] AXButton "Back"\n'],
  ['mismatched overlay depth',both(layer(),r=>r.at(-1).depth=1)],
  ['mismatched overlay name',both(layer(),r=>r.at(-1).label='Next')],
  ['non-pressable child',both(layer(),r=>r.at(-1).enabled=false)],
  ['overlay child without token',both(layer(),r=>r.at(-1).element_token='')],
  ['form behind dialog',both(content,layer('Other'))],
  ['text only',(_,s)=>s.tree_markdown+='  - AXStaticText = "Layers"\n'],
  ['heading without a related button',both(content,r=>r.at(-1).label='Grids Options')],
  ['button without related heading',both(content,(_,s)=>s.tree_markdown='- [0] AXWindow "Atlas"')],
  ['subtree disclaimer',both(content,(_,s)=>s.tree_markdown+='  - AXStaticText = "无法完成"\n')],
  ['target disabled',r=>r[1].enabled=false],
  ['first appearance of a value',r=>r[1].selected=true],
  ['ambiguous numeric value',r=>r[1].value='2'],
]){
  test('no proof from '+kind,()=>{
    const result=click({after})
    assert.equal(result.status,'delivered-unverified')
    assert.ok(result.progress[0].effect)
  })
}
test('formally complete projection is optional when the numbered coverage matches',()=>{
  const counts=(r,s)=>Object.assign(s,{elements_complete:false,element_count:r.length,
    returned_element_count:r.length,total_element_count:r.length})
  assert.equal(click({before:counts,after:both(mark,counts)}).status,'verified')
})
test('structural matching survives index changes and translated exact markers',()=>{
  const before=r=>{r[2].label='图层已启用'}
  const after=r=>{before(r);mark(r);r[2].element_index=99;r[1].element_index=12}
  assert.equal(click({before,after,label:'图层'}).progress[0].effect,'linked-state')
})
test('a preview or an old, already true indicator cannot establish a new result',()=>{
  assert.equal(click({before:mark,after:mark}).status,'delivered-unverified')
})
test('a new, labeled structural AX dialog requires its own active child',()=>{
  const modal=r=>r.push({role:'AXDialog',label:'Layers',element_index:19,parent_index:0})
  const child=r=>r.push(row(20,'Done','AXButton',{parent_index:19}))
  assert.equal(click({after:modal}).status,'delivered-unverified')
  assert.equal(click({after:both(modal,child)}).progress[0].effect,'overlay')
})
test('the panel requires an agreeing in-scope outcome and one successful readback',()=>{
  const step={label:'Layers',op:'click',status:'verified',effect:'overlay'}
  const task={reads:3,readbacks:1,dispatched:1,input:{mode:'act',goal:'点击 Layers'},effect:'overlay',verified:[step]}
  const result=patch=>report({...task,...patch},'Atlas',{kind:'success',text:'Done'})
  assert.ok(result({}).ok)
  assert.match(result({}).message,/出现相关弹层/)
  for(const patch of [{readbacks:0},{dispatched:0,readbacks:0},{effect:'unrelated'},
    {effect:'content'},{refused:true},{delayed:true},{blocked:true},{verified:[{...step,label:'Other'}]}])
    assert.equal(result(patch).ok,false)
})

test('only an unchanged first read can request exactly one late read, never another write',()=>{
  assert.equal(click({followup:mark}).progress[0].effect,'linked-state')
  assert.equal(click({followup:layer()}).progress[0].effect,'overlay')
  assert.equal(click({followup:content}).progress[0].effect,'content')
  for(const followup of ['timeout',()=>{},r=>r[3].value='1',both(mark,(_,s)=>s.snapshot_id='readback'),
    both(mark,r=>r[1].element_token='readback-private-1')]){
    assert.equal(click({followup}).status,'delivered-unverified')
  }
})
test('a change notification cannot release a late read until the right revision moves',async()=>{
  const listeners=new Set()
  const source={subscribe:f=>{listeners.add(f);return()=>listeners.delete(f)}}
  let stable=true,resolved=false
  const ac=new AbortController()
  const p=waitForButtonChange(source,()=>stable,ac.signal).then(v=>{resolved=true;return v})
  for(const f of listeners)f()
  await Promise.resolve()
  assert.ok(!resolved)
  stable=false
  for(const f of listeners)f()
  assert.equal(await p,true)
  assert.equal(listeners.size,0)
  const stopped=waitForButtonChange(source,()=>true,ac.signal)
  ac.abort()
  assert.equal(await stopped,false)
  assert.equal(await waitForButtonChange(source,()=>false,ac.signal),false)
  assert.equal(listeners.size,0)
  assert.equal(await waitForButtonChange({subscribe(){throw Error('lost')}},()=>false,new AbortController().signal),false)
})
test('wrong identity or mismatched evidence does not promote a window delta',()=>{
  for(const after of [
    both(layer(),r=>r.push(row(21,'Other'))),both(content,r=>r.push(row(21,'Other'))),
    both(content,r=>r.at(-1).depth=1),both(content,r=>r.at(-1).element_index=98),
    both(mark,r=>r[1].value='0'),both(mark,r=>r[2].selected=false),
    both(layer(),(_,s)=>s.tree_markdown+='  - [9] AXButton "Back"\n'),
    both(mark,r=>r[2].parent_index=2)
  ])assert.equal(click({after}).status,'delivered-unverified')
})

test('a provisional result can only restrict completion, and never substitute for the final readback',()=>{
  const preview={observed:'linked-state'}
  assert.equal(click({preview,after:mark}).status,'verified')
  assert.equal(click({preview,after:mark,receipt:false}).effect,'receipt')
  assert.equal(click({preview,followup:mark}).effect,'unchanged')
  for(const after of [layer(),content]){
    const out=click({preview,after})
    assert.equal(out.status,'delivered-unverified')
    assert.equal(out.progress[0].effect,'unstable')
  }
  assert.equal(click({preview:{...preview,invalidated:true},after:mark}).effect,'unstable')
  const task={reads:3,readbacks:1,dispatched:1,input:{mode:'act',goal:'点击 Layers'},effect:'overlay',
    verified:[{label:'Layers',op:'click',status:'verified',effect:'overlay'}]}
  for(const patch of [{effect:'linked-state'},{effect:'overlay',invalidated:true}]){
    const answer=report({...task,preview:patch},'Atlas',{kind:'success'})
    assert.equal(answer.ok,false)
    assert.match(answer.message,/撤回提前核验结果.*未能确认结果.*\n已派发 1 次，已核验 0 项/)
  }
})
const link={rootCallId:'root',before:'before',click:'click'}
const sample={...link,effect:'linked-state',samples:2,phase:'observed'}
function journal({approval='allowed-once',pre={},approvedClick='click',root='root'}={}){
  const a=buttonAudit()
  const emit=(type,data)=>a.observe({type,data})
  const read=(subCallId,readback=false,patch={})=>{
    emit('freedive/pinned-read',{callId:subCallId,status:'ok',readback,...patch})
    emit('tool/ptc-dispatch',{subCallId,name:readName,rootCallId:root,isError:false})
  }
  read('older')
  read('before',false,pre)
  const dispatch={name:actions[0],rootCallId:'root',subCallId:'click'}
  emit('tool/ptc-dispatch-start',dispatch)
  emit('approval/asked',{toolName:actions[0],callId:approvedClick,id:'question'})
  emit('approval/decided',{id:'question',outcome:approval})
  return {seal:a.seal,preview:(patch={})=>emit('freedive/button-preview',{...sample,...patch}),
    finish:(patch={},valid=true)=>{
      emit('tool/ptc-dispatch',{...dispatch,isError:!valid})
      if(!valid)return
      read('after',true)
      emit('freedive/button-effect',{...link,after:'after',effect:'linked-state',...patch})
    }}
}
test('the owner must reconcile an early UI update, including a failed click or reversal',()=>{
  const j=journal()
  assert.deepEqual(j.preview(),{effect:'linked-state',invalidated:false})
  j.finish()
  assert.deepEqual(j.seal(true),{...link,early:'linked-state',outcome:'matched',final:'linked-state',after:'after'})
  const failure=journal()
  failure.preview()
  failure.finish({},false)
  assert.deepEqual(failure.seal(false),{...link,early:'linked-state',outcome:'withdrawn'})
  assert.throws(()=>failure.seal(true),/audit-inconsistent/)
  const reversal=journal()
  reversal.preview()
  assert.equal(reversal.preview({phase:'invalidated'}).invalidated,true)
  reversal.finish({effect:'unchanged'})
  assert.equal(reversal.seal(false).outcome,'withdrawn')
  assert.throws(()=>reversal.seal(true),/audit-inconsistent/)
})
test('no display for preview with missing authorization or wrong PTC, approval, read or click identity',()=>{
  for(const option of [{approval:'rejected'},{pre:{status:'provider-error'}},{pre:{readback:true}},
    {approvedClick:'foreign'},{root:'foreign'}]){
    const j=journal(option)
    assert.equal(j.preview(),undefined)
    assert.throws(()=>j.seal(false),/audit-inconsistent/)
  }
  for(const delta of [{rootCallId:'foreign'},{before:'older'},{click:'other'},{phase:'invalidated'},
    {samples:1},{samples:4},{effect:'unchecked'}]){
    const j=journal()
    assert.equal(j.preview(delta),undefined)
    assert.throws(()=>j.seal(false),/audit-inconsistent/)
  }
})
test('a duplicate, late or misjoined preview cannot be silently sealed',()=>{
  for(const patch of [{click:'foreign'},{rootCallId:'foreign'},{before:'older'},{after:'before'},{effect:'overlay'}]){
    const j=journal()
    j.preview()
    j.finish(patch)
    assert.throws(()=>j.seal(true),/audit-inconsistent/)
  }
  const j=journal()
  j.preview()
  assert.equal(j.preview(),undefined)
  j.finish()
  assert.throws(()=>j.seal(true),/audit-inconsistent/)
  const late=journal()
  late.finish()
  assert.equal(late.preview(),undefined)
  assert.throws(()=>late.seal(false),/audit-inconsistent/)
})
