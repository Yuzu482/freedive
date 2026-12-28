// Public SDK only. Every demonstration gets a new authorized app session.
// Gates settle in a defined order, without depending on wall-clock sleeps.
import assert from 'node:assert/strict'
import {test} from 'node:test'
import {createDesktopExperience,createDesktopHost,openDesktop} from '@freedive/core/desktop'

const app='trusted.editor',other='trusted.drawing'
const xy='Check Borders then check Lines',yx='Check Lines then check Borders'
const xFirst='Goals: Check Borders; Check Lines',yFirst='Goals: Check Lines; Check Borders'
const correct=q=>({id:q.id,outcome:'rejected',correction:'order'})
const allow=q=>({id:q.id,outcome:'allowed-once'})
let serial=0

async function run(memory,goal,{answer=allow,finish}={}) {
  const pid=++serial+2500,window=String(pid*2),writes=[],events=[],hints=[],errors=[]
  const rows=['Borders','Lines'].map(label=>({role:'check',label,checked:false,enabled:true,ref:pid+'-'+label}))
  let revision=0,lease=0,pending,latest
  const session=await openDesktop({pid,transport:{
    async request(cmd) {
      const ack={id:cmd.id,ok:true}
      if(cmd.op==='list') return {...ack,windows:[{window,title:'Test page'}]}
      if(cmd.op==='read'){
        lease=++revision
        return {...ack,panel:false,revision,controls:structuredClone(rows)}
      }
      const row=rows.find(item=>item.ref===cmd.ref)
      if(cmd.pid!==pid||cmd.window!==window||cmd.op!=='write'||!row||row.checked||
         !lease||cmd.revision!==lease||cmd.action!=='check'||cmd.checked!==true||
         events.at(-1)?.phase!=='dispatch'||events.at(-1).id!==latest?.id||
         latest.kind!=='action'||!latest.detail.includes(row.label)) {
        errors.push('unexpected write')
        return {...ack,delivered:false}
      }
      lease=0
      row.checked=true
      writes.push(row.label)
      return {...ack,delivered:true}
    },close(){},
  }})
  const host=createDesktopHost({
    session,window,experience:{memory,application:app},
    authorize:t=>t.pid===pid&&t.window===window,
    onOrderHint:h=>hints.push(h),
    approve:async(q,signal)=>{latest=q;return answer(q,signal)},
    audit(event) {
      events.push(event)
      if(event.phase==='finished'&&finish) {
        const callback=finish
        finish=undefined
        pending=callback(host)
      }
    },
  })
  try {
    const result=await host.submit(goal)
    if(pending) await pending
    assert.deepEqual(errors,[])
    assert.deepEqual([result.dispatched,result.receipts,result.verified],Array(3).fill(writes.length))
    return {status:result.status,writes,promotions:hints.length}
  } finally {await host.close();await session.close()}
}

async function teach(memory,goal,n=2) {
  for(let i=0;i<n;i++) {
    const r=await run(memory,goal)
    assert.equal(r.status,'done')
    assert.deepEqual(r.writes,goal===yx?['Lines','Borders']:['Borders','Lines'])
    assert.equal(r.promotions,0)
  }
}

async function probe(memory,expected) {
  // Both requests must succeed, including the one opposing the preference.
  // A cold store must follow the request order in both directions.
  for (const goal of [xFirst,yFirst]) {
    const r=await run(memory,goal)
    const first=goal===xFirst?xy:yx
    assert.equal(r.status,'done')
    assert.deepEqual(r.writes,(expected??first)===xy?['Borders','Lines']:['Lines','Borders'])
    assert.equal(r.promotions,Number(!!expected&&first!==expected))
  }
}

async function suspend(t,memory,goal,kind,respond=allow){
  const paused=Promise.withResolvers(),release=Promise.withResolvers()
  const task=run(memory,goal,{async answer(q,signal){
    if(q.kind===kind){
      paused.resolve({q,signal})
      await release.promise
      return respond(q)
    }
    return allow(q)
  }})
  const resume=()=>{release.resolve();return task}
  t.after(async()=>{await resume()})
  const {q,signal}=await Promise.race([paused.promise,task.then(()=>assert.fail('expected '+kind+' question'))])
  if(kind==='action') assert.ok(q.detail.includes('Lines'))
  return {resume,signal}
}

for(const intervening of ['clear','new-priority']){
  test('P9 two late demonstration confirmations cannot undo '+intervening,async t=>{
    const memory=createDesktopExperience()
    const a=await suspend(t,memory,yx,'done')
    const b=await suspend(t,memory,yx,'done')
    if(intervening==='clear') memory.clear(app)
    else await teach(memory,xy)
    for(const pending of [b,a]){
      const result=await pending.resume()
      assert.deepEqual(result.writes,['Lines','Borders'])
    }
    await probe(memory,intervening==='clear'?undefined:xy)
  })
}

for(const newer of [xy,yx]){
  test('P9 old rejection cannot erase later evidence · '+newer,async t=>{
    const memory=createDesktopExperience()
    await teach(memory,yx)
    const old=await suspend(t,memory,xFirst,'action',correct)
    const rejected=await run(memory,xFirst,{answer:correct})
    assert.deepEqual(rejected,{status:'denied',writes:[],promotions:1})
    await teach(memory,newer)
    const result=await old.resume()
    assert.deepEqual(result.writes,[])
    await probe(memory,newer)
  })
}

for(const command of ['clear','stop','replace']) {
  test('P9 '+command+' during the final audit cannot commit a stale demonstration',async()=>{
    const memory=createDesktopExperience()
    await teach(memory,yx,1)
    let called=false
    const completed=await run(memory,yx,{finish(host){
      called=true
      if(command==='clear') return memory.clear(app)
      if(command==='stop') return host.stop()
      return host.replace('Check Borders') // State already observed, zero further writes.
    }})
    assert.equal(called,true)
    assert.deepEqual(completed.writes,['Lines','Borders'])
    if(command==='clear') await teach(memory,yx,1)
    await probe(memory)
  })
}

test('P9 clearing a different app does not revoke a valid approval in flight',async t=>{
  const memory=createDesktopExperience()
  await teach(memory,yx)
  const old=await suspend(t,memory,xFirst,'action')
  memory.clear(other)
  assert.equal(old.signal.aborted,false)
  assert.deepEqual(await old.resume(),{status:'done',writes:['Lines','Borders'],promotions:1})
  await probe(memory,yx)
})
