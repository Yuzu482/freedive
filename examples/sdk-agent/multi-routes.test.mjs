// Teach routes only through explicit, verified submissions to the public SDK.
// A string denotes a checkbox. [button, optional marker] denotes a disclosure.
import assert from 'node:assert/strict'
import {test} from 'node:test'
import {createDesktopHost,openDesktop} from '@freedive/core/desktop'

const goals='Goals: Check Notes; Check Grid'
const marker=([label,proof])=>proof ?? label+' active'

async function fixture(t) {
  let serial=0,revision=0,rows,edges,presses,questions
  const add=items=>{
    for (const item of items) {
      if (Array.isArray(item))
        rows.push({role:'button',label:item[0],enabled:true,ref:'r'+(++serial)})
      rows.push({role:'check',label:Array.isArray(item) ? marker(item) : item,
        enabled:!Array.isArray(item),checked:false,ref:'r'+(++serial)})
    }
  }
  const session=await openDesktop({pid:72,transport:{
    async request(c) {
      const ack={id:c.id,ok:true}
      if (c.op==='list') return {...ack,windows:[{window:'5',title:'Lab'}]}
      if (c.op==='read') return {...ack,revision:++revision,panel:false,controls:structuredClone(rows)}
      const i=rows.findIndex(r=>r.ref===c.ref)
      if (c.action==='press') {
        rows[i+1].checked=true
        presses.push(rows[i].label)
        add(edges[rows[i].label])
      } else rows[i].checked=c.checked
      return {...ack,delivered:true}
    },
    close(){},
  }})
  const host=createDesktopHost({session,window:'5',authorize:w=>w.window==='5' && w.pid===72,
    approve:async q=>{questions++;return {id:q.id,outcome:'allowed-once'}},audit(){}})
  t.after(async()=>{await host.close();await session.close()})
  async function run(command,start,after) {
    rows=[]
    edges=after
    presses=[]
    questions=0
    add(start)
    return host.submit(command)
  }
  return {
    async teach(target,...path) {
      const command=path.map(g=>'Click '+g[0]+' and verify '+marker(g)+' is checked')
      const after=Object.fromEntries(path.map(([label],i)=>[label,[path[i+1] ?? target]]))
      const result=await run([...command,'check '+target].join(' then '),[path[0]],after)
      assert.deepEqual([result.status,result.verified],['done',path.length+1],target)
    },
    async expect(start,after,expected,command=goals,edits=2) {
      const result=await run(command,start,after)
      const n=expected.length+edits
      assert.deepEqual([result.status,result.dispatched,result.verified,questions],['done',n,n,n+1])
      assert.deepEqual(presses,expected)
    },
    async blocked(start,command=goals) {
      const result=await run(command,start,{})
      assert.notEqual(result.status,'done')
      assert.deepEqual([result.dispatched,questions,presses],[0,0,[]])
    },
  }
}

const palette=['Palette'], widgets=['Widgets'], tools=['Tools'], layout=['Layout']

test('one shared route breaks a single-goal tie, but equal joint choices never use history order',async t=>{
  const app=await fixture(t)
  await app.teach('Notes',palette)
  await app.teach('Notes',widgets)
  await app.teach('Grid',palette)
  await app.blocked([palette,widgets],'Goal: Check Notes')
  await app.expect([widgets,palette],{Palette:['Notes','Grid']},['Palette'])
  await app.teach('Grid',widgets)
  await app.blocked([widgets,palette])
})

test('a longer route can minimize total presses, in either goal order',async t=>{
  const app=await fixture(t)
  await app.teach('Notes',palette,tools)
  await app.teach('Notes',widgets)
  await app.teach('Grid',palette,tools)
  for (const command of [goals,'Goals: Check Grid; Check Notes'])
    await app.expect([widgets,palette],{Palette:[tools],Tools:['Notes','Grid']},['Palette','Tools'],command)
})

test('a visible target cannot serve as a proof even when an alternative route exists',async t=>{
  const app=await fixture(t)
  const menu=['Palette','Expanded']
  await app.teach('Notes',menu)
  await app.teach('Notes',widgets)
  const command='Goals: Check Notes; Uncheck Expanded'
  await app.blocked([menu],command)
  await app.expect([menu,widgets],{Widgets:['Notes']},['Widgets'],command,1)
})

test('sharing requires compatible proof and parent even when button names match',async t=>{
  const app=await fixture(t)
  await app.teach('Notes',['Palette','Expanded'])
  await app.teach('Grid',['Palette','Opened'])
  await app.blocked([['Palette','Expanded'],'Opened'])
  await app.teach('Notes',palette,tools)
  await app.teach('Grid',widgets,tools)
  await app.blocked([palette,widgets])
})

test('the three-press budget covers the union of all dependencies',async t=>{
  const app=await fixture(t)
  await app.teach('Notes',palette,tools)
  await app.teach('Grid',widgets,layout)
  await app.blocked([palette,widgets])
  await app.teach('Grid',palette,layout)
  await app.expect([palette],{Palette:[tools,layout],Tools:['Notes'],Layout:['Grid']},
    ['Palette','Tools','Layout'])
})
