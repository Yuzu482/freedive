import {test} from 'node:test'
import assert from 'node:assert/strict'
import {registerHooks} from 'node:module'
const base=new URL('../src/host/',import.meta.url).href
const hooks=registerHooks({resolve(spec,ctx,next){
  return next(ctx.parentURL?.startsWith(base)&&spec.startsWith('./')&&spec.endsWith('.js')?spec.slice(0,-3)+'.ts':spec,ctx)
}})
const {planFlow,flowCandidates,setValue,validFlowReceipt}=await import('../src/host/flow-plan.ts')
const {AxFlow}=await import('../src/host/ax-flow.ts')
const {StreamExecution,PlanGate}=await import('../src/host/stream-execution.ts')
const {fingerprints}=await import('../src/host/checkbox-tracking.ts')
hooks.deregister()

const target=Object.freeze({title:'Desk',pid:51,window_id:44,bundle:'test',name:'Fixture'})
const rules=[
  {kind:'button',label:'Shape',marker:'Outline active',checked:true},
  {kind:'draft',label:'Caption'},
  {kind:'open',label:'Review',sheet:'Inbox'},
  {kind:'close',label:'Back',sheet:'Inbox',marker:'Reviewed',checked:true},
]
const literal='仅供核对，先保留'
const chain='在 Desk 中先在 Caption 中输入“'+literal+'”，再点击 Review，再点击 Inbox 弹层中的 Back。'
const draft='在 Desk 中先点击 Shape，再在 Caption 中输入“'+literal+'”。'
function ax(id,text,open=false,reviewed=false,shape=false){
  const rows=[
    ['AXButton','Shape'],['AXCheckBox','Outline active',shape?'1':'0'],['AXTextField','Caption',text],
    ['AXButton','Review'],['AXCheckBox','Reviewed',reviewed?'1':'0'],['AXButton','Back Copy'],
    ...(open?[['AXButton','Back']]:[])
  ]
  return {...target,window_title:target.title,snapshot_id:'s'+id,tree_markdown:'AXWindow',
    elements:rows.map(([role,label,value],i)=>({role,label,value,enabled:true,element_index:i,
      element_token:id+'-'+i,frame:{x:100,y:50*i,w:40,h:28},actions:role==='AXButton'?['AXPress']:[]}))}
}
const candidates=flowCandidates(ax(0))
const accepted={allow:()=>true,rules}
const signal=new AbortController().signal
test('only a unique complete phrase, one exact quoted blank draft and an explicitly paired sheet qualify',()=>{
  const plan=planFlow(accepted,target,chain,candidates,true)
  assert.equal(plan.order,'234')
  assert.ok(Object.isFrozen(plan.steps)&&Object.isFrozen(plan.steps[0]))
  assert.equal(plan.steps[0].text,literal)
  assert.ok(!plan.goal.includes(literal))
  assert.equal(planFlow(accepted,target,draft,candidates).order,'12')
  for(const bad of [chain.replace('Desk','DeskA'),chain+'然后提交',chain.replace('Inbox','Other'),
    chain.replace(' Review，再点击',' Shape，再点击'),chain.replace('“','"'),chain.replace(literal,' '),
    chain.replace(literal,'01.2'),chain.replace(literal,'NaN'),chain.replace(literal,'a\u202Eb'),
    '在 Desk 中先点击 Review，再点击 Shape。','在 Desk 中先点击 Shape，再点击 Shape。']){
    assert.equal(planFlow(accepted,target,bad,candidates,true),undefined,bad)
  }
  assert.equal(planFlow(accepted,target,chain,candidates,false),undefined)
  for(const view of [[...candidates,candidates[1]],flowCandidates(ax(1,'existing')),flowCandidates(ax(1,'',true))])
    assert.equal(planFlow(accepted,target,chain,view,true),undefined)
  for(const bad of [{...rules[0],marker:'Caption'},{...rules[0],checked:1},{kind:'button',label:'Shape'},
    {...rules[0],script:'no'},rules[1]]){
    assert.equal(planFlow({...accepted,rules:[bad,...rules.slice(1)]},target,draft,candidates),undefined)
  }
  for(const n of [0,1,2,3]){
    assert.equal(planFlow({...accepted,allow:(_,s,i)=>i!==n},target,chain,candidates,true),undefined)
  }
})
function fixture(goal=chain,options={}){
  let v=1
  const history=[],log=[],forgotten=[],subscribers=new Set(),prompts=[]
  const bump=()=>{v++;for(const cb of subscribers)cb()}
  const focus={current:()=>target,revision:()=>v,subscribe(cb){subscribers.add(cb);return ()=>subscribers.delete(cb)}}
  const policy={...accepted,allowFirst:options.allowFirst,accelerate:true,async check(w,q,signal){
    assert.equal(w,target)
    log.push(q)
    if(q.phase==='apply'&&!options.silent)bump()
    return !signal.aborted&&(options.check?.(q,bump)??true)
  },forget:key=>forgotten.push(key)}
  const plan=planFlow(policy,target,goal,candidates,true)
  const stream=new StreamExecution({mode:options.mode??'independent',adaptive:true,allow:()=>false,
    waitMs:options.waitMs,firstRequest:{compactCommand:true,briefTarget:options.brief}},
    goal,target,2,plan.choices.map((target,i)=>({target,ref:'candidate-'+i})),async(prompt,s,n,report)=>{
      prompts.push(prompt)
      if(options.think)return options.think(report,s,plan)
      let lines=''
      for(const [i,d] of Array.from(options.order??plan.order).entries()){
        report({event:'record',ordinal:i+1,choice:+d})
        lines+=(i+1)+':'+d+'\n'
      }
      report({event:'end'})
      return lines
    },{policy,plan})
  const perm={axFlow:policy,focus,allowSheetButtons:true,allowApp:()=>true,allowPreview:()=>true,
    allow:()=>true,allowWindow:()=>true}
  const flow=new AxFlow(stream,perm,fingerprints(ax(0)),s=>history.push(s))
  const task={stream,get dispatchCount(){return 1+flow.localCount},confirmFocus:async()=>true}
  const root=flow.execute()
  const first=async()=>{
    prompts.push(stream.executorPrompt())
    stream.launch()
    if(options.beforeBind)await options.beforeBind
    stream.bind(stream.parsePair('await fd(2,'+plan.order[0]+')'))
    const gate=root.next().value
    assert.ok(gate instanceof PlanGate)
    assert.equal(root.next(await stream.take(gate.position,signal)).value.name,'cua_driver_native__get_window_state')
  }
  return {plan,flow,task,history,log,prompts,subscribers,forgotten,stream,root,bump,perm,first}
}
test('bad planner or executor selection cannot release even step one',async()=>{
  const f=fixture(chain,{order:'134'})
  await assert.rejects(f.first())
  assert.equal(f.log.length,0)
  const g=fixture()
  g.stream.launch()
  assert.throws(()=>g.stream.bind(g.stream.parsePair('await fd(2,1)')),/invalid-stream-seed/)
  assert.equal(g.log.length,0)
})
test('a stale token, wrong title, ambiguous button, nonempty or secure field cannot be used',async()=>{
  for(const corrupt of [v=>v.snapshot_id='s0',v=>v.elements[2].element_token='0-2',v=>v.window_title='Other',
    v=>v.elements[3].enabled=false,v=>v.elements[2].value=literal,v=>v.elements[2].subrole='AXSecureTextField',
    v=>v.elements[3].actions=[],v=>v.elements[5].label='Review',v=>v.elements[5].label='Back',
    v=>v.elements[2].frame.x=NaN,v=>v.elements[4].value='1']){
    const f=fixture(),view=ax(1)
    await f.first()
    corrupt(view)
    await assert.rejects(f.flow.observe(view,0))
    assert.equal(f.log.length,0)
    assert.equal(f.flow.verified,false)
  }
  const f=fixture(chain,{check:(q,bump)=>{bump();return true}})
  await f.first()
  await assert.rejects(f.flow.observe(ax(1),0))
})

async function begin(f){
  await f.first()
  await f.flow.observe(ax(1),0)
  const req=f.root.next().value
  assert.equal(await f.flow.confirm(),true)
  assert.equal(await f.flow.confirm(),true)
  return req
}
function runner(f,override){
  const events=[],actions=[]
  const hooks={signal,current:()=>true,release:i=>events.push(['release',i]),
    audit:(phase,i)=>events.push([phase,i]),invoke:async call=>{
      actions.push(call.action)
      if(override)return override(call)
      return call.execute(signal,()=>true)
    }}
  return {events,actions,run:receipt=>f.flow.advance(f.task,hooks,receipt??signal)}
}
test('native draft then two one-shot sheet actions stay provisional until exact final readback',async()=>{
  const f=fixture()
  const first=await begin(f)
  assert.equal(first.name,setValue)
  assert.deepEqual(first.args,{pid:51,window_id:44,element_token:'1-2',value:literal})
  for(const text of f.prompts)assert.ok(!text.includes(literal)&&!text.includes('1-2'))
  const r=runner(f)
  f.bump()
  await r.run()
  assert.deepEqual(r.actions.map(a=>a.mode),['open','close'])
  assert.notEqual(r.actions[0].ref,r.actions[1].ref)
  assert.deepEqual(r.events.filter(e=>e[0]==='confirmed'),[['confirmed',2],['confirmed',3]])
  assert.deepEqual(f.history.map(s=>s.phase),['planned'])
  assert.equal(f.flow.localCount,2)
  assert.equal(f.flow.verified,false)
  assert.equal(f.root.next().value.args.include_screenshot,false)
  await f.flow.observe(ax(2,literal,false,true),3)
  const gate=f.root.next().value
  assert.equal(f.flow.verified,false)
  const result=f.root.next(await f.stream.take(gate.position,signal))
  assert.equal(result.done,true)
  assert.equal(f.flow.verified,true)
  assert.deepEqual(result.value.progress.map(p=>p.label),['Caption','Review','Back'])
  f.flow.close()
  assert.equal(f.forgotten[0],f.log[0].flowKey)
  assert.equal(f.subscribers.size,0)
  assert.equal(f.flow.verified,false)
})
test('early AXValue transfers no literal or old token through the local tool arguments',async()=>{
  const f=fixture(draft)
  assert.equal((await begin(f)).name,'cua_driver_native__click')
  const r=runner(f)
  f.bump()
  await r.run()
  assert.equal(r.actions[0].mode,'draft')
  assert.ok(!JSON.stringify(r.actions).includes(literal))
  assert.ok(!JSON.stringify(r.actions).includes('element_token'))
  assert.equal(f.log.find(q=>q.phase==='apply').steps[1].text,literal)
  assert.equal(f.flow.verified,false)
  await assert.rejects(f.flow.observe(ax(2,literal+'!',false,false,true),2))
  assert.equal(f.history.length,1)
})
test('loss before admission falls back to NEXT with new tokens and proof, never coordinates or typing',async()=>{
  const f=fixture(draft)
  await begin(f)
  const r=runner(f)
  await r.run(AbortSignal.abort())
  assert.deepEqual(r.events,[['fallback',2]])
  assert.deepEqual(r.actions,[])
  assert.equal(f.subscribers.size,0)
  f.root.next()
  await f.flow.observe(ax(2,'',false,false,true),1)
  const gate=f.root.next().value
  assert.equal(gate.position,2)
  f.root.next(await f.stream.take(gate.position,signal))
  await f.flow.observe(ax(3,'',false,false,true),1)
  assert.deepEqual(f.root.next().value,{name:setValue,args:{pid:51,window_id:44,element_token:'3-2',value:literal}})
})
test('after admission a denial, permission loss, replacement or failed proof cannot retry',async()=>{
  for(const problem of ['reject','changed','withdraw','native','stale-sheet']){
    const f=fixture(chain,{check:q=>!(problem==='native'&&q.phase==='apply')&&
      !(problem==='stale-sheet'&&q.phase==='sample'&&q.completed===2)})
    await begin(f)
    const r=runner(f,async call=>{
      if(problem==='reject')return false
      if(problem==='changed')f.bump()
      if(problem==='withdraw')f.perm.allowWindow=()=>false
      const ok=await call.execute(signal,()=>true)
      assert.equal(ok,false)
      if(problem==='native'||problem==='stale-sheet')
        assert.equal(await call.execute(signal,()=>true),false)
      return ok
    })
    f.bump()
    await assert.rejects(r.run(),/local-action-not-confirmed/)
    assert.equal(r.actions.length,1)
    assert.equal(f.log.filter(q=>q.phase==='apply').length,['native','stale-sheet'].includes(problem)?1:0)
    assert.equal(f.history.length,1)
    assert.equal(f.flow.localCount,0)
    assert.equal(f.flow.verified,false)
  }
})
test('only a background semantic receipt qualifies, and text needs confirmed AXValue',()=>{
  const click='cua_driver_native__click'
  const result={structuredContent:{route:'accessibility',delivery:{mode:'background'},effect:'confirmed'}}
  for(const name of [click,setValue]){
    assert.equal(validFlowReceipt(name,result),true)
    for(const bad of [{route:'mouse'},{delivery:{mode:'foreground'}},{effect:'failed'}])
      assert.equal(validFlowReceipt(name,{structuredContent:{...result.structuredContent,...bad}}),false)
    assert.equal(validFlowReceipt(name,null),false)
  }
  result.structuredContent.effect='unverifiable'
  assert.equal(validFlowReceipt(click,result),true)
  assert.equal(validFlowReceipt(setValue,result),false)
  assert.equal(validFlowReceipt('cua_driver_native__type_text',result),false)
})

function delayed(goal=chain,opts={}){
  const finish=Promise.withResolvers(),started=Promise.withResolvers(),settled=Promise.withResolvers()
  const f=fixture(goal,{allowFirst:(w,s,instruction)=>w===target && s.label==='Caption' && instruction===chain,
    ...opts,beforeBind:opts.prefix && !opts.code?started.promise:undefined,async think(report,signal,plan){
      const code=opts.code??plan.order
      let text=''
      const line=(d,i)=>{
        text+=(i+1)+':'+d+'\n'
        report({event:'record',ordinal:i+1,choice:Number(d)})
      }
      const n=opts.prefix??0
      for(let i=0;i<n;i++)line(code[i],i)
      started.resolve()
      await finish.promise
      for(let i=n;i<code.length;i++)line(code[i],i)
      report({event:'end'})
      settled.resolve()
      return text
    }})
  return {...f,started:started.promise,async release(){
    finish.resolve()
    await settled.promise
    await new Promise(done=>setImmediate(done))
  }}
}
const turn=()=>new Promise(done=>setImmediate(done))
test('mixed prefix requires a separate per-task grant and independent mode even after all lines arrive',async()=>{
  for(const opts of [{allowFirst:undefined},{allowFirst:()=>false},{allowFirst:()=>{throw Error('denied')}},
    {mode:'lines'},{mode:'complete'}]){
    const f=delayed(chain,{...opts,prefix:3})
    const waiting=f.first()
    await f.started
    await turn()
    assert.equal(f.stream.releaseSource,undefined)
    assert.equal(f.stream.current(),false)
    await f.release()
    await waiting
    assert.equal(f.stream.releaseSource,'settled')
    assert.equal(f.stream.releasedFirstEarly,false)
    assert.equal(f.stream.planReady,true)
    await f.stream.close()
  }
})
test('an exact independent draft can run first but an AX notification and two plan lines cannot release the suffix',async()=>{
  for(const prefix of [0,2]){
    const f=delayed(chain,{prefix,brief:true})
    assert.equal((await begin(f)).name,setValue)
    assert.equal(f.stream.releaseSource,prefix?'line':'independent')
    assert.equal(f.stream.releasedFirstEarly,true)
    assert.equal(f.stream.planReady,false)
    assert.ok(f.prompts.every(t=>!t.includes(literal)&&!t.includes('1-2')))
    assert.match(f.prompts[0],/code 只能是 await fd\(2,N\)，/)
    assert.deepEqual(JSON.parse(f.prompts[0].split('\n').at(-1)),{
      title:'Desk',target:['Caption','draft'],rows:[[1,'Shape','button'],[2,'Caption','draft'],[3,'Review','open']]})
    const r=runner(f)
    f.bump()
    const work=r.run()
    await turn()
    assert.deepEqual(r.events,[['observed',1]])
    assert.deepEqual(r.actions,[])
    await f.release()
    await work
    assert.equal(f.stream.planReady,true)
    assert.deepEqual(r.actions.map(a=>a.mode),['open','close'])
    assert.equal(f.stream.releaseSource,'settled')
    assert.equal(f.stream.releasedFirstEarly,false)
    await f.stream.close()
  }
})
test('an early grant cannot be replaced by a late full plan during approval',async()=>{
  let grant=true
  const f=delayed(draft,{allowFirst:()=>grant})
  await begin(f)
  grant=false
  await f.release()
  assert.equal(f.stream.planReady,true)
  assert.equal(f.stream.current(),false)
  assert.equal(f.stream.reconcileFirst,false)
  assert.equal(f.flow.verified,false)
  await f.stream.close()
})
test('late conflict or timeout leaves only the freshly verified prefix and no second mutation',async()=>{
  for(const opts of [{code:'134'},{code:'243'},{code:'23'},{waitMs:0}]){
    const f=delayed(chain,opts)
    await begin(f)
    const r=runner(f)
    f.bump()
    const work=r.run(AbortSignal.abort())
    await work
    if(opts.code)await f.release()
    assert.equal(f.stream.reconcileFirst,!!opts.code)
    assert.equal(f.root.next().value.args.include_screenshot,false)
    await f.flow.observe(ax(2,literal),1)
    const gate=f.root.next().value
    assert.equal(gate.position,2)
    await assert.rejects(f.stream.take(gate.position,signal))
    if(!opts.code)await f.release()
    assert.equal(f.stream.reconcileFirst,true)
    assert.deepEqual(f.history.at(-1).progress.map(p=>p.label),['Caption'])
    assert.deepEqual(r.actions,[])
    assert.equal(f.flow.verified,false)
    assert.equal(f.stream.current(),false)
    await f.stream.close()
  }
})
test('cancelled, conflicting or stale early work cannot masquerade as verified progress',async()=>{
  const f=delayed()
  await begin(f)
  f.stream.stop()
  await f.release()
  assert.equal(f.stream.current(),false)
  assert.equal(f.stream.reconcileFirst,false)
  assert.ok(!f.flow.verified)
  const g=delayed(chain,{code:'134'})
  await begin(g)
  await g.release()
  g.root.next()
  await assert.rejects(g.flow.observe(ax(1,literal),1))
  assert.equal(g.history.at(-1).progress.length,0)
  const h=delayed(chain,{prefix:1,code:'134',mode:'complete'})
  const failed=assert.rejects(h.first())
  await h.started
  await h.release()
  await failed
  assert.equal(h.stream.reconcileFirst,false)
})


test('pending planner failure aborts the AX continuation even if native sampling has started',async()=>{
  const f=delayed(chain,{code:'243'})
  await begin(f)
  f.bump()
  const r=runner(f)
  const work=r.run()
  await turn()
  assert.deepEqual(r.events,[['observed',1]])
  await f.release()
  await work
  assert.deepEqual(r.events,[['observed',1],['fallback',2]])
  assert.equal(f.stream.reconcileFirst,true)
  assert.deepEqual(r.actions,[])
  assert.equal(f.flow.localCount,0)
  assert.equal(f.subscribers.size,0)
  f.root.next()
  await f.flow.observe(ax(2,literal),1)
  const gate=f.root.next().value
  await assert.rejects(f.stream.take(gate.position,signal))
  assert.equal(f.history.at(-1).progress.length,1)
  assert.equal(f.stream.finished,false)
  await f.stream.close()
})
test('an early sheet opening still requires a fresh native token and full plan before closing',async()=>{
  const goal='在 Desk 中先点击 Review，再点击 Inbox 弹层中的 Back。'
  const f=delayed(goal,{allowFirst:(w,s)=>w===target && s.kind==='open' && s.sheet==='Inbox'})
  const req=await begin(f)
  assert.equal(req.args.element_token,'1-3')
  assert.equal(f.stream.releaseSource,'independent')
  assert.equal(f.stream.planReady,false)
  assert.equal(f.root.next().value.args.include_screenshot,false)
  await f.flow.observe(ax(2,undefined,true),1)
  const gate=f.root.next().value
  assert.equal(f.history.at(-1).progress[0].label,'Review')
  const next=f.stream.take(gate.position,signal)
  await turn()
  assert.equal(f.stream.releasedFirstEarly,true)
  await f.release()
  assert.equal(f.root.next(await next).value.args.include_screenshot,false)
  await f.flow.observe(ax(3,undefined,true),1)
  assert.equal(f.root.next().value.args.element_token,'3-6')
  assert.equal(f.stream.releaseSource,'settled')
  assert.equal(f.stream.releasedFirstEarly,false)
  f.flow.close()
  await f.stream.close()
})
test('an independent prefix cannot bypass a revoked action policy, a foreign choice or a stale AX token',async()=>{
  for(const kind of ['permission','choice','revision']){
    const f=delayed()
    if(kind==='choice'){
      f.stream.launch()
      await f.started
      assert.throws(()=>f.stream.bind(f.stream.parsePair('await fd(2,3)')),/invalid-stream-seed/)
      assert.equal(f.stream.releasedFirstEarly,false)
      assert.equal(f.stream.reconcileFirst,false)
    }else{
      await f.first()
      assert.equal(f.stream.releasedFirstEarly,true)
      if(kind==='permission'){
        f.perm.axFlow.allow=()=>false
        assert.equal(f.stream.current(),false)
        await f.flow.observe(ax(1),0)
        assert.throws(()=>f.root.next(),/unconfirmed-control-flow/)
      }else{
        await assert.rejects(f.flow.observe(ax(0),0))
      }
    }
    assert.ok(!f.flow.verified && !f.flow.localCount)
    assert.ok(!f.log.some(q=>q.phase==='apply'))
    await f.release()
    await f.stream.close()
  }
})

