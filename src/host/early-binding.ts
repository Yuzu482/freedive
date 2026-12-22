import {randomUUID} from 'node:crypto'
import {isDeepStrictEqual} from 'node:util'
import type {Context} from '@deepseek-ai/cordis'
import type {ToolCallId} from '@deepseek-ai/dsh-llm/types'
import {defineTool,projectToolSchema,type ToolExecution} from '@deepseek-ai/dsh-tools'
import {ToolExecutionPipeline} from '@deepseek-ai/dsh-tools/pipeline'
import type {EarlyCheckboxPolicy,LocalCall} from './early-checkbox.js'
import {setValue} from './flow-plan.js'

export const localPress='freedive_ax_press'
export const localControl='freedive_ax_control'
type AuditPhase='observed'|'fallback'|'dispatch'|'confirmed'
type LocalStop='scope'|'root'|'registry'|'binding'|'withdrawn'|'expired'|'pipeline'|'unexpected'
declare module '@deepseek-ai/dsh-session/types' {
  interface SessionEventMap {
    'freedive/ax-progress':{rootCallId:ToolCallId,ordinal:number,phase:AuditPhase}
    'freedive/ax-stop':{rootCallId:ToolCallId,reason:LocalStop}
    'freedive/ax-start':{rootCallId:ToolCallId,callId:ToolCallId,ownerCallId:ToolCallId,ordinal:number}
    'freedive/ax-end':{rootCallId:ToolCallId,callId:ToolCallId,approved:boolean,entered:boolean,confirmed:boolean,ok:boolean}
  }
}

type Pending={
  root:ToolExecution
  call:LocalCall
  visible:()=>boolean
  exec?:ToolExecution
  asked?:string
  decision?:boolean
  guarded?:boolean
  entered?:boolean
  confirmed?:boolean
  expires:number
}
function admitted(p:Pending|undefined,e:ToolExecution):p is Pending{
  return !!p && !e.signal.aborted && e.parent?.token===p.root.token && !e.host &&
    e.rootCallId===p.root.callId && e.agent===p.root.agent && e.toolStep===p.root.toolStep &&
    e.schema?.name===e.name && e.name===('mode' in p.call.action?localControl:localPress) &&
    isDeepStrictEqual(e.arguments,p.call.action) &&
    performance.now()<p.expires && p.visible() && p.call.current()
}

/** A program-owned child, not an extra invocation from the PTC worker. Use
 * DSH's program pipeline with the exact root, Agent and ToolStep. Do not
 * manufacture PTC dispatches or synthesize a result for the native click. */
export function earlyBinding(ctx:Context,name:typeof localPress|typeof localControl=localPress){
  const pending=new Map<ToolCallId,Pending>()
  const tool=defineTool({
    name,description:name===localPress?'Internal single authorized checkbox AXPress. Never call directly.':
      'Internal one-shot local AXPress or AXValue on a pinned control. Never call directly.',
    parameters:{
      pid:{type:'integer',required:true},window_id:{type:'integer',required:true},
      ordinal:{type:'integer',required:true},label:{type:'string',required:true},
      ...(name===localPress?{checked:{type:'boolean' as const,required:true}}:{mode:{type:'string' as const,required:true}}),
      revision:{type:'integer',required:true},ref:{type:'string',required:true}
    },
    output:{schema:{type:'boolean'},render:()=>[{type:'text',text:'Local AX confirmation pending NEXT reconciliation.'}]},
    async execute(_,e){
      const p=pending.get(e.callId)
      if(!admitted(p,e) || p.exec?.token!==e.token || !p.guarded || !p.decision || p.entered)
        throw Error('unapproved-local-press')
      p.entered=true
      p.confirmed=await p.call.execute(e.signal,()=>pending.get(e.callId)===p && p.decision===true &&
        p.exec?.token===e.token && performance.now()<p.expires && p.visible())
      if(!p.confirmed)throw Error('unconfirmed-local-press')
      return true
    }
  })
  ctx.on('session/event',(session,event)=>{
    if(event.type==='approval/asked' && event.data.callId && event.data.toolName===name){
      const p=pending.get(event.data.callId)
      if(p?.exec && p.root.agent?.session===session){
        if(p.asked)p.decision=false
        else p.asked=event.data.id
      }
    }
    if(event.type==='approval/decided'){
      for(const p of pending.values()){
        if(p.root.agent?.session===session && p.asked===event.data.id)
          p.decision=p.decision===undefined && event.data.outcome==='allowed-once'
      }
    }
  })

  async function invoke(policy:Pick<EarlyCheckboxPolicy,'registry'>,root:ToolExecution,native:ToolExecution,
                        call:LocalCall,signal:AbortSignal){
    const {agent,toolStep,callId:rootCallId}=root
    const stop=(reason:LocalStop)=>{
      agent?.session.append('freedive/ax-stop',{rootCallId,reason})
      return false
    }
    if(('mode' in call.action)!==(name===localControl) ||
       !agent || !toolStep || toolStep.agent!==agent || !native.parent || native.parent.token!==root.token ||
       native.agent!==agent || native.toolStep!==toolStep || native.rootCallId!==rootCallId ||
       root.host || native.host || !root.definition || !native.definition || signal.aborted)return stop('scope')
    const {registry}=policy
    const unavailable=():LocalStop|undefined=>{
      // The stock execution-host registry may derive a local root with an
      // origin. declaredBy follows that chain. The live entry itself must
      // still be the exact declaration that owns the executing program.
      if(!registry.declaredBy(toolStep))return 'registry'
      if(signal.aborted || !toolStep.declares(root.definition!) ||
         ctx.tools.get(root.name,agent)!==root.definition)return 'root'
      const pinned=registry.bindings(agent,toolStep),live=registry.bindings(agent)
      if(!pinned.includes(tool)||!live.includes(tool))return 'binding'
      if(!pinned.includes(native.definition!)||!live.includes(native.definition!))return 'withdrawn'
      if('mode' in call.action){
        const required=call.action.mode==='draft'?setValue:'cua_driver_native__click'
        const match=pinned.filter(d=>d.name===required)
        if(match.length!==1||!live.includes(match[0])||live.filter(d=>d.name===required).length!==1)return 'withdrawn'
      }
    }
    const visible=()=>unavailable()===undefined
    const reason=unavailable()
    if(reason || !call.current())return stop(reason??'expired')
    const pipeline=new ToolExecutionPipeline(ctx,{get:(requested,scope,step)=>
      requested===name && scope===agent && step===toolStep && visible()?tool:undefined})
    const callId=('ax-'+randomUUID()) as ToolCallId
    const p:Pending={root,call,visible,expires:performance.now()+120000}
    const ordinal=call.action.ordinal
    agent.session.append('freedive/ax-start',{callId,rootCallId,ordinal,ownerCallId:native.callId})
    pending.set(callId,p)
    let ok=false
    try{
      const prepared=await pipeline.prepare({agent,toolStep,parent:native.parent,rootCallId,
        callId,name,arguments:call.action,signal,schema:projectToolSchema(tool,false)})
      const result=await pipeline.complete(prepared.exec,prepared.kind==='dispatch'?
        await pipeline.dispatch(prepared.exec):prepared)
      ok=p.confirmed===true && !result.isError && result.value===true && !signal.aborted
      return ok
    }finally{
      pending.delete(callId)
      agent.session.append('freedive/ax-end',{rootCallId,callId,approved:p.decision===true,
        entered:p.entered===true,confirmed:p.confirmed===true,ok})
    }
  }
  return {tool,invoke,
    approval(root:ToolExecution,callId:string){
      const p=pending.get(callId as ToolCallId)
      if(!p?.exec || !p.asked || p.decision!==undefined || p.root!==root ||
         p.guarded || p.entered || !admitted(p,p.exec))return
      return {id:p.asked,action:p.call.action}
    },
    admit(e:ToolExecution){
      const p=pending.get(e.callId)
      if(e.definition!==tool || !admitted(p,e) || p.exec)return false
      p.exec=e
      return true
    },
    guard(e:ToolExecution){
      const p=pending.get(e.callId)
      if(!admitted(p,e) || p.exec?.token!==e.token || !p.asked || !p.decision || p.guarded)
        return 'expired-or-unapproved-local-press'
      p.guarded=true
    }
  }
}
