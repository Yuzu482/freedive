import assert from 'node:assert/strict'
import {test} from 'node:test'
import {setImmediate as tick} from 'node:timers/promises'
import {commandAudit,checkpoint} from '../src/standalone/audit.ts'

function scenario(){
  const log=commandAudit()
  const send=(type,data={},session='exec')=>log.observe(session,{type,data})
  send('command/run',{commandId:'cmd'},'owner')
  send('turn/start',{turn:1})
  send('tool/call',{callId:'root'})
  send('tool/ptc-dispatch-start',{subCallId:'action'})
  send('approval/asked',{id:'question'})
  send('command/done',{commandId:'cmd'},'owner')
  function finish(){
    send('approval/decided',{id:'question',outcome:'cancelled'})
    send('tool/ptc-dispatch',{subCallId:'action'})
    send('tool/result',{message:{toolCallId:'root'}})
    send('turn/end',{turn:1})
  }
  return {send,log,finish}
}

test('a completed command cannot close an outstanding approval, nested tool or turn',async()=>{
  const {log,send,finish}=scenario()
  send('turn/start',{turn:1},'planner')
  let done=false
  const wait=log.drain().then(row=>{done=true;return row})
  await tick()
  assert.equal(done,false)
  finish()
  await tick()
  assert.equal(done,false)
  send('turn/end',{turn:1},'planner')
  assert.deepEqual(await wait,{commandId:'cmd',turns:2,tools:1,ptcCalls:1,approvals:1})
})

test('missing, duplicate, cross-session and unpaired entries cannot settle',async()=>{
  await assert.rejects(scenario().log.drain(15),/audit-timeout/)
  for(const [type,data,session] of [['approval/decided',{id:'question'},'planner'],
    ['turn/start',{turn:1}],['tool/ptc-dispatch',{subCallId:'other'}],
    ['command/run',{commandId:'new'},'owner'],['tool/call',{callId:''}]]){
    const {log,send,finish}=scenario()
    send(type,data,session)
    finish()
    await assert.rejects(log.drain(30),/audit-inconsistent/)
  }
  await assert.rejects(commandAudit().drain(),/audit-inconsistent/)
})

test('a pending session checkpoint cannot be silently dropped',async()=>{
  await checkpoint(Promise.resolve())
  await checkpoint(Promise.resolve(true))
  await assert.rejects(checkpoint(Promise.resolve(false)),/audit-checkpoint/)
  await assert.rejects(checkpoint(Promise.reject(Error('write'))),/audit-checkpoint/)
  await assert.rejects(checkpoint(new Promise(()=>{}),15),/audit-timeout/)
})
