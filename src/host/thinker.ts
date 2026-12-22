import { PlanStream, type PlanFormat, type PlanReporter } from './plan-stream.js'
import type { SessionId } from '@deepseek-ai/dsh-session'
import { randomUUID } from 'node:crypto'
import type { Context } from '@deepseek-ai/cordis'
import { installModelSelection, type AgentOptions } from '@deepseek-ai/dsh-agent'
import { createUserMessage } from '@deepseek-ai/dsh-llm'
import { requestContext, type FixedContext } from './request-context.js'

// Each plan uses a fresh isolated session. The host must exclude these agents
// from its executor binding and inject agents in the calling context.
export function createThinker(ctx:Context, options:AgentOptions, cwd:string, report?:PlanReporter,
                              requireStream=false, fixed?:FixedContext) {
  return async (prompt:string, signal:AbortSignal, format:PlanFormat='batch', count=9) => {
    signal.throwIfAborted()
    const handle=await ctx.agents.create({
      sessionId:('session-'+randomUUID()) as SessionId,meta:{cwd},signal,
      agentOptions:{...options,maxTokens:requireStream ? options.maxTokens??512 : 32},
      setup(scope,agent){
        installModelSelection(scope)
        scope.tools.restrict({allow:[]})
        if(requireStream && fixed){
          const view=requestContext(agent,'planner',fixed,()=>agent.cancel({kind:'parent'}))
          scope.on('system-prompt/assemble',async (_,context,next)=>view.present(await next(),context))
        }
      }
    })
    const {agent}=handle
    // The dedicated PTC registry may still expose its program root even
    // with an empty binding set. Deny every dispatch from this Agent.
    const detach=ctx.on('tools/pre-execute',async (e,next)=>e.agent===agent
      ? {kind:'deny' as const,reason:'planner-has-no-tools'} : next(),{prepend:true})
    const observer=report && new PlanStream(format,count,report)
    const unsubscribe=observer && ctx.on('agent/assistant-stream',({agent:source,frame})=>{
      if (source===agent && !signal.aborted) observer.push(frame)
    })
    const cancel=()=>agent.cancel({kind:'parent'})
    signal.addEventListener('abort',cancel,{once:true})
    try {
      signal.throwIfAborted()
      agent.followup(createUserMessage({source:{kind:'user'},content:[{type:'text',text:prompt}]}))
      await agent.whenIdle()
      signal.throwIfAborted()
      const events=await agent.session.readEvents()
      const messages=events.filter(e=>e.type==='assistant/message')
      if (events.some(e=>e.type==='tool/call' || e.type==='approval/asked')
        || events.filter(e=>e.type==='turn/end').length!==1
        || !events.some(e=>e.type==='turn/end' && e.data.reason.kind==='completed')
        || messages.length!==1) throw Error('invalid-planning-turn')
      const message=messages[0].data
      const blocks=message.message.content.filter(b=>b.type==='text')
      if (message.interrupted || blocks.length!==1 ||
          (requireStream && !observer?.matches(blocks[0].text))) throw Error('invalid-planning-message')
      return blocks[0].text
    } finally {
      unsubscribe?.()
      signal.removeEventListener('abort',cancel)
      try { await handle.dispose() } finally { detach() }
    }
  }
}
