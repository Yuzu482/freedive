// Recovery through the installed public SDK. The in-memory application never
// exposes a planned next step, and records physical writes separately from audit.
import assert from 'node:assert/strict'
import {test} from 'node:test'
import {createDesktopHost,openDesktop} from '@freedive/core/desktop'

const goal='Goal: Check Notes'
const allow=q=>({id:q.id,outcome:'allowed-once'})
const check=(label,ref)=>({role:'check',label,ref,enabled:true,checked:false})
const entry=(label,ref)=>[
  {role:'button',label,ref,enabled:true},
  {...check(label+' active',ref+'-proof'),enabled:false},
]
const counts=r=>[r.status,r.dispatched,r.receipts,r.verified]

async function setup(t,{label='Notes',limit}={}) {
  const [first,proof]=entry('Advanced','private-first')
  const [second,mark]=entry('Show '+label,'private-second')
  const target=check(label,'private-target'), grid=check('Grid','private-grid')
  const controls=[first,proof,grid]
  const questions=[], events=[], writes=[], prompts=[], faults=[]
  let revision=0, lease=0
  const app={
    target,grid,proof,controls,writes,events,questions,
    reroutes(){return events.filter(e=>e.phase==='replanned')},
    decide:allow,
    alternate(){controls.push(second,mark)},
    reroute(){controls.splice(0,2,second,mark)},
    expand(){proof.checked=true;app.alternate()},
    phases(id){return events.filter(e=>e.id===id).map(e=>e.phase)},
  }
  const session=await openDesktop({pid:71,transport:{
    async request(c){
      const ack={id:c.id,ok:true}
      if(c.op==='list')return {...ack,windows:[{title:'private-document',window:'2'}]}
      if(c.pid!==71||c.window!=='2'||app.revoked)faults.push('scope')
      if(c.op==='read'){
        lease=++revision
        const rows=structuredClone(controls)
        return {...ack,revision,controls:revision%2 ? rows : rows.reverse(),panel:!!app.panel}
      }
      const row=controls.find(r=>r.ref===c.ref)
      const q=questions.at(-1), dispatch=events.at(-1)
      if(!lease||c.revision!==lease||!row?.enabled||lease<=q?.revision)faults.push('binding')
      if(q?.kind!=='action'||q.id!==dispatch?.id||dispatch.phase!=='dispatch'||
          !q.label.includes(row?.label))faults.push('approval')
      lease=0
      writes.push({id:dispatch?.id,ref:c.ref})
      if(c.action==='press'&&row===first)app.expand()
      else if(c.action==='press'&&row===second){mark.checked=true;controls.push(target)}
      else if(c.action==='check'&&(row===target||row===grid))row.checked=c.checked
      else faults.push('unexpected action')
      return {...ack,delivered:true}
    },
    close(){},
  }})
  const choose=async request=>{
    prompts.push(request)
    return request.choices.length?'1:1':'done'
  }
  const host=createDesktopHost({
    session,window:'2',timeoutMs:6000,limit,model:choose,planner:choose,
    authorize:t=>!app.revoked&&t.pid===71&&t.window==='2'&&t.title==='private-document',
    async approve(q,signal){questions.push(q);return app.decide(q,signal)},
    audit(e){events.push(e);return app.log?.(e)},
  })
  t.after(async()=>{
    await host.close()
    await session.close()
    assert.deepEqual(faults,[])
    assert.equal(new Set(questions.map(q=>q.id)).size,questions.length)
    assert.equal(new Set(writes.map(w=>w.id)).size,writes.length)
    assert.doesNotMatch(JSON.stringify({events,prompts}),/private-|Advanced active|Notes active/)
    assert.doesNotMatch(JSON.stringify(events),/Advanced|Notes|Grid|注释/)
  })
  return Object.assign(app,{host})
}

function verified(app,result,refs) {
  assert.deepEqual(counts(result),['done',refs.length,refs.length,refs.length])
  assert.deepEqual(app.writes.map(w=>w.ref),refs)
  assert.ok(app.events.filter(e=>e.phase==='finished'&&e.runId===result.runId).length===1)
  for(const {id} of app.writes){
    assert.deepEqual(app.phases(id),['asked','allowed','released','dispatch','receipt','verified'])
  }
  const last=app.questions.at(-1)
  assert.equal(last.kind,'done')
  assert.deepEqual(app.phases(last.id),['asked','allowed'])
  assert.equal(app.events.at(-1).status,'done')
}

function rerouted(app,result,id) {
  assert.deepEqual(app.reroutes().map(e=>e.id),[id])
  if(id)assert.deepEqual(app.phases(id),['asked','allowed','replanned'])
  assert.ok(app.events.every(e=>e.runId===result.runId))
  assert.ok(app.questions.every(q=>q.runId===result.runId))
  assert.deepEqual(counts(app.events.at(-1)),counts(result))
  assert.deepEqual(app.questions.at(-1).history,app.writes.map(w=>app.questions.find(q=>q.id===w.id).label))
}

test('goal recovery replaces an obsolete opener approval before writing the new route',async t=>{
  const app=await setup(t)
  app.decide=q=>{
    if(app.questions.length===1)app.reroute()
    return allow(q)
  }
  const result=await app.host.submit(goal)
  verified(app,result,['private-second','private-target'])
  rerouted(app,result,app.questions[0].id)
  assert.equal(app.target.checked,true)
  assert.equal(app.questions.length,4)
  const [old,replacement]=app.questions
  assert.match(old.label,/Advanced/)
  assert.match(replacement.label,/Show Notes/)
  assert.ok(replacement.revision>old.revision)
  assert.ok(!app.phases(old.id).includes('dispatch'))
  assert.equal(app.writes[0].id,replacement.id)
})

test('goal recovery skips an obsolete button when the target becomes available during review',async t=>{
  const app=await setup(t,{label:'注释'})
  app.decide=q=>{
    if(app.questions.length===1)app.controls.push(app.target)
    return allow(q)
  }
  const result=await app.host.submit('目标：勾选注释')
  verified(app,result,['private-target'])
  rerouted(app,result,app.questions[0].id)
  assert.equal(app.target.checked,true)
  assert.equal(app.questions.length,3)
  assert.match(app.questions[0].label,/Advanced/)
  assert.equal(app.writes[0].id,app.questions[1].id)
  assert.ok(!app.phases(app.questions[0].id).includes('dispatch'))
})

test('goal recovery after a verified dead end retains its receipt and counts every write',async t=>{
  const app=await setup(t)
  const result=await app.host.submit(goal)
  verified(app,result,['private-first','private-second','private-target'])
  rerouted(app,result,undefined)
  assert.ok(app.proof.checked&&app.target.checked)
  assert.equal(app.questions.length,4)
  assert.ok(app.events.findIndex(e=>e.phase==='verified')<
    app.events.findIndex(e=>e.phase==='asked'&&e.id===app.questions[1].id))
})

test('goal recovery cannot treat cancellation, denial or a revoked grant as a stale route',async t=>{
  for(const mode of ['cancelled','rejected','revoked']){
    const app=await setup(t)
    app.decide=q=>{
      app.reroute()
      if(mode==='revoked'){app.revoked=true;return allow(q)}
      return {id:q.id,outcome:mode}
    }
    const result=await app.host.submit(goal)
    assert.notEqual(result.status,'done',mode)
    assert.deepEqual(app.writes,[],mode)
    assert.deepEqual(app.reroutes(),[],mode)
    assert.equal(app.questions.length,1,mode)
  }
})

test('goal recovery cannot transfer an approval or continue after a refusal or withdrawal',async t=>{
  for(const mode of ['denied','wrong-id','revoked','audit','duplicate','panel']){
    const app=await setup(t)
    app.decide=q=>{
      if(app.questions.length===1){
        app.reroute()
        if(mode==='duplicate') app.controls.push(...entry('Show Ｎotes','other'))
        if(mode==='panel')app.panel=true
      }else{
        if(mode==='denied')return {id:q.id,outcome:'rejected'}
        if(mode==='wrong-id')return allow(app.questions[0])
        if(mode==='revoked')app.revoked=true
      }
      return allow(q)
    }
    app.log=e=>!(mode==='audit'&&e.phase==='dispatch')
    const result=await app.host.submit(goal)
    assert.notEqual(result.status,'done',mode)
    assert.deepEqual(app.writes,[],mode)
    assert.equal(app.questions.length,mode==='duplicate'||mode==='panel'?1:2,mode)
    assert.ok(app.reroutes().length<=1,mode)
    if(mode==='audit')assert.equal(result.status,'audit-error')
  }
})

test('goal recovery never tries another button after a missing proof, ambiguous target or exhausted path',async t=>{
  for(const mode of ['unverified','ambiguous','exhausted']){
    const app=await setup(t)
    app.expand=()=>{
      if(mode!=='unverified')app.proof.checked=true
      if(mode!=='exhausted')app.alternate()
      if(mode==='ambiguous')app.controls.push(app.target,check('Ｎotes','other'))
    }
    const result=await app.host.submit(goal)
    assert.notEqual(result.status,'done',mode)
    assert.equal(result.verified,mode==='unverified'?0:1,mode)
    assert.deepEqual(app.writes.map(w=>w.ref),['private-first'],mode)
    assert.equal(app.questions.length,1,mode)
    assert.equal(app.target.checked,false)
    if(mode==='unverified')assert.deepEqual(app.reroutes(),[])
  }
})

test('goal recovery preserves the first proof and the total action limit across route changes',async t=>{
  for(const mode of ['rollback','limit']){
    const app=await setup(t,{limit:mode==='limit'?2:9})
    app.decide=q=>{
      if(mode==='rollback'&&app.questions.length===2)app.proof.checked=false
      return allow(q)
    }
    const result=await app.host.submit(goal)
    assert.notEqual(result.status,'done',mode)
    assert.ok(app.questions.length>=2)
    assert.deepEqual(app.writes.map(w=>w.ref),mode==='rollback'?['private-first']:['private-first','private-second'])
    assert.equal(app.target.checked,false)
  }
})

test('goal recovery retires a pending alternate route when the user changes the task',{timeout:9000},async t=>{
  const app=await setup(t)
  const waiting=Promise.withResolvers(),late=Promise.withResolvers()
  app.decide=(q,signal)=>{
    if(app.questions.length===1)app.reroute()
    if(app.questions.length===2){waiting.resolve({q,signal});return late.promise}
    return allow(q)
  }
  const old=app.host.submit(goal)
  const pending=await Promise.race([waiting.promise,old.then(()=>undefined)])
  assert.ok(pending)
  assert.match(pending.q.label,/Show Notes/)
  const current=app.host.replace('Check Grid')
  late.resolve(allow(pending.q))
  assert.equal((await old).status,'replaced')
  verified(app,await current,['private-grid'])
  assert.ok(pending.signal.aborted)
  assert.ok(app.grid.checked&&!app.target.checked)
  assert.ok(!app.phases(pending.q.id).includes('dispatch'))
})

test('goal recovery refuses a delayed target reusing a reference from the retired route',async t=>{
  const app=await setup(t)
  app.decide=q=>{
    if(app.questions.length===1){
      app.reroute()
      // Grid disappears before the new route starts. Its token is assigned
      // to Notes only when Show Notes reveals a control on a later read.
      app.controls.splice(app.controls.indexOf(app.grid),1)
      app.target.ref=app.grid.ref
    }
    return allow(q)
  }
  const result=await app.host.submit(goal)
  assert.notEqual(result.status,'done')
  assert.equal(result.verified,1)
  assert.deepEqual(app.writes.map(w=>w.ref),['private-second'])
  assert.deepEqual(app.reroutes().map(e=>e.id),[app.questions[0].id])
  assert.equal(app.questions.length,2)
  assert.ok(app.controls.includes(app.target)&&!app.target.checked)
})

test('goal recovery maintains cross-role uniqueness for proof from the previous route',async t=>{
  const app=await setup(t)
  app.decide=q=>{
    if(app.questions.length===2){
      app.controls.push({role:'button',label:'Ａdvanced active',enabled:true,ref:'other'})
    }
    return allow(q)
  }
  const result=await app.host.submit(goal)
  assert.notEqual(result.status,'done')
  assert.equal(result.verified,1)
  assert.equal(app.questions.length,2)
  assert.match(app.questions[1].label,/Show Notes/)
  assert.deepEqual(app.reroutes().map(e=>e.id),[undefined])
  assert.deepEqual(app.writes.map(w=>w.ref),['private-first'])
  assert.ok(app.proof.checked&&!app.target.checked)
})

test('goal recovery stops at either replan boundary when cancelled or the audit cannot commit',async t=>{
  for(const before of [true,false])for(const mode of ['stop','audit']){
    const app=await setup(t)
    if(before)app.decide=q=>{app.reroute();return allow(q)}
    app.log=e=>{
      if(e.phase!=='replanned')return
      if(mode==='audit')return false
      void app.host.stop()
    }
    const result=await app.host.submit(goal)
    const count=before?0:1
    assert.deepEqual(counts(result),[mode==='stop'?'cancelled':'audit-error',count,count,count])
    assert.deepEqual(app.reroutes().map(e=>e.id),[before?app.questions[0].id:undefined])
    assert.equal(app.questions.length,1)
    assert.deepEqual(app.writes.map(w=>w.ref),before?[]:['private-first'])
    assert.equal(app.target.checked,false)
  }
})
