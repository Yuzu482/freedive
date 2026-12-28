import {closeSync, fsyncSync, mkdirSync, openSync, writeFileSync} from 'node:fs'
import {randomUUID} from 'node:crypto'
import {join} from 'node:path'

// One private file per session. Never persist window names, instructions,
// field values, handles, raw callback objects or provider configuration.
export function journal(directory) {
  mkdirSync(directory,{recursive:true,mode:0o700})
  const path = join(directory,randomUUID()+'.jsonl')
  const fd = openSync(path,'wx',0o600)
  let sequence = 0
  return {
    path,
    append({phase,runId,step,id,elapsedMs,status,dispatched,receipts,verified,verdict,taskId,stage,order}) {
      const data = {n:++sequence,at:Date.now(),phase,runId,step,id,elapsedMs,status,dispatched,receipts,verified}
      if (taskId!==undefined || stage!==undefined) {
        if (typeof taskId!=='string' || !/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/u.test(taskId) ||
            !Number.isInteger(stage) || stage<1 || stage>16) throw Error('invalid-stage')
        data.taskId=taskId
        data.stage=stage
      }
      if (['success','partial','ineffective','unknown'].includes(verdict)) data.verdict = verdict
      if (phase==='asked' && order==='suggested' || phase==='rejected' && order==='correction') data.order=order
      writeFileSync(fd,JSON.stringify(data)+'\n')
      fsyncSync(fd)
    },
    close() { closeSync(fd) },
  }
}
