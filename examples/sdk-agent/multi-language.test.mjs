import assert from 'node:assert/strict'
import {test} from 'node:test'
import {createDesktopHost,openDesktop} from '@freedive/core/desktop'

// The expected checkboxes and drafts are already satisfied. Valid requests
// need a final review only. Invalid lists must never reach either selector.
async function fixture(t) {
  const controls=[
    ...['Notes','Grid','Notes and Grid','ＮＯＴＥＳ ２','注释','A','B','C','D','E','F','G']
      .map(label=>({label,role:'check',checked:true})),
    {label:'Caption',role:'text',value:'private; then check Notes and Grid'},
    {label:'说明',role:'text',value:'海风；然后勾选注释'},
  ].map((row,i)=>({...row,enabled:true,ref:'field-'+i}))
  const prompts=[], asks=[], unexpected=[]
  const session=await openDesktop({pid:59,transport:{
    async request(c) {
      const ack={id:c.id,ok:true}
      if (c.op==='list') return {...ack,windows:[{window:'1',title:'Example'}]}
      if (c.op!=='read'||c.observeRegions) unexpected.push(c.op)
      return {...ack,revision:c.id,controls,panel:false}
    },
    close(){},
  }})
  const choose=async p=>{prompts.push(p);return 'done'}
  const host=createDesktopHost({
    session,window:'1',authorize:()=>true,model:choose,planner:choose,
    async approve(q){asks.push(q.kind);return {id:q.id,outcome:'allowed-once'}},
    audit(){},
  })
  t.after(async()=>{
    await host.close()
    await session.close()
    assert.deepEqual(unexpected,[])
    assert.doesNotMatch(JSON.stringify(prompts),/private|海风/)
  })
  return {host,asks,prompts}
}

test('goal delimiters respect quoted drafts, quoted labels and the six-goal boundary',async t=>{
  const {host,asks}=await fixture(t)
  for (const input of [
    'Goals: Check "Notes and Grid"; Type "private; then check Notes and Grid" into Caption',
    '目标：注释已勾选；在说明中输入“海风；然后勾选注释”',
    '我的目标是勾选注释; Notes is checked',
    'GOALS：Check A; Check B; Check C；Check D；Check E; Check F',
    '目标：在说明中输入“海风；然后勾选注释”',
  ]) {
    const result=await host.submit(input)
    assert.deepEqual([result.status,result.dispatched,asks.splice(0)],['done',0,['done']],input)
  }
})

test('a malformed or ambiguous goal list never widens observation or begins a partial plan',async t=>{
  const {host,asks,prompts}=await fixture(t)
  for (const input of [
    'Goal: Check Notes; Check Grid','Goals: Check Notes','Goals: Check Notes;',
    'Goals: Check Notes;; Check Grid','目标：；勾选注释','目标：勾选注释；在说明中输入“海风',
    'Goals: Check Notes then check Grid; Check A','Goals: First check Notes; Check Grid',
    'Goals: Check Notes and Grid; Check A','Goals: Check Notes; Notes is unchecked',
    'Goals: Check Notes; Type "X" into Notes','Goals: Check Notes; Check Notes',
    'Goals: Check ＮＯＴＥＳ ２; Check Notes 2','Goals: Check Notes; Click Advanced',
    'Goals: Check Notes; Filter Projects by "X" in Caption','目标：勾选注释；在说明中输入“海风”并筛选目录',
    'Goals: Check Notes; Check Password','Goals: Check Notes; Check Delete',
    'Goals: Check A; Check B; Check C; Check D; Check E; Check F; Check G',
  ]) {
    const result=await host.submit(input)
    assert.notEqual(result.status,'done',input)
    assert.deepEqual([result.dispatched,asks.length,prompts.length],[0,0,0],input)
  }
})
