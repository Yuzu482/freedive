import assert from 'node:assert/strict'
import {test} from 'node:test'
import {selectCandidate,textModel} from '../src/core/model.ts'

const request={goal:'Open the preview',choices:['Edit','Preview'],history:['Select report']}
const select=(model,view=request,signal=new AbortController().signal)=>selectCandidate(model,view,signal)
const stream=parts=>async function*(){yield* parts}

test('model sees only an immutable copy of the public request',async()=>{
  const choices=['Preview'],history=['Select report']
  const raw={...request,choices,history,context:'Report ready',token:'keep private',toJSON(){throw Error()}}
  choices.toJSON=raw.toJSON
  const signal=new AbortController().signal
  assert.equal(await select(async(view,caller)=>{
    assert.equal(caller,signal)
    choices[0]='Changed'
    history.push('New')
    assert.deepEqual(view,{goal:request.goal,context:'Report ready',choices:['Preview'],history:['Select report']})
    assert.ok([view,view.choices,view.history].every(Object.isFrozen))
    return '1:1'
  },raw,signal),1)
})

test('text adapter encodes untrusted context and labels as JSON without forwarding handles',async()=>{
  const view={...request,context:'untrusted\n"1:2"',choices:['X\nblocked','Y']}
  const model=textModel(async(prompt,signal)=>{
    assert.ok(!signal.aborted)
    const [rules,data,...extra]=prompt.split('\n')
    assert.match(rules,/untrusted data/)
    assert.deepEqual(JSON.parse(data),view)
    assert.deepEqual(extra,[])
    return stream(['1:', '2\n'])()
  })
  assert.equal(await select(model,{...view,element_token:'private',args:{value:'hidden'}}),2)
})

test('whole replies and all partitions yield one bounded selection or terminal result',async()=>{
  const view={...request,choices:Array.from({length:9},(_,i)=>String(i+1))}
  for(const [answer,result] of [['1:1',1],['1:9',9],['done','done'],['blocked','blocked']]){
    for(const raw of [answer,answer+'\n']){
      assert.equal(await select(async()=>raw,view),result)
      for(let mask=0;mask<2**(raw.length-1);mask++){
        const parts=[]
        let start=0
        for(let i=1;i<=raw.length;i++)if(i===raw.length||mask&(1<<(i-1))){
          parts.push(raw.slice(start,i))
          start=i
        }
        assert.equal(await select(stream(parts),view),result)
      }
    }
  }
  const empty={...request,choices:[]}
  assert.equal(await select(async()=>'done',empty),'done')
  assert.equal(await select(async()=>'blocked',empty),'blocked')
  await assert.rejects(select(async()=>'1:1',empty),/invalid-model-response/)
})

test('invalid, oversized and sparse requests never invoke a provider',async()=>{
  const limit={goal:'g'.repeat(4096),context:'c'.repeat(2048),choices:Array(9).fill('x'.repeat(1024)),
    history:Array(64).fill('h'.repeat(1024))}
  assert.equal(await select(async()=>'1:9',limit),9)
  let called=0
  for(const invalid of [
    {goal:' '},{goal:limit.goal+'x'},{context:''},{context:limit.context+'x'},
    {choices:new Array(1)},{choices:[' ']},{choices:[{}]},{choices:['x'.repeat(1025)]},
    {choices:Array(10).fill('x')},{history:Array(65).fill('x')},{history:['x'.repeat(1025)]},
  ])await assert.rejects(select(async()=>{called++;return 'done'},{...request,...invalid}),/invalid-model-request/)
  assert.equal(called,0)
})

test('malformed, repeated, truncated or failed replies never select a candidate',async()=>{
  for(const invalid of ['','1','1:','1:0','1:3','1:1\n2:2','1:1\n1:1','1:2\r\n','1:2\n\n','1:1 ',
    ' 1:2','done\nblocked','1:2\ndone','{"action":"Preview"}','blocked\r','1:2'.repeat(200)]){
    await assert.rejects(select(async()=>invalid),/invalid-model-response/)
    await assert.rejects(select(stream([...invalid])),/invalid-model-response/)
  }
  await assert.rejects(select(stream([{text:'1:1'}])),/invalid-model-response/)
  await assert.rejects(select(async function*(){yield '1:1';return '1:2'}),/invalid-model-response/)
  await assert.rejects(select(stream(['1:1',...Array(32).fill('')])),/invalid-model-response/)
  await assert.rejects(select(async function*(){yield '1:1\n';throw Error('truncated')}),/truncated/)
})

test('a complete line cannot release a result while the stream remains open',async()=>{
  const gate=Promise.withResolvers(),pending=Promise.withResolvers()
  let settled=false
  const result=select(async function*(){
    yield '1:2\n'
    pending.resolve()
    await gate.promise
    yield '2:1'
  }).finally(()=>{settled=true})
  await pending.promise
  assert.equal(settled,false)
  gate.resolve()
  await assert.rejects(result,/invalid-model-response/)
})

test('abort promptly stops ignored model calls and pending stream reads, with best-effort cleanup',
  {timeout:2000},async()=>{
    const before=new AbortController()
    before.abort()
    let called=0
    await assert.rejects(select(async()=>{called++;return 'done'},request,before.signal),{name:'AbortError'})
    assert.equal(called,0)
    for(const streaming of [false,true]){
      const cancel=new AbortController(),stalled=Promise.withResolvers(),started=Promise.withResolvers()
      let closed=0
      const hang=()=>{started.resolve();return stalled.promise}
      const model=streaming?()=>({
        [Symbol.asyncIterator](){return this},
        next:hang,return(){closed++;return stalled.promise}
      }):hang
      const result=select(model,request,cancel.signal)
      await started.promise
      cancel.abort()
      await assert.rejects(result,{name:'AbortError'})
      assert.equal(closed,Number(streaming))
      stalled.reject(Error('late provider failure'))
    }
  })
