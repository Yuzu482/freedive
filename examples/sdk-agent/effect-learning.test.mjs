import assert from 'node:assert/strict'
import {test} from 'node:test'
import {createDesktopHost,createDesktopKernel,createEffectLearning,openDesktop} from '@freedive/core/desktop'

const check = {action:'check',label:'Grid',checked:true}
const fill = {action:'fill',label:'Filter Projects',value:'draft-local',
  result:{role:'list',label:'Projects',test:'filter',value:'draft-local'}}
const instruction = 'Check Grid'

// A disposable transport responds to actual SDK requests, without sending
// events or private arguments to the learning component directly.
async function fixture(t,learning,{host=false,effect=check,extras=[]}={}) {
  const grid = {role:'check',ref:'toggle',label:'Grid',enabled:true,checked:false}
  const field = {role:'text',ref:'field',label:fill.label,enabled:true,value:''}
  const apply = {role:'button',ref:'apply',label:'Apply',enabled:true}
  const projects = {ref:'projects',role:'list',label:'Projects',items:['draft-local','another-private-item'],
    selected:[],selectionKnown:true,complete:true}
  const calls=[],audit=[],questions=[],prompts=[]
  const validity = new AbortController()
  let revision=0
  const app = {
    grid,field,projects,calls,audit,questions,prompts,
    write(command) {
      if (command.action === 'check') grid.checked = command.checked
      else if (command.action === 'press') grid.checked = true
      else {
        field.value = command.value
        projects.items = [command.value]
      }
    },
  }
  const session = await openDesktop({pid:71,transport:{
    async request(command) {
      const {id,op} = command
      calls.push(op)
      if (op === 'list') return {id,ok:true,windows:[{window:'2',title:'Private document'}]}
      if (op === 'read') return {id,ok:true,revision:++revision,panel:false,
        controls:structuredClone([grid,field,apply,...extras]),...(command.observeRegions ? {regions:structuredClone([projects])} : {})}
      app.write(command)
      return {id:app.dropReceipt ? id+1 : id,ok:true,delivered:true}
    },
    close() {},
  }})
  const options = {
    session,window:'2',learning,authorize:() => true,invalidated:validity.signal,
    model:async view => {
      prompts.push(view)
      return view.choices.length ? '1:1' : 'done'
    },
    async approve(q) {
      questions.push(q.kind)
      await app.onAsk?.(q.kind)
      return {id:q.id,outcome:app.refuse === q.kind ? 'rejected' : 'allowed-once'}
    },
    audit(event) {audit.push(event);return app.onAudit?.(event)},
  }
  const kernel = host ? createDesktopHost(options) : createDesktopKernel({...options,actions:[effect]})
  t.after(async () => {
    await kernel.close()
    await session.close()
    assert.doesNotMatch(JSON.stringify({learning,audit,prompts}),
      /Private document|another-private-item|draft-local|prediction|support|consistent|confidence|halfLifeMs|adaptive/)
    assert.doesNotMatch(JSON.stringify(prompts),/verdict|ineffective|partial/)
  })
  app.submit = () => kernel.submit(host ? instruction : 'Exercise the pinned effect')
  app.revoke = () => validity.abort()
  app.stop = kernel.stop
  return app
}

test('multi-indicator learning respects the full condition set, ignores order and never votes for a skip',async t=>{
  const learning=createEffectLearning()
  const a={label:'Grid',checked:true}, b={label:'Rulers',checked:true}
  const effect={action:'press',label:'Apply',requirePress:true,expectAll:[a,b]}
  for (const mode of ['complete','complete','complete','skip','missing-approval','partial']) {
    const other={ref:'other',role:'check',label:'Rulers',enabled:false,checked:mode==='skip'}
    const app=await fixture(t,learning,{effect,extras:[other]})
    app.grid.checked=mode==='skip'
    app.write=()=>{app.grid.checked=true;other.checked=mode!=='partial'}
    if (mode==='missing-approval') app.refuse='action'
    if (mode!=='complete') assert.equal(learning.predict(effect).prediction,'success')
    const r=await app.submit()
    if (mode==='complete') assert.equal(r.status,'done')
    if (mode==='skip'||mode==='missing-approval') {
      assert.equal(r.dispatched,0)
      assert.equal(learning.count(),3)
    }
    if (mode==='partial') assert.equal(r.status,'unverified')
  }
  assert.equal(learning.predict({action:'press',label:'Apply',expect:a}).support,0)
  assert.equal(learning.predict({...effect,expectAll:[a,{...b,checked:false}]}).support,0)
  assert.deepEqual(learning.predict({...effect,requirePress:false,expectAll:[b,a]}),
    {support:4,success:3,partial:1,ineffective:0,consistent:false,prediction:'unknown'})
})

test('effect learning counts independent sessions, retracts on a counterexample and never grants approval', async t => {
  const memory = createEffectLearning()
  const other = createEffectLearning()
  for (let i=0;i<3;i++) {
    const app = await fixture(t,memory,{host:i===1})
    assert.equal(memory.predict(check).prediction,'unknown')
    assert.equal((await app.submit()).verified,1)
    app.grid.checked = false
    assert.equal((await app.submit()).verified,1)
    assert.equal(memory.count(),i+1)
  }
  assert.deepEqual(memory.predict(check),{
    support:3,success:3,ineffective:0,partial:0,consistent:true,prediction:'success',
  })
  assert.ok(Object.isFrozen(memory.predict(check)))
  assert.equal(other.predict(check).support,0)
  assert.equal(memory.predict({...check,checked:false}).support,0)
  assert.equal(memory.predict({...check,label:'Other'}).support,0)
  const denied = await fixture(t,memory)
  denied.refuse = 'action'
  assert.equal((await denied.submit()).status,'denied')
  assert.ok(!denied.calls.includes('write'))
  assert.equal(memory.count(),3)
  const failed = await fixture(t,memory)
  failed.write = () => {}
  assert.equal((await failed.submit()).status,'unverified')
  assert.equal(failed.audit.at(-1).verdict,'ineffective')
  assert.deepEqual(memory.predict(check),{
    support:4,success:3,ineffective:1,partial:0,consistent:false,prediction:'unknown',
  })
})

test('a same-session contradiction can invalidate a prediction without double counting', async t => {
  const memory = createEffectLearning()
  const last = await fixture(t,memory)
  for (const app of [await fixture(t,memory),await fixture(t,memory),last]) {
    assert.equal((await app.submit()).status,'done')
  }
  assert.equal(memory.predict(check).consistent,true)
  last.grid.checked=false
  last.write=()=>{}
  assert.equal((await last.submit()).status,'unverified')
  assert.equal(memory.predict(check).consistent,false)
  assert.equal(memory.predict(check).prediction,'unknown')
  assert.equal(memory.count(),3)
})

test('effect confidence decays at readback time and same-session retries never refresh it',async t=>{
  let now=0
  const memory=createEffectLearning({now:()=>now,halfLifeMs:1000})
  const last=await fixture(t,memory)
  for (const app of [await fixture(t,memory),await fixture(t,memory),last])
    assert.equal((await app.submit()).verified,1)
  assert.equal(memory.confidence(check),1)
  now=500
  assert.ok(Math.abs(memory.confidence(check)-Math.SQRT1_2)<1e-12)
  assert.equal(memory.predict(check).prediction,'success')
  last.grid.checked=false
  assert.equal((await last.submit()).verified,1)
  now=1000
  assert.equal(memory.predict(check).prediction,'unknown')
  assert.equal(memory.confidence(check),0)
  now=3999
  assert.equal(memory.predict(check).support,3)
  now=4000
  assert.equal(memory.predict(check).support,0)
  last.grid.checked=false
  assert.equal((await last.submit()).verified,1)
  assert.equal(memory.count(),3)
  assert.equal(memory.predict(check).support,0)
})

test('a fresh third session cannot rescue two very old votes or renew them at approval',async t=>{
  let now=0
  const memory=createEffectLearning({now:()=>now,halfLifeMs:1000})
  for (let i=0;i<2;i++) assert.equal((await (await fixture(t,memory)).submit()).verified,1)
  now=3000
  const app=await fixture(t,memory)
  app.onAsk=kind=>{if(kind==='done') now=3100}
  assert.equal((await app.submit()).verified,1)
  assert.equal(now,3100)
  assert.equal(memory.predict(check).support,3)
  assert.equal(memory.predict(check).prediction,'unknown')
  now=7000
  assert.equal(memory.predict(check).support,0)
})

test('a same-session counterexample requires three independent new votes to restore trust',async t=>{
  let now=0
  const memory=createEffectLearning({now:()=>now,halfLifeMs:1000})
  const first=await fixture(t,memory)
  for (const app of [first,await fixture(t,memory),await fixture(t,memory)])
    assert.equal((await app.submit()).verified,1)
  now=100
  first.grid.checked=false
  first.write=()=>{}
  assert.equal((await first.submit()).status,'unverified')
  assert.equal(memory.confidence(check),0)
  now=200
  const retry=await fixture(t,memory)
  for(let i=0;i<3;i++){
    retry.grid.checked=false
    assert.equal((await retry.submit()).verified,1)
    assert.equal(memory.predict(check).prediction,'unknown')
  }
  assert.equal(memory.count(),4)
  assert.equal((await (await fixture(t,memory)).submit()).verified,1)
  assert.equal(memory.predict(check).prediction,'unknown')
  assert.equal((await (await fixture(t,memory)).submit()).verified,1)
  assert.equal(memory.predict(check).prediction,'success')
  assert.equal(memory.predict(check).support,3)
  now=4200
  assert.equal(memory.predict(check).support,0)
})

test('an application can change its response and the new prediction grants no authority',async t=>{
  let now=0
  const memory=createEffectLearning({now:()=>now,halfLifeMs:1000})
  for(let i=0;i<3;i++) assert.equal((await (await fixture(t,memory)).submit()).verified,1)
  now=3900
  for(let i=1;i<=3;i++){
    const app=await fixture(t,memory)
    app.write=()=>{}
    assert.equal((await app.submit()).status,'unverified')
    assert.equal(memory.predict(check).prediction,i===3?'ineffective':'unknown')
    if(i===1){
      assert.equal(memory.predict(check).support,4)
      now=4000
      assert.equal(memory.predict(check).support,1)
      assert.equal(memory.confidence(check),0)
    }
  }
  assert.equal(memory.predict(check).ineffective,3)
  assert.equal(memory.count(),6)
  const current=await fixture(t,memory)
  assert.equal((await current.submit()).verified,1)
  assert.deepEqual(current.questions,['action','done'])
  assert.equal(memory.predict(check).prediction,'unknown')
})

test('clock faults cancel held samples and a revoking clock cannot teach after final audit',async t=>{
  let now=100
  const memory=createEffectLearning({now:()=>now})
  assert.equal((await (await fixture(t,memory)).submit()).verified,1)
  now=50
  assert.equal(memory.predict(check).support,0)
  assert.equal(memory.count(),0)
  for(const fault of ['clear','revoke','nan','throw']){
    let app
    const scoped=createEffectLearning({now:()=>{
      if(fault==='clear') scoped.clear()
      if(fault==='revoke') app.revoke()
      if(fault==='nan') return NaN
      if(fault==='throw') throw Error('clock offline')
      return 0
    }})
    app=await fixture(t,scoped)
    const result=await app.submit()
    if(fault!=='revoke') assert.equal(result.verified,1)
    assert.equal(scoped.count(),0)
  }
})

async function delayedCompletion(t,later) {
  let now=0
  const memory=createEffectLearning({now:()=>now,halfLifeMs:1000,adaptive:true})
  const older=await fixture(t,memory)
  const waiting=Promise.withResolvers(),release=Promise.withResolvers()
  older.onAsk=kind=>{
    if(kind==='done'){
      waiting.resolve()
      return release.promise
    }
  }
  const result=older.submit()
  await waiting.promise
  try {
    now=later
    for(let i=0;i<3;i++){
      const app=await fixture(t,memory)
      app.write=()=>{}
      assert.equal((await app.submit()).status,'unverified')
    }
    assert.equal(memory.predict(check).prediction,'ineffective')
  } finally {release.resolve()}
  assert.equal((await result).verified,1)
  assert.equal(memory.count(),3)
  assert.equal(memory.predict(check).prediction,'ineffective')
  assert.equal(memory.halfLifeMs(check),1000)
}

test('an old completion arriving after three newer votes cannot veto the new behavior',t=>delayedCompletion(t,5000))
test('out-of-order approvals within one clock tick cannot change newer evidence',t=>delayedCompletion(t,0))

test('a stop at the finishing audit vetoes effect learning for either verdict',async t=>{
  for (const success of [true,false]) {
    const memory=createEffectLearning()
    const app=await fixture(t,memory)
    if (!success) app.write=()=>{}
    app.onAudit=event=>{if (event.phase==='finished') void app.stop()}
    await app.submit()
    assert.equal(memory.count(),0)
  }
})

test('stable independent sessions lengthen only their own action and never re-age old votes',async t=>{
  let now=0
  const options={now:()=>now,halfLifeMs:1000,adaptive:true}
  const stable=createEffectLearning(options),other=createEffectLearning(options)
  const fixed=createEffectLearning({...options,adaptive:false})
  const press={action:'press',label:'Apply',expect:{label:'Grid',checked:true}}
  for(let i=1;i<=8;i++){
    for(const memory of [stable,fixed]){
      const app=await fixture(t,memory)
      assert.equal((await app.submit()).verified,1)
      assert.deepEqual(app.questions,['action','done'])
    }
    assert.equal(stable.halfLifeMs(check),i>=8?3000:i>=4?2000:1000)
    assert.equal(fixed.halfLifeMs(check),1000)
    if(i<=3) for(const [memory,effect] of [[stable,press],[other,check]])
      assert.equal((await (await fixture(t,memory,{effect})).submit()).verified,1)
  }
  now=1500
  assert.equal(stable.predict(check).prediction,'success')
  assert.ok(Math.abs(stable.confidence(check)-Math.SQRT1_2)<1e-12)
  for(const [memory,effect] of [[stable,press],[other,check],[fixed,check]]){
    assert.equal(memory.halfLifeMs(effect),1000)
    assert.equal(memory.predict(effect).prediction,'unknown')
  }
  for(const [time,support] of [[4000,5],[8000,1],[12000,0]]){
    now=time
    assert.equal(stable.predict(check).support,support)
  }
  assert.equal(stable.halfLifeMs(check),1000)
  assert.equal(stable.count(),11)
  const changed=await fixture(t,stable)
  changed.write=()=>{}
  assert.equal((await changed.submit()).status,'unverified')
  assert.equal(stable.halfLifeMs(check),1000)
  assert.equal(stable.predict(check).support,1)
})

test('a longer half-life earned by the fourth vote cannot rescue three weak votes',async t=>{
  let now=0
  const memory=createEffectLearning({now:()=>now,halfLifeMs:1000,adaptive:true})
  for(let i=0;i<3;i++)assert.equal((await (await fixture(t,memory)).submit()).verified,1)
  now=3000
  assert.equal((await (await fixture(t,memory)).submit()).verified,1)
  assert.equal(memory.halfLifeMs(check),2000)
  // Three 1/8 weights and one fresh vote are below the 1.5 threshold.
  assert.equal(memory.predict(check).support,4)
  assert.equal(memory.predict(check).prediction,'unknown')
  now=4000
  assert.equal(memory.predict(check).support,1)
})

test('duplicate votes, cancelled actions and failed audits cannot train the half-life',async t=>{
  let now=0
  const memory=createEffectLearning({now:()=>now,halfLifeMs:1000,adaptive:true})
  const repeated=await fixture(t,memory)
  for(const app of [repeated,await fixture(t,memory),await fixture(t,memory)])
    assert.equal((await app.submit()).verified,1)
  now=900
  for(let i=0;i<5;i++){
    repeated.grid.checked=false
    assert.equal((await repeated.submit()).verified,1)
  }
  const denied=await fixture(t,memory)
  denied.refuse='action'
  assert.equal((await denied.submit()).dispatched,0)
  const failure=await fixture(t,memory)
  failure.onAudit=e=>e.phase!=='finished'
  assert.equal((await failure.submit()).status,'audit-error')
  now=1000
  assert.equal(memory.halfLifeMs(check),1000)
  assert.equal(memory.predict(check).prediction,'unknown')
  assert.equal(memory.count(),3)
  assert.equal((await (await fixture(t,memory)).submit()).verified,1)
  assert.equal(memory.halfLifeMs(check),2000)
  memory.clear()
  assert.equal(memory.halfLifeMs(check),1000)
  assert.equal(memory.count(),0)
})

test('a repeated contradiction from existing voters withdraws trust without compounding the penalty',async t=>{
  let now=0
  const memory=createEffectLearning({now:()=>now,halfLifeMs:1000,adaptive:true})
  const repeated=[await fixture(t,memory),await fixture(t,memory)]
  for(const app of [...repeated,await fixture(t,memory),await fixture(t,memory)])
    assert.equal((await app.submit()).verified,1)
  for(const app of repeated){
    app.grid.checked=false
    app.write=()=>{}
    now+=10
    assert.equal((await app.submit()).status,'unverified')
    assert.equal(memory.count(),4)
    assert.equal(memory.halfLifeMs(check),500)
    assert.equal(memory.predict(check).prediction,'unknown')
  }
  for(let i=1;i<=4;i++){
    assert.equal((await (await fixture(t,memory)).submit()).verified,1)
    assert.equal(memory.predict(check).prediction,i<3?'unknown':'success')
    assert.equal(memory.halfLifeMs(check),i<4?500:1000)
  }
})

test('repeated independent reversals shorten the horizon without lowering the three-vote gate',async t=>{
  let now=0
  const memory=createEffectLearning({now:()=>now,halfLifeMs:1000,adaptive:true})
  for(let i=0;i<4;i++)assert.equal((await (await fixture(t,memory)).submit()).verified,1)
  now=100
  const contrary=await fixture(t,memory)
  contrary.write=()=>{}
  assert.equal((await contrary.submit()).status,'unverified')
  assert.equal(memory.halfLifeMs(check),500)
  for(let i=1;i<=3;i++){
    assert.equal((await (await fixture(t,memory)).submit()).verified,1)
    assert.equal(memory.predict(check).prediction,i<3?'unknown':'success')
    assert.equal(memory.halfLifeMs(check),250)
  }
  now=350
  assert.equal(memory.predict(check).prediction,'unknown')
  now=1100
  assert.equal(memory.predict(check).support,0)
  assert.equal(memory.halfLifeMs(check),1000)
})

test('a press and its expected indicator are distinct from a direct checkbox operation', async t => {
  const memory = createEffectLearning()
  const effect = {action:'press',label:'Apply',expect:{label:'Grid',checked:true}}
  assert.equal((await (await fixture(t,memory,{effect})).submit()).verified,1)
  assert.equal(memory.predict(effect).success,1)
  assert.equal(memory.predict(check).support,0)
  for (const expect of [{label:'Other',checked:true},{label:'Grid',checked:false}]) {
    assert.equal(memory.predict({...effect,expect}).support,0)
  }
})

test('field-only, filtered and partial effects have distinct evidence and no literal index', async t => {
  const memory = createEffectLearning()
  const actual = await fixture(t,memory,{effect:fill})
  actual.write = command => {actual.field.value=command.value}
  const result = await actual.submit()
  assert.equal(result.status,'unverified')
  assert.equal(result.verified,0)
  assert.equal(actual.audit.at(-1).verdict,'partial')
  assert.equal(memory.predict(fill).partial,1)
  assert.equal(memory.predict({...fill,result:undefined}).support,0)
  assert.equal(memory.predict({...fill,result:{...fill.result,label:'Other'}}).support,0)
  assert.equal(memory.predict({...fill,result:{...fill.result,test:'contains'}}).support,0)
  const another = {...fill,value:'different',result:{...fill.result,value:'different'}}
  assert.deepEqual(memory.predict(another),memory.predict(fill))
  const good=await fixture(t,memory,{effect:fill})
  assert.equal((await good.submit()).status,'done')
  assert.equal(good.audit.find(e=>e.phase==='verified').verdict,'success')
  assert.equal(memory.predict(fill).success,1)
  assert.equal(memory.predict(fill).prediction,'unknown')
})

test('unknown evidence, no-op, refused completion, lost delivery and audit failure cannot teach', async t => {
  const memory = createEffectLearning()
  const noop = await fixture(t,memory)
  noop.grid.checked=true
  assert.equal((await noop.submit()).dispatched,0)
  const lost = await fixture(t,memory)
  lost.dropReceipt=true
  assert.equal((await lost.submit()).receipts,0)
  const replaced = await fixture(t,memory)
  replaced.write = () => {replaced.grid.ref='new';replaced.grid.checked=true}
  assert.equal((await replaced.submit()).verified,0)
  const refused = await fixture(t,memory)
  refused.refuse='done'
  assert.notEqual((await refused.submit()).status,'done')
  const broken = await fixture(t,memory)
  broken.onAudit = event => event.phase !== 'finished'
  assert.equal((await broken.submit()).status,'audit-error')
  assert.equal(memory.count(),0)
})

test('interference, cancellation and revoked authorization suppress samples even after a receipt', async t => {
  const memory = createEffectLearning()
  const noise = await fixture(t,memory)
  noise.write = () => {noise.grid.checked=true;noise.field.value='unrelated'}
  assert.equal((await noise.submit()).verified,1)
  assert.equal(memory.count(),0)
  const cancelled = await fixture(t,memory)
  cancelled.onAudit = event => {if (event.phase==='verified') void cancelled.stop()}
  assert.equal((await cancelled.submit()).status,'cancelled')
  assert.equal(memory.count(),0)
  const revoked = await fixture(t,memory)
  revoked.onAudit = event => {if (event.phase==='finished') revoked.revoke()}
  assert.equal((await revoked.submit()).verified,1)
  assert.equal(memory.count(),0)
  const failed = await fixture(t,memory)
  failed.write = () => {}
  failed.onAudit = event => event.phase !== 'finished'
  assert.equal((await failed.submit()).status,'audit-error')
  assert.equal(failed.audit.at(-1).verdict,'ineffective')
  assert.equal(memory.count(),0)
})

test('clear cancels pending learning tickets and deferred samples without changing the action path', async t => {
  const memory = createEffectLearning()
  const baseline = await fixture(t,undefined)
  assert.equal((await baseline.submit()).status,'done')
  for (const point of ['action','finished']) {
    const app = await fixture(t,memory)
    app.onAsk = kind => {if (point===kind) memory.clear()}
    app.onAudit = event => {if (event.phase===point) memory.clear()}
    assert.equal((await app.submit()).status,'done')
    assert.equal(memory.count(),0)
    assert.deepEqual(app.calls,baseline.calls)
    assert.deepEqual(app.questions,baseline.questions)
    assert.equal(app.prompts.length,baseline.prompts.length)
  }
  assert.equal((await (await fixture(t,memory)).submit()).status,'done')
  assert.equal(memory.count(),1)
  memory.clear()
  assert.equal(memory.predict(check).support,0)
  assert.equal(memory.count(),0)
})
