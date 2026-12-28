// Only the public desktop API. None of the requests below names a device
// reference or gives the host a list of actions.
import assert from 'node:assert/strict'
import {test} from 'node:test'
import {createDesktopHost,openDesktop} from '@freedive/core/desktop'

const check=(label,ref='control',enabled=true)=>({role:'check',ref,label,enabled,checked:false})
const field=(label,value='')=>({role:'text',ref:'editor',label,enabled:true,value})

async function windowFor(t,rows) {
  const app={rows,questions:[],writes:[],requests:[],issues:[],events:[],hints:[]}
  let revision=0
  const session=await openDesktop({pid:61,transport:{
    async request(c) {
      const ack={id:c.id,ok:true}
      if (c.op==='list') return {...ack,windows:[{window:'7',title:'private-title'}]}
      assert.equal(c.window,'7')
      if (c.op==='read') return {...ack,revision:++revision,panel:false,controls:structuredClone(rows)}
      app.writes.push(c)
      assert.equal(c.revision,revision)
      const target=rows.find(r=>r.ref===c.ref)
      assert.equal(target?.enabled,true)
      if (c.action==='check') target.checked=c.checked
      else { assert.equal(c.action,'fill'); target.value=c.value }
      rows.reverse()
      return {...ack,delivered:true}
    },close(){},
  }})
  const host=createDesktopHost({session,window:'7',authorize:w=>w.pid===61 && w.window==='7',
    model:async req=>{app.requests.push(req);return req.choices.length?'1:1':'done'},
    approve:async q=>{
      app.questions.push(q)
      app.onAsk?.(q)
      return {id:q.id,outcome:'allowed-once'}
    },
    onIssue:issue=>app.issues.push(issue),audit(e){app.events.push(e)},
    onClarification:hint=>app.hints.push(hint),
  })
  t.after(async()=>{
    await host.close()
    await session.close()
    assert.doesNotMatch(JSON.stringify([app.events,app.requests,app.hints]),/private-|other value|secret|password|api_key/iu)
  })
  app.run=goal=>host.submit(goal)
  return app
}

test('public host grounds whole concepts across locales, decorations and reordered controls',async t=>{
  for (const [goal,label] of [
    ['Enable the line numbers checkbox','显示行号'],
    ['勾选行号','Show Line Numbers (&L)'],
    ['勾选自动换行','Soft Wrap'],
    ['Enable word wrap','开启自动折行'],
    ['勾选参考线','Show Guides'],
    ['Enable the mineral lattice checkbox','Show Mineral Lattice'],
    ['启用颗粒边界','显示颗粒边界'],
    ['Turn on the color zones switch','Show Color Zones'],
    ['请把网格选项打开','Grid'],
  ]) {
    const target=check(label)
    const app=await windowFor(t,[check('Relative line numbers','relative'),check('Grid lines','lines'),
      check('Line number color','color'),check('Hide Guides','inverse'),target])
    const r=await app.run(goal)
    assert.deepEqual([r.status,r.dispatched,r.verified,target.checked],['done',1,1,true],goal)
    assert.deepEqual(app.writes.map(c=>c.ref),['control'])
    assert.deepEqual(app.requests[0].choices,['Check '+label])
    assert.equal(app.questions[0].label,'Check '+label)
    const second=await app.run(goal)
    assert.deepEqual([second.status,second.dispatched,app.writes.length],['done',0,1],goal)
  }
})

test('a field binds by role and public label without exposing draft data or other values',async t=>{
  const target=field('标题：')
  const app=await windowFor(t,[{...field('Other','other value'),ref:'hidden'},target])
  const r=await app.run('Type "private-blue" into the title field')
  assert.deepEqual([r.status,r.verified,target.value],['done',1,'private-blue'])
  assert.equal(app.questions[0].label,'Fill 标题：')
  assert.deepEqual(app.requests[0].choices,['Fill 标题：'])
  assert.equal((await app.run('Type "private-green" into the title field')).status,'blocked')
  assert.equal(app.writes.length,1)
})

test('a negative state is proved on the named positive control, never inferred from an inverse',async t=>{
  const target={...check('显示行号'),checked:true}
  const inverse=check('Hide Line Numbers','inverse')
  const app=await windowFor(t,[inverse,target])
  const r=await app.run('Turn off line numbers')
  assert.deepEqual([r.status,r.dispatched,r.receipts,r.verified],['done',1,1,1])
  assert.deepEqual([target.checked,inverse.checked],[false,false])
  assert.deepEqual(app.writes.map(c=>[c.ref,c.checked]),[['control',false]])
  assert.equal(app.questions[0].label,'Uncheck 显示行号')
  assert.equal((await app.run('请关闭行号')).dispatched,0)
  assert.deepEqual(app.questions.map(q=>q.kind),['action','done','done'])
})

test('alias competitors count even if disabled, occupied, cross-role or at the 128th row',async t=>{
  const tail=Array.from({length:126},(_,i)=>check('Other '+i,'noise'+i))
  for (const rival of [check('行号','disabled',false),check('Show Line Numbers','other'),field('行号','other value')]) {
    const app=await windowFor(t,[check('显示行号'),...tail,rival])
    const result=await app.run('Enable line numbers')
    assert.equal(result.status,'blocked')
    assert.equal(app.issues[0],'ambiguous')
    assert.deepEqual([app.requests.length,app.questions.length,app.writes.length],[0,0,0])
  }
})

test('only a quoted full label resolves a synonym collision, and folded twins still block',async t=>{
  const target=check('显示行号')
  const app=await windowFor(t,[target,check('Show Line Numbers','other')])
  assert.equal((await app.run('Enable line numbers')).status,'blocked')
  assert.equal((await app.run('Enable "Line Numbers"')).status,'blocked')
  assert.deepEqual([app.requests.length,app.questions.length,app.writes.length],[0,0,0])
  assert.equal((await app.run('请打开「显示行号」')).verified,1)
  assert.equal(target.checked,true)
  app.rows.push(check('Ｓｈｏｗ Line Numbers','twin',false))
  assert.equal((await app.run('Enable "Show Line Numbers"')).status,'blocked')
  assert.deepEqual(app.writes.map(c=>c.ref),['control'])
})

test('clarification offers bounded local names and never assigns positions to identical controls',async t=>{
  const labels=['显示行号','显示行号','显示行号','显示行号','行号','Show Line Numbers','Line Numbering','开启行号']
  const app=await windowFor(t,labels.map((label,i)=>check(label,'private-ref'+i)))
  assert.equal((await app.run('Enable line numbers')).status,'blocked')
  assert.equal(app.hints.length,1)
  const [hint]=app.hints
  assert.equal(hint.kind,'alternatives')
  assert.ok(hint.detail.length)
  assert.equal(hint.labels.length,4)
  assert.equal(new Set(hint.labels).size,4)
  assert.ok(hint.labels.every(label=>labels.includes(label)))
  assert.deepEqual([app.requests.length,app.questions.length,app.writes.length],[0,0,0])

  const twin=await windowFor(t,[field('标题'),{...field('标题','other value'),ref:'private-editor'}])
  assert.equal((await twin.run('Type "private-note" into the title field')).status,'blocked')
  assert.equal(twin.hints[0].kind,'duplicate')
  assert.deepEqual(twin.hints[0].labels,['标题'])
  assert.deepEqual([twin.requests.length,twin.questions.length,twin.writes.length],[0,0,0])

  const sensitive=await windowFor(t,[check('API_Key field'),check('API_Key field','other')])
  assert.equal((await sensitive.run('Check API_Key field')).status,'blocked')
  assert.deepEqual([sensitive.requests.length,sensitive.questions.length,sensitive.writes.length],[0,0,0])
})

test('opposites, substrings, semantic qualifiers and sensitive names cannot broaden a target',async t=>{
  for (const [goal,label] of [
    ['Enable line numbers','Hide Line Numbers'],['Enable line numbers','Relative Line Numbers'],
    ['Enable grid','Grid Lines'],['Enable guides','Guides Color'],
    ['勾选行号','不显示行号'],['启用网格','网格颜色'],['Enable password','Show Password'],
    ['启用提交','启用提交'],['Enable API_Key','Show API_Key'],['Enable API_Key field','API_Key field'],
  ]) {
    const app=await windowFor(t,[check(label)])
    const r=await app.run(goal)
    assert.deepEqual([r.status,app.questions.length,app.requests.length,app.writes.length],['blocked',0,0,0],goal)
  }
})

test('preflight cannot inherit the approval after a new alias or a same-label replacement',async t=>{
  for (const update of [app=>app.rows.push(check('行号','other',false)),app=>{app.rows[0].ref='replacement'}]) {
    const app=await windowFor(t,[check('显示行号')])
    app.onAsk=()=>update(app)
    const r=await app.run('Enable line numbers')
    assert.deepEqual([r.status,app.questions.length,app.writes.length],['stale',1,0])
  }
})
