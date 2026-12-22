import assert from 'node:assert/strict'
import {test} from 'node:test'
import {PlanStream, finalPlan} from '../src/host/plan-stream.ts'

const plan='1:3\n2:2\n3:1\n'
function monitor(format='lines',report) {
  const samples=[]
  const o=new PlanStream(format,3,s=>{samples.push(s);return report?.(s)})
  let revision=0,index=0
  const push=(type,extra={})=>o.push({type,attemptId:'a',revision:++revision,...extra})
  const chunk=(c,extra)=>push('chunk',{index:index++,chunk:{index:0,...c},...extra})
  const start=()=>push('start',{turn:1,step:1})
  start()
  chunk({type:'block-start',blockType:'text'})
  return {
    samples,chunk,start,records:()=>samples.filter(s=>s.event==='record').map(s=>s.choice),
    text:text=>chunk({type:'text-delta',text}),
    finish:(text,kind='stop')=>{
      chunk({type:'block-end',block:{type:'text',text}})
      chunk({type:'finish',reason:{kind}})
      push('end',{index,outcome:{kind:'committed',eventType:'assistant/message',seq:1}})
    }
  }
}

test('all 2048 partitions preserve three line boundaries exactly once',()=>{
  for(let mask=0;mask<2048;mask++){
    const m=monitor()
    let offset=0
    for(let i=1;i<=plan.length;i++){
      if(i===plan.length || mask & (1<<(i-1))){
        m.text(plan.slice(offset,i))
        offset=i
        assert.equal(m.records().length,Math.floor(i/4))
      }
    }
    m.finish(plan)
    assert.deepEqual(m.records(),[3,2,1])
    assert.equal(m.samples.at(-1).event,'end')
  }
})

test('interrupted prefixes retain only delimited observations without authorizing the suffix',()=>{
  for(let i=0;i<=plan.length;i++){
    const m=monitor()
    const prefix=plan.slice(0,i)
    m.text(prefix)
    m.finish(prefix,'max-tokens')
    assert.equal(m.samples.at(-1).event,'invalid')
    assert.equal(m.records().length,Math.floor(i/4))
  }
  const m=monitor()
  m.text(plan.trimEnd())
  assert.deepEqual(m.records(),[3,2])
  assert.equal(finalPlan(plan.trimEnd(),'lines',3),'321')
  assert.equal(finalPlan(plan,'lines',3),'321')
  for(const bad of ['1:3\n2:','1:0\n','1:3\n2:3\n','2:2\n','1:4','1:3\r\n',plan+'4:2\n',' 1:3'])
    assert.equal(finalPlan(bad,'lines',3),undefined)
})

test('invalid same-part suffix, attempt switch, gap and tool content stop observation',()=>{
  for(const f of [
    m=>m.text('1:3\n2:3\n'),m=>m.start(),m=>m.text('1'.repeat(33)),
    m=>m.chunk({type:'text-delta',text:plan},{attemptId:'b'}),
    m=>m.chunk({type:'text-delta',text:plan},{index:9}),
    m=>m.chunk({type:'text-delta',text:plan},{revision:100}),
    m=>m.chunk({type:'text-delta',text:plan,index:1}),
    m=>m.chunk({type:'tool-call-delta'}),m=>m.finish('unseen'),
  ]){
    const m=monitor()
    f(m)
    m.text(plan)
    assert.deepEqual(m.records(),[])
    assert.equal(m.samples.at(-1).event,'invalid')
  }
})

test('batch never publishes incremental actions, callback errors cannot break observation',()=>{
  const m=monitor('batch',()=>{ throw Error('reader') })
  m.text('3');m.text('21');m.finish('321')
  assert.deepEqual(m.records(),[])
  assert.equal(m.samples.at(-1).event,'end')
  assert.ok(m.samples.every(Object.isFrozen))
  assert.equal(finalPlan('321','batch',3),'321')
  assert.equal(finalPlan('3211','batch',3),undefined)
})

test('closing an incomplete line revokes an earlier record before finish or model settlement',()=>{
  const m=monitor()
  m.text('1:1\n2:')
  assert.deepEqual(m.records(),[1])
  m.chunk({type:'block-end',block:{type:'text',text:'1:1\n2:'}})
  assert.equal(m.samples.at(-1).event,'invalid')
})

test('replay observed payloads cut at 25%, 50% and 75% of their characters',()=>{
  for(const [format,body,expected] of [['batch','321',[0,0,0]],['lines',plan.trimEnd(),[0,1,2]]]){
    const retained=[0.25,0.5,0.75].map(f=>{
      const m=monitor(format)
      const prefix=body.slice(0,Math.floor(body.length*f))
      if(prefix) m.text(prefix)
      m.finish(prefix,'max-tokens')
      assert.deepEqual(m.records(),[3,2,1].slice(0,m.records().length))
      return m.records().length
    })
    assert.deepEqual(retained,expected)
  }
})
