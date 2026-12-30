import {test} from 'node:test'
import assert from 'node:assert/strict'
import {registerHooks} from 'node:module'
import {PassThrough} from 'node:stream'
import {EventEmitter} from 'node:events'
const root=new URL('../src/',import.meta.url).href
const hooks=registerHooks({resolve(spec,ctx,next){
  return next(ctx.parentURL?.startsWith(root)&&spec.startsWith('.')&&spec.endsWith('.js')?spec.slice(0,-3)+'.ts':spec,ctx)
}})
const {fromUIA,windowsLease}=await import('../src/standalone/windows.ts')
const {ControlTask}=await import('../src/host/light-commands.ts')
const {current,pinnedObservations}=await import('../src/standalone/target.ts')
hooks.deregister()

const target={pid:67,window_id:171,title:'显示选项',bundle:'Freedive.exe',name:'Freedive'}
function snapshot(id='old',extra={}){
  return {pid:67,window_id:171,window_title:target.title,snapshot_id:id,tree_markdown:'- [0] CheckBox "网格"',
    elements_complete:false,elements:[{element_index:0,element_token:id+':0',role:'CheckBox',selected:false,
      label:'网格',enabled:true,actions:['toggle'],frame:{x:5,y:8,w:20,h:18},...extra}]}
}
test('read-only UIA elements keep their labels and expose no actions',()=>{
  for(const [role,expected] of [['Text','AXStaticText'],['Pane','AXGroup'],['ListItem','AXRow']]){
    const label=`Read-only ${role}`
    const raw=snapshot('read',{role,label,actions:[],selected:undefined})
    const [element]=fromUIA(raw).elements
    assert.equal(element.role,expected)
    assert.equal(element.label,label)
    assert.deepEqual(element.actions,[])
  }
})
test('UIA toggle passes through actual command preflight with a fresh token and verified readback',()=>{
  const raw=snapshot()
  const task=new ControlTask({pid:67,window_id:171},{task:'勾选 网格',allow:()=>true})
  const read=task.run({op:'observe'})
  read.next()
  const {rows,rev}=read.next(fromUIA(raw)).value.view
  assert.equal(rows[0].checked,false)
  assert.equal(raw.elements[0].role,'CheckBox')
  const g=task.run({op:'ensure',rev,ref:rows[0].ref,checked:true})
  assert.equal(g.next().value.args.include_screenshot,false)
  const command=g.next(fromUIA(snapshot('fresh'))).value
  assert.equal(command.name,'cua_driver_native__click')
  assert.deepEqual(command.args,{pid:67,window_id:171,element_token:'fresh:0'})
  g.next()
  assert.equal(g.next(fromUIA(snapshot('after',{selected:true}))).value.status,'verified')
})
test('untrusted roles, mixed checkboxes and missing UIA patterns grant no operation',()=>{
  for(const row of [{selected:undefined},{actions:[]},{role:'AXButton',actions:['invoke']},
    {role:'Edit',actions:['text']},{role:'Button',actions:['expand']},{enabled:false}]){
    assert.equal(ControlTask.preview(target,fromUIA(snapshot('a',row)),true),undefined)
  }
  assert.equal(fromUIA({...snapshot(),degraded:true}),undefined)
  assert.equal(fromUIA(snapshot('a',{selected:'false'})),undefined)
})
test('UIA actions project only named candidates without native tokens',()=>{
  for(const [role,action,op] of [['Button','invoke','click'],['Edit','set_value','type']]){
    const raw=snapshot('hidden',{role,actions:[action],selected:undefined})
    const preview=ControlTask.preview(target,fromUIA(raw),true)
    assert.equal(preview.view.rows[0].op,op)
    assert.ok(!JSON.stringify(preview.view).includes('hidden'))
  }
})
function attach(row=target,practice='67'){
  const child=Object.assign(new EventEmitter(),{stdin:new PassThrough(),stdout:new PassThrough(),exitCode:null,
    kill(){this.exitCode=1}})
  const send=v=>child.stdout.write(JSON.stringify(v)+'\n')
  const controller=new AbortController()
  const ready=windowsLease(controller.signal,99,171,practice,child)
  send(row)
  return {child,send,ready,controller}
}
test('practice window rejects a foreign PID, title, HWND, app or the panel itself',async()=>{
  for(const extra of [{pid:68},{window_id:172},{title:'其他'},{bundle:'Other.exe'},{pid:99}]){
    const {ready,child}=attach({...target,...extra})
    await assert.rejects(ready)
    assert.equal(child.exitCode,1)
  }
})
test('a native revision invalidates planning and a failed recheck revokes all pending probes',async()=>{
  const {ready,send,child}=attach()
  const lease=await ready
  assert.ok(current(lease))
  assert.equal(lease.focus.revision(67,171),0)
  send({changed:true})
  assert.equal(lease.focus.revision(67,171),1)
  const q={id:'a',role:'AXCheckBox',label:'网格',checked:false}
  const pre=lease.focus.probe(67,171,q,false)
  const request=JSON.parse(child.stdin.read().toString())
  assert.equal(request.control.checked,false)
  send({id:request.id,ok:true})
  assert.ok(await pre)
  const post=lease.focus.probe(67,171,q,true)
  const check=lease.focus.confirm(lease.ticket)
  send({id:2,ok:false})
  assert.deepEqual(await Promise.all([post,check]),[false,false])
  assert.equal(current(lease),false)
})
test('window disconnect, wrong evidence or duplicate response never restores a lease',async()=>{
  for(const event of ['exit','cancel','foreign','replay']){
    const {child,controller,ready,send}=attach()
    const lease=await ready
    if(event==='exit')child.emit('exit')
    if(event==='cancel')controller.abort()
    if(event==='foreign')send({id:21,ok:true})
    if(event==='replay'){
      const observe=pinnedObservations(lease)
      assert.equal(await observe(fromUIA(snapshot()),false),'ok')
      assert.equal(await observe(fromUIA(snapshot()),false),'snapshot')
    }
    assert.equal(current(lease),false)
    lease.close()
  }
})
