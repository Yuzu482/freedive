// Exercise only the installed desktop SDK with its built-in local selector.
// The synthetic app receives no intended labels, predicates or action order.
import assert from 'node:assert/strict'
import {test} from 'node:test'
import {createDesktopHost,openDesktop} from '@freedive/core/desktop'

async function fixture(t,labels) {
  const rows=labels.map(([label,state],i)=>({
    ref:'row'+i, label, enabled:true,
    ...(typeof state==='boolean' ? {role:'check',checked:state} : {role:'text',value:state}),
  }))
  const actions=[], questions=[], events=[]
  let revision=0
  const session=await openDesktop({pid:71,transport:{
    async request(cmd) {
      const ack={id:cmd.id,ok:true}
      if (cmd.op==='list') return {...ack,windows:[{window:'8',title:'Lab'}]}
      if (cmd.op==='read') return {...ack,revision:++revision,panel:false,controls:structuredClone(rows)}
      const row=rows.find(r=>r.ref===cmd.ref)
      assert.equal(cmd.revision,revision)
      if (row.role==='check') {
        assert.equal(cmd.action,'check')
        row.checked=cmd.checked
      } else {
        assert.equal(cmd.action,'fill')
        row.value=cmd.value
      }
      actions.push([row.label,row.checked??row.value])
      rows.reverse()
      return {...ack,delivered:true}
    },close(){},
  }})
  const host=createDesktopHost({session,window:'8',authorize:w=>w.pid===71 && w.window==='8',
    audit:e=>{events.push(e)},
    approve:async q=>{questions.push(q);return {id:q.id,outcome:'allowed-once'}},
  })
  t.after(async()=>{await host.close();await session.close()})
  return {actions,questions,events,submit:goal=>host.submit(goal)}
}

test('shared predicates and opposite states compose on changing control order',async t=>{
  for (const [goal,a,b,c] of [
    ['我希望磁贴和波峰都处于开启状态，并且关闭刻度','磁贴','波峰','刻度'],
    ['I would like both Tides and Ripples to be turned on, and Sandbanks off','Tides','Ripples','Sandbanks'],
  ]) {
    const app=await fixture(t,[[c,true],[b,false],[a,false]])
    const r=await app.submit(goal)
    assert.deepEqual([r.status,r.dispatched,r.verified],['done',3,3],goal)
    assert.deepEqual(app.actions,[[a,true],[b,true],[c,false]])
    const repeat=await app.submit(goal)
    assert.deepEqual([repeat.status,repeat.dispatched,app.questions.filter(q=>q.kind==='action').length],['done',0,3])
  }
})

test('quoted labels are indivisible and draft punctuation cannot generate actions',async t=>{
  const draft='Pearl, and then turn Stones on；然后勾选回声'
  const app=await fixture(t,[['Stones',false],['回声',false],['Foam',false],['Foam and Tide',false],['Tide',false],['代号','']])
  const r=await app.submit('Turn the "Foam and Tide" switch on and 将“'+draft+'”填入「代号」输入框')
  assert.deepEqual([r.status,r.verified],['done',2])
  assert.deepEqual(app.actions,[['Foam and Tide',true],['代号',draft]])
  assert.deepEqual(app.questions.filter(q=>q.kind==='action').map(q=>q.label),['Check Foam and Tide','Fill 代号'])
  assert.match(app.questions[1].detail,/Pearl/)
  assert.doesNotMatch(JSON.stringify(app.events),/Pearl/)
})

test('a report, condition, risky or incomplete goal never authorizes the valid part',async t=>{
  const app=await fixture(t,[['Marks',false],['Branch',true],['纸花',false],['代号','']])
  for (const goal of [
    'Marks is enabled','纸花已勾选','Can you see Marks','看到纸花','Keep Marks on unless Branch is on',
    'I want Marks on and Branch off only if needed','我希望纸花开启但不要改代号',
    'Show Marks and submit','Make sure Marks is enabled and the password field should read "x"',
    'Set 代号 to unquoted','把纸花设为打开，并把代号填成“ ”','I want Marks on and Unknown off',
    'Ensure Marks is enabled and','I want Marks on, and then','将“x”写入「代号」并清空纸花',
  ]) {
    const r=await app.submit(goal)
    assert.equal(r.status,'blocked',goal)
    assert.deepEqual([app.actions.length,app.questions.length],[0,0],goal)
  }
})
