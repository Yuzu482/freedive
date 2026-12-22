// Only generators and simulated AX responses. Never invoke desktop or model APIs.
import test from 'node:test'
import assert from 'node:assert/strict'
import {registerHooks} from 'node:module'
const base=new URL('../src/host/',import.meta.url).href
const hooks=registerHooks({resolve(spec,ctx,next){
  return next(ctx.parentURL?.startsWith(base)&&spec.startsWith('./')&&spec.endsWith('.js')?spec.slice(0,-3)+'.ts':spec,ctx)
}})
const {ControlTask,readName}=await import('../src/host/light-commands.ts')
const {CheckboxTracking}=await import('../src/host/checkbox-tracking.ts')
const {StreamExecution}=await import('../src/host/stream-execution.ts')
const {advanceCheckboxes}=await import('../src/host/early-checkbox.ts')
hooks.deregister()

const w={pid:91,window_id:41,title:'Garden',bundle:'test',name:'Meadow'}
const labels=['Notes','Grid','Format']
const goal='勾选 Garden 中的 Notes、Grid、Format。'
function ax(rev,done=0,move=0){
  return {...w,window_title:w.title,snapshot_id:'s'+rev,tree_markdown:'Garden',
    elements:labels.map((label,i)=>({
      role:'AXCheckBox',label,enabled:true,value:i<done?'1':'0',parent_index:move,
      actions:['AXPress'],frame:{x:100+move,y:40+30*i,w:120,h:20},element_index:i+11,
      element_token:rev+'-'+label
    }))}
}
function fixture(options={}){
  const events=[],writes=[],pinned=[],changes=[],released=[]
  const focus={current:()=>w,revision:()=>1,probe:async()=>true,
    trackCheckboxes:async(p,id,request)=>{
      assert.equal(p,w.pid)
      assert.equal(id,w.window_id)
      pinned.push(request)
      return options.verify?.(request)??true
    },forgetCheckboxes:key=>released.push(key)}
  const preview=ControlTask.preview(w,ax(0))
  const items=labels.map(label=>({ref:preview.view.rows.find(v=>v.label===label).ref,target:{label,checked:true}}))
  const stream=new StreamExecution({allow:()=>true,mode:'independent',adaptive:true,...options.policy},
    options.goal??goal,w,preview.view.rev,items,options.think??(async()=>{throw Error('unused')}))
  const tracker=CheckboxTracking.create(stream,focus)
  const task=new ControlTask(w,{task:goal,dynamic:{onState:e=>events.push(e)},allow:()=>true},tracker)
  preview.install(task)
  const g=task.executeStream(stream)
  const read=async (v,n)=>{
    const result=await tracker.observe(v,n)
    changes.push(result)
    return g.next(v).value
  }
  function gate(i){
    assert.equal(g.next(i).value.name,readName)
  }
  async function send(v,n){
    const req=await read(v,n)
    assert.equal(req.name,'cua_driver_native__click')
    assert.equal(req.args.element_token,v.snapshot_id.slice(1)+'-'+labels[n])
    assert.ok(await tracker.confirm())
    writes.push(req.args.element_token)
    assert.equal(g.next().value.name,readName)
  }
  assert.equal(g.next().value.position,1)
  return {task,stream,tracker,g,gate,send,read,events,writes,pinned,changes,released,preview,focus}
}

test('relocation preserves the verified prefix through multiple reflows and refreshes every token',async()=>{
  const f=fixture()
  f.gate(1)
  await f.send(ax(1),0)
  assert.equal((await f.read(ax(2,1,1),1)).position,2)
  f.gate(2)
  await f.send(ax(3,1,2),1)
  assert.equal((await f.read(ax(4,2,3),2)).position,3)
  f.gate(3)
  await f.send(ax(5,2,4),2)
  assert.equal((await f.read(ax(6,3,5),3)).position,4)
  assert.ok(f.task.verifiedPlan())
  assert.deepEqual(f.writes,['1-Notes','3-Grid','5-Format'])
  assert.deepEqual(f.events.filter(x=>x.phase==='progress').map(x=>x.progress.map(v=>v.label)),[labels.slice(0,1),labels.slice(0,2),labels])
  assert.equal(f.pinned.filter(q=>q.start).length,1)
  assert.equal(f.pinned.length,9)
  f.tracker.close()
  f.tracker.close()
  assert.deepEqual(f.released,[f.pinned[0].key])
})

function swap(v,i=1,j=2){
  const a=v.elements[i],b=v.elements[j]
  ;[a.frame,b.frame]=[b.frame,a.frame]
  ;[a.parent_index,b.parent_index]=[b.parent_index,a.parent_index]
  return v
}

async function first(options={}){
  const f=fixture(options)
  f.gate(1)
  await f.send(ax(1),0)
  return f
}

test('a retired pending identity needs an exact permutation, then a new token and an approval pin',async()=>{
  let retired=false
  const f=await first({verify:q=>{
    if(!retired)return true
    if(!q.rebind)return false
    assert.deepEqual(q.rebind,['Grid','Format'])
    retired=false
    return true
  }})
  retired=true
  const changed=swap(ax(2,1))
  assert.equal((await f.read(changed,1)).position,2)
  assert.ok(f.tracker.didRebind)
  assert.equal(f.pinned.at(-1).coverage,3)
  assert.throws(()=>f.task.run({op:'ensure',ref:f.preview.view.rows[1].ref,rev:1,checked:true}).next(),/stale-or-foreign/)
  f.gate(2)
  await f.send(swap(ax(3,1)),1)
  assert.deepEqual(f.writes,['1-Notes','3-Grid'])
  assert.equal(f.pinned.filter(q=>q.rebind).length,1)
  assert.equal(f.pinned.at(-1).rebind,undefined)
  f.tracker.close()
  assert.equal(await f.tracker.confirm(),false)
})

test('old token, duplicate token, preview snapshot and readback replay cannot create a dispatch',async()=>{
  for(const raw of [ax(0),ax(1),ax(2),ax(3)]){
    if(raw.snapshot_id==='s1')raw.elements[0].element_token='0-Grid'
    if(raw.snapshot_id==='s2')raw.elements[1].element_token=raw.elements[0].element_token
    if(raw.snapshot_id==='s3')raw.snapshot_id='s0'
    const f=fixture()
    f.gate(1)
    await assert.rejects(f.read(raw,0),/continuity-lost/)
    assert.deepEqual(f.writes,[])
    assert.equal(f.pinned.length,0)
  }
  const f=await first()
  const read=swap(ax(2,1))
  await f.read(read,1)
  assert.throws(()=>f.tracker.identity(structuredClone(read),read.elements[0],'x'),/continuity-lost/)
  f.gate(2)
  const next=swap(ax(3,1))
  next.elements[1].element_token=read.elements[1].element_token
  await assert.rejects(f.read(next,1),/continuity-lost/)
  assert.equal(await f.tracker.confirm(),false)
  assert.deepEqual(f.writes,['1-Notes'])
})

test('a stale prefix, changed intent, invalid window or ambiguous element halts before another write',async()=>{
  for(const mutate of [
    v=>v.elements[0].value='0',v=>v.elements[1].value='1',v=>v.elements[1].enabled=false,
    v=>v.elements.pop(),v=>v.elements[2].label='Grid',v=>v.elements[1].role='AXButton',
    v=>v.elements[1].subrole='AXSwitch',v=>v.elements[2].subrole='AXSecureTextField',
    v=>v.elements[1].actions=[],v=>v.elements[1].actions.push('AXShowMenu'),
    v=>v.elements[2].frame.w=0,v=>v.elements[0].frame.x=NaN,
    v=>v.pid++,v=>v.window_id++,v=>v.window_title='Elsewhere',v=>v.snapshot_id='s1'
  ]){
    const f=await first()
    await f.read(swap(ax(2,1)),1)
    f.gate(2)
    const next=swap(ax(3,1))
    mutate(next)
    await assert.rejects(f.read(next,1),/continuity-lost/,String(mutate))
    assert.deepEqual(f.writes,['1-Notes'])
    assert.equal(await f.tracker.confirm(),false)
    assert.deepEqual(f.events.filter(v=>v.phase==='progress').at(-1).progress.map(x=>x.label),['Notes'])
  }
})

test('same-position replacement, missing slot, arbitrary motion and changes to unrelated boxes cannot rescue a dead handle',async()=>{
  for(const mutate of [
    v=>v, v=>v.elements[1].frame.x+=10, v=>v.elements[1].frame=v.elements[2].frame,
    v=>{swap(v);v.elements[0].frame.y+=12},v=>{swap(v);v.elements.push({...v.elements[1],label:'Other',element_token:'fresh',element_index:44})}
  ]){
    let alive=true
    const f=await first({verify:q=>alive||!!q.rebind})
    alive=false
    const next=ax(2,1)
    mutate(next)
    await assert.rejects(f.read(next,1),/continuity-lost/)
    assert.ok(!f.pinned.some(q=>q.rebind))
  }
  let alive=true
  const f=fixture({verify:q=>alive||!!q.rebind})
  const extra=(n,done)=>{const v=ax(n,done);v.elements.push({...v.elements[2],label:'Other',
    element_token:n+'other',element_index:44,frame:{...v.elements[2].frame,x:240}});return v}
  f.gate(1)
  await f.send(extra(1,0),0)
  const next=swap(extra(2,1))
  next.elements[3].value='1'
  alive=false
  await assert.rejects(f.read(next,1),/continuity-lost/)
  assert.ok(!f.pinned.some(q=>q.rebind))
})


test('a moved, already verified checkbox is never eligible for a replacement pin',async()=>{
  let live=true
  const f=await first({verify:()=>live})
  live=false
  await assert.rejects(f.read(swap(ax(2,1),0,1),1),/continuity-lost/)
  assert.deepEqual(f.pinned.at(-1).rebind,['Grid'])
  assert.deepEqual(f.writes,['1-Notes'])
  assert.equal(await f.tracker.confirm(),false)
})

test('approval is pinned even after a successful relocation and cannot rebind',async()=>{
  const f=await first()
  await f.read(swap(ax(2,1)),1)
  f.gate(2)
  const write=await f.read(swap(ax(3,1)),1)
  assert.equal(write.args.element_token,'3-Grid')
  let checks=0
  f.focus.trackCheckboxes=async(p,w,q)=>{
    assert.equal(q.start,false)
    assert.equal(q.rebind,undefined)
    checks++
    return false
  }
  assert.equal(await f.tracker.confirm(),false)
  assert.equal(checks,1)
  assert.deepEqual(f.writes,['1-Notes'])
  f.tracker.close()
  assert.equal(await f.tracker.confirm(),false)
})

test('focus ticket, generation, lifecycle and the AX proof must survive the asynchronous check',async()=>{
  for(const mutate of [
    f=>f.focus.current=()=>({...w}), f=>f.focus.revision=()=>2,
    f=>f.focus.current=()=>undefined, f=>f.tracker.close()
  ]){
    const f=await first()
    f.focus.trackCheckboxes=async()=>{mutate(f);return true}
    await assert.rejects(f.read(swap(ax(2,1)),1),/continuity-lost/)
    assert.equal(await f.tracker.confirm(),false)
    assert.deepEqual(f.writes,['1-Notes'])
  }
})

test('an intervening sheet defeats a geometric match',async()=>{
  const f=await first()
  const changed=swap(ax(2,1))
  changed.elements.push({role:'AXSheet',label:'Review changes',element_index:78,enabled:true})
  await assert.rejects(f.read(changed,1),/stream-unverified/)
  assert.deepEqual(f.writes,['1-Notes'])
  assert.equal(f.task.verifiedPlan(),false)
})

test('unscoped instructions, old sources, missing probes and opt-out retain strict matching',async()=>{
  for(const options of [{policy:{relocate:false}},{goal:'Please review the preferences.'}]){
    const f=fixture(options)
    assert.equal(f.tracker,undefined)
    f.gate(1)
    assert.equal(f.g.next(ax(1)).value.name,'cua_driver_native__click')
    assert.equal(f.g.next().value.name,readName)
    assert.equal(f.g.next(swap(ax(2,1))).value.position,2)
    assert.throws(()=>f.g.next(2),/stream-target-changed/)
  }
  const f=fixture()
  for(const key of ['trackCheckboxes','forgetCheckboxes','revision','probe']){
    assert.equal(CheckboxTracking.create(f.stream,{...f.focus,[key]:undefined}),undefined)
  }
  assert.throws(()=>fixture({policy:{relocate:'force'}}),/invalid-planning-budget/)
})

async function pendingAX(options={}){
  const f=fixture({think:async(_,signal,n,send)=>{
    if(options.planner)await options.planner
    for(let i=1;i<=3;i++)send({event:'record',ordinal:i,choice:i})
    send({event:'end'})
    return '1:1\n2:2\n3:3\n'
  }})
  const listener=new Set(),issued=[],audit=[],actions=[],samples=[]
  const receipt=new AbortController(),owner=new AbortController()
  let revision=1
  f.focus.revision=()=>revision
  const notify=()=>{revision++;for(const x of listener)x()}
  f.focus.subscribe=cb=>{listener.add(cb);return ()=>listener.delete(cb)}
  f.stream.launch()
  f.stream.bind({rev:f.stream.rev,first:1})
  f.gate(await f.stream.take(1,owner.signal))
  await f.send(ax(1),0)
  const policy={focus:f.focus,earlyCheckboxes:{
    sample:async(t,q)=>{
      assert.equal(t,w)
      samples.push(q.boxes.map(x=>x.checked))
      return options.sample?.(samples.length)??true
    },
    press:async(t,q,a)=>{
      assert.equal(t,w)
      assert.equal(q.boxes[a.ordinal-1].checked,!a.checked)
      assert.ok(!JSON.stringify([q,a]).includes('element_token'))
      actions.push(a)
      notify()
      return options.press?.(a)??true
    }
  }}
  const hooks={signal:owner.signal,current:()=>!owner.signal.aborted,release:i=>issued.push(i),
    invoke:async call=>{
      options.approval?.({receipt,owner,notify,call})
      if(options.reject || !call.current())return false
      return call.execute(owner.signal,options.authorized??(()=>true))
    },audit:(phase,n)=>audit.push([phase,n])}
  const run=(base=1)=>advanceCheckboxes({checkboxTracking:f.tracker,stream:f.stream,dispatchCount:base,
    pendingAction:{op:'ensure',role:'AXCheckBox',label:labels[base-1],checked:false},confirmFocus:async()=>true,
    allowsContinuation:(n)=>options.allow?.(n)??true
  },policy,hooks,receipt.signal)
  return {...f,run,receipt,owner,listener,issued,audit,actions,samples,notify}
}

test('AX can release ordered local actions but no progress before authoritative NEXT reconciliation',async()=>{
  const f=await pendingAX()
  const running=f.run()
  assert.equal(f.listener.size,1)
  f.notify()
  await running
  assert.deepEqual(f.issued,[2,3])
  assert.deepEqual(f.actions.map(a=>a.label),['Grid','Format'])
  assert.notEqual(f.actions[0].ref,f.actions[1].ref)
  assert.deepEqual(f.samples.at(-1),[true,true,true])
  assert.equal(f.events.filter(e=>e.phase==='progress').length,0)
  assert.equal(f.task.verifiedPlan(),false)
  f.receipt.abort()
  assert.equal((await f.read(ax(2,3),3)).position,4)
  const result=f.g.next(await f.stream.take(4,f.owner.signal))
  assert.equal(result.done,true)
  assert.deepEqual(result.value.progress.map(p=>p.label),labels)
  assert.equal(f.listener.size,0)
  assert.ok(f.task.verifiedPlan() && f.stream.finished)
})

test('loss of notification, an unmatched local sample, or a late planner preserves the serial slot',async()=>{
  for(const kind of ['loss','mismatch','plan','scope']){
    let finish
    const planner=new Promise(r=>{finish=r})
    const f=await pendingAX({planner:kind==='plan'?planner:undefined,
      allow:()=>kind!=='scope',sample:()=>kind!=='mismatch'})
    const running=f.run()
    if(kind!=='loss')f.notify()
    if(kind==='plan')await new Promise(r=>setImmediate(r))
    if(kind==='loss'||kind==='plan')f.receipt.abort()
    await running
    finish()
    assert.equal(f.listener.size,0)
    assert.deepEqual(f.issued,[])
    assert.equal((await f.read(ax(2,1),1)).position,2)
    assert.equal(await f.stream.take(2,f.owner.signal),2)
    assert.deepEqual(f.actions,[])
  }
})

test('approval refusal, task replacement and changed input never dispatch a consumed step',async()=>{
  for(const kind of ['refusal','replacement','event','changed']){
    const f=await pendingAX({reject:kind==='refusal',sample:n=>kind!=='changed'||n<2,
      approval:({owner,notify})=>{if(kind==='replacement')owner.abort();if(kind==='event')notify()}})
    f.notify()
    await assert.rejects(f.run(),/local-action-not-confirmed/)
    assert.deepEqual(f.issued,[2])
    assert.deepEqual(f.actions,[])
    assert.equal(f.listener.size,0)
    await assert.rejects(f.stream.take(2,f.owner.signal),/invalid-sequence/)
  }
})

test('a final reset, a duplicate token or a local action without a positive proof cannot finish the plan',async()=>{
  for(const kind of ['reset','token','unconfirmed']){
    const f=await pendingAX({press:()=>kind!=='unconfirmed'})
    f.notify()
    if(kind==='unconfirmed'){
      await assert.rejects(f.run(),/local-action-not-confirmed/)
      assert.equal(f.actions.length,1)
    }else{
      await f.run()
      const bad=ax(2,3)
      if(kind==='reset')bad.elements[0].value='0'
      else bad.elements[1].element_token='1-Grid'
      await assert.rejects(f.read(bad,3),/continuity-lost/)
    }
    assert.equal(f.task.verifiedPlan(),false)
  }
})

test('early return after the second action leaves the last one to NEXT with a fresh token',async()=>{
  const f=await pendingAX({approval:({receipt})=>receipt.abort()})
  f.notify()
  await f.run()
  assert.deepEqual(f.issued,[2])
  assert.equal((await f.read(ax(2,2),2)).position,3)
  f.gate(await f.stream.take(3,f.owner.signal))
  await f.send(ax(3,2),2)
  assert.equal((await f.read(ax(4,3),3)).position,4)
  assert.deepEqual(f.writes,['1-Notes','3-Format'])
  assert.ok(f.task.verifiedPlan())
})

test('a late plan missing the first window can still advance during the second native receipt',async()=>{
  const f=await pendingAX()
  assert.equal((await f.read(ax(2,1),1)).position,2)
  f.gate(await f.stream.take(2,f.owner.signal))
  await f.send(ax(3,1),1)
  const active=f.run(2)
  f.notify()
  await active
  assert.deepEqual(f.issued,[3])
  assert.deepEqual(f.actions.map(a=>a.label),['Format'])
  assert.equal((await f.read(ax(4,3),3)).position,4)
  assert.deepEqual(f.writes,['1-Notes','3-Grid'])
  assert.ok(f.task.verifiedPlan())
})

test('withdrawal of the declared binding during the approved reread vetoes the final AXPress',async()=>{
  let visible=true
  const f=await pendingAX({
    authorized:()=>visible,
    sample:n=>{if(n===2)visible=false;return true}
  })
  f.notify()
  await assert.rejects(f.run(),/local-action-not-confirmed/)
  assert.deepEqual(f.issued,[2])
  assert.equal(f.tracker.localCount,0)
  assert.deepEqual(f.actions,[])
})

test('coalesced change notifications get a bounded reread without granting another step',async()=>{
  const f=await pendingAX({sample:n=>{if(n<=3)f.notify();return true}})
  f.notify()
  await f.run()
  assert.equal(f.samples.length,3)
  assert.deepEqual(f.issued,[])
  assert.equal(f.listener.size,0)
  assert.equal(await f.stream.take(2,f.owner.signal),2)
})
