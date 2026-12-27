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
    append({phase,runId,step,id,elapsedMs,status,dispatched,receipts,verified}) {
      const data = {n:++sequence,at:Date.now(),phase,runId,step,id,elapsedMs,status,dispatched,receipts,verified}
      writeFileSync(fd,JSON.stringify(data)+'\n')
      fsyncSync(fd)
    },
    close() { closeSync(fd) },
  }
}
