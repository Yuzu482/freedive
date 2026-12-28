import assert from 'node:assert/strict'
import {test} from 'node:test'
import {serialTasks} from '../src/core/serial.ts'

function adapter(run) {
  let generation=0, fault=false
  const tasks=serialTasks({
    timeout:10000,
    errors:{busy:'occupied',closed:'retired'},
    faulted:()=>fault,
    validate(goal){if(!goal)throw Error('empty')},
    create:()=>({id:++generation,abort:new AbortController()}),
    execute:run,
  })
  return {tasks,fail(){fault=true},get generation(){return generation}}
}

test('a rejected submission allocates no identity and cannot cancel an active writer', async()=>{
  const f=adapter(async task=>task.id)
  const pending=f.tasks.submit('first')
  const first=f.tasks.active
  assert.throws(()=>f.tasks.replace(''),/empty/)
  assert.throws(()=>f.tasks.submit('busy'),/occupied/)
  assert.equal(f.generation,1)
  assert.equal(f.tasks.current(first),true)
  assert.equal(await pending,1)
  assert.equal(f.tasks.current(first),false)
  f.fail()
  assert.throws(()=>f.tasks.replace('second'),/retired/)
  assert.equal(f.generation,1)
  await f.tasks.close()
})

test('nested correction retires the pending replacement and waits for previous cleanup',async()=>{
  const started=Promise.withResolvers(), drain=Promise.withResolvers()
  const log=[]
  let third
  const {tasks}=adapter(async(task,goal)=>{
    if(tasks.current(task)) {
      log.push(goal)
      if(task.id===1){
        task.abort.signal.addEventListener('abort',()=>{
          third=tasks.replace('final')
        },{once:true})
        started.resolve()
        await drain.promise
        log.push('drained')
      }
    }
    return task.reason??'done'
  })
  const first=tasks.submit('original')
  await started.promise
  const next=tasks.replace('obsolete')
  assert.equal(tasks.active.id,3)
  assert.deepEqual(log,['original'])
  drain.resolve()
  assert.deepEqual(await Promise.all([first,next,third]),['replaced','replaced','done'])
  assert.deepEqual(log,['original','drained','final'])
  await tasks.close()
  assert.throws(()=>tasks.submit('after close'),/retired/)
})

test('close revokes synchronously and drains an in-flight attempt even when it fails',async()=>{
  const started=Promise.withResolvers(), drain=Promise.withResolvers()
  const {tasks}=adapter(async task=>{
    started.resolve(task)
    await drain.promise
    throw Error('driver failure')
  })
  const run=tasks.submit('one')
  const task=await started.promise
  let closed=false
  const closing=tasks.close().then(()=>{closed=true})
  assert.equal(task.reason,'stopped')
  assert.equal(tasks.current(task),false)
  assert.equal(task.abort.signal.aborted,true)
  assert.throws(()=>tasks.replace('new'),/retired/)
  await Promise.resolve()
  assert.equal(closed,false)
  drain.resolve()
  await assert.rejects(run,/driver failure/)
  await closing
  assert.equal(tasks.busy,false)
})
