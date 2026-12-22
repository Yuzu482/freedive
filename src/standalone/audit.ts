import type {SessionEvent} from '@deepseek-ai/dsh-session'

// Only this local error can permanently disable the panel. Never forward
// backend error strings, session identifiers or paths to the UI.
export class AuditUnavailable extends Error {}

async function bounded<T>(work:Promise<T>,timeoutMs:number){
  let timer:NodeJS.Timeout|undefined
  try{
    return await Promise.race([work,new Promise<never>((_,reject)=>{
      timer=setTimeout(()=>reject(Error('audit-timeout')),timeoutMs)
    })])
  }finally{clearTimeout(timer)}
}

export async function checkpoint(work:Promise<void|boolean>,timeoutMs=4000){
  if(await bounded(work.catch(()=>false),timeoutMs)===false)throw Error('audit-checkpoint')
}

// command/done can precede an aborted child's approval/decided and turn/end.
// Never infer order from wall-clock milliseconds or reuse IDs across sessions.
export type AuditSummary={commandId:string,turns:number,tools:number,ptcCalls:number,approvals:number}
export function commandAudit(){
  const summary:AuditSummary={commandId:'',turns:0,tools:0,ptcCalls:0,approvals:0}
  const seen=new Set<string>(),open=new Set<string>()
  let fault=''
  let wake:(()=>void)|undefined
  function update(){
    if(fault||!open.size)wake?.()
  }
  function pair(session:string,kind:keyof AuditSummary,id:string|number,start:boolean){
    const key=JSON.stringify([session,kind,id])
    if(!id||(start?seen.has(key):!open.delete(key)))fault='audit-inconsistent'
    else if(start){
      seen.add(key)
      open.add(key)
      if(kind==='commandId'){
        if(summary.commandId)fault='audit-inconsistent'
        summary.commandId=String(id)
      }else summary[kind]++
    }
    update()
  }
  function observe(session:string,e:SessionEvent){
    switch(e.type){
      case 'command/run':case 'command/done':
        return pair(session,'commandId',e.data.commandId,e.type==='command/run')
      case 'turn/start':case 'turn/end':
        return pair(session,'turns',e.data.turn,e.type==='turn/start')
      case 'tool/call':return pair(session,'tools',e.data.callId,true)
      case 'tool/result':return pair(session,'tools',e.data.message.toolCallId,false)
      case 'tool/ptc-dispatch-start':case 'tool/ptc-dispatch':
        return pair(session,'ptcCalls',e.data.subCallId,e.type==='tool/ptc-dispatch-start')
      case 'approval/asked':case 'approval/decided':
        return pair(session,'approvals',e.data.id,e.type==='approval/asked')
    }
  }
  async function drain(timeoutMs=4000){
    try{
      if(!fault&&open.size)await bounded(new Promise<void>(resolve=>{wake=resolve}),timeoutMs)
      if(fault||open.size||!summary.commandId)throw Error(fault||'audit-inconsistent')
      return {...summary}
    }finally{wake=undefined}
  }
  return {observe,drain}
}
