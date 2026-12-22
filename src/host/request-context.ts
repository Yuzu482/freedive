// Model-facing presentation for one dedicated live Agent. Use the DSH prompt
// and registry interfaces so request/header and the sent schema stay identical.
import { createHash } from 'node:crypto'
import type { Agent } from '@deepseek-ai/dsh-agent'
import { scopeOf } from '@deepseek-ai/dsh-scope'
import type { AssembleContext, PromptPresentation } from '@deepseek-ai/dsh-system-prompt'
import type { ToolDefinition, ToolRegistry } from '@deepseek-ai/dsh-tools'
import { apply as emptyNativeRoot } from '@deepseek-ai/dsh-tool-registry-native'
import type {} from '@deepseek-ai/dsh-subagent'
import type {} from '@deepseek-ai/dsh-exec-host'
import type {} from '@deepseek-ai/dsh-ptc-runtime'

export type FixedContext = Readonly<{system?:boolean,tools?:boolean,runtime?:boolean}>
type Role='executor'|'planner'
type View=Pick<ToolRegistry,'get'|'getAll'>
const hash=(text:string)=>createHash('sha256').update(text).digest('hex')

// Only these unmodified 0.3.0-rc.3 instructions describe unavailable tools.
// A matching name alone never permits removing a host or third-party section.
const unused=new Map([
  ['tool:bash','647bd85ba2e8c2a558ff8902caf03cf83f594bc35ac40ed905a10f61c73ec071'],
  ['tool:jobs','ba71da85048b2bdae09b9ae98312ba23e81566590f59683da2802f4d88fb113c'],
  ['tool:web_search','4142c297778f27fa7aa2bc88ea64fa32387a5147735123b4a80f33204f4ac9bc'],
  ['tool:web_fetch','4fe4c0ce663c91779f95ccd34ad4a9d5b255972b7117661e0924c542c22d5452'],
  ['tool:goal','ebf10b6ae98497f35a3af0f333cf99eb372e52e76c9046c18f0ffc4765e7cdfb'],
  ['tool:workflow','4e6240cecbf5ca92749fa3fe008d8e14aa6ef2d0da79e18c99fd44a79c31f277'],
])
const sdkPrefix='d2f589e24a311f6e60dd04113d1f59160c122212701241acae8f3dbd0110a0ed'
const fdManual='e36ef60aab9d007fbbdec293cee2bc4c7963992d248976455708bf6282e8958d'
const ptcOnly='2c0220690b26c539f2655158ec478bcba7717d750e19712ac1e78040093bbace'

export function compactGuidance(p:PromptPresentation,role:Role):PromptPresentation {
  // Do not merge or discard homonymous sections contributed by other plugins.
  if(p.sections.some(s=>s.complete) || new Set(p.sections.map(s=>s.name)).size!==p.sections.length)return p
  const ordinary=p.sections.filter(s=>!s.retire && s.replacement===undefined)
  const known=(name:string,digest:string)=>ordinary.some(s=>s.name===name &&
    s.interpolate===false && hash(s.text)===digest)
  // The PTC SDK must have been rendered for this exact ToolStep first.
  // Only omit P74's recognized remainder when our stricter fd manual is present.
  const redundant=role==='executor' && known('freedive:light-ptc',fdManual) &&
    known('tools:sdk',sdkPrefix) && known('tools:ptc-only',ptcOnly)
  return {...p,sections:p.sections.filter(s=>{
    if(!ordinary.includes(s))return true
    if(redundant && (s.name==='tools:sdk'||s.name==='tools:ptc-only'))return false
    const digest=unused.get(s.name)
    return !digest || hash(s.text)!==digest
  })}
}

const replPrefix='eef0d17bf609e01efc02b5e107560f0237a299298c72eab8a256fd05ed650da2'
const boundary='Direct filesystem access follows'
const brief='Use only the literal await fd call in the task and a short description. No other code, options, or retries. '
export function compactDescription(description:string){
  const end=description.indexOf(boundary)
  // Keep all runtime policy, state-loss, cancellation and escalation notices.
  return end>0 && hash(description.slice(0,end))===replPrefix?brief+description.slice(end):description
}

// A scoped, local-only view over the original PTC entry. It neither creates a
// second runtime nor implements dispatch. The same entry must remain visible
// at every lookup. The provider follows origin to pin the real SDK bindings.
export function localView(agent:Agent,base:ToolDefinition,local:()=>boolean):ToolRegistry{
  let source:View|undefined
  function current(){
    if(!source || !local() || source.get('run_code',agent)!==base)return false
    const roots=source.getAll(agent)
    return roots.length===1 && roots[0]===base
  }
  const presented:ToolDefinition=Object.freeze({...base,origin:base,
    get parameters(){return base.parameters},
    get description(){return compactDescription(base.description)},
  })
  return {
    register(){throw Error('read-only-tool-view')},
    include(roots){
      const entries=roots.getAll(agent)
      if(source || roots.get('run_code',agent)!==base || entries.length!==1 || entries[0]!==base)
        throw Error('unexpected-ptc-root')
      source=roots
      return ()=>{source=undefined}
    },
    get(name,viewer){
      if(viewer!==agent)return source?.get(name,viewer)
      return name==='run_code' && current()?presented:undefined
    },
    getAll(viewer){
      if(viewer!==agent)return source?.getAll(viewer)??[]
      return current()?[presented]:[]
    }
  }
}

const identityName='subagent:identity'
const identity='You are the root agent. Your name is "lead".'
const fullIdentity=identity+'\n\nTo message other agents, use send_message({ agent: "<agent-name>", message: "..." }).'+
  '\nUse list_agents({}) to find your collaborator agents and their names.'

/** Call after the executor has a valid stream preview, or on a fresh planner.
 * Each effect belongs to the Agent scope. The executor also disposes it at the
 * end of this submission so later non-stream requests retain the host profile. */
export function requestContext(agent:Agent,role:Role,profile:FixedContext,stop:()=>void){
  const scope=agent.ctx
  if(scopeOf(scope)!==agent)throw Error('unscoped-request-context')
  const cleanup:(()=>void)[]=[]
  const tools=profile.tools===true
  const system=profile.system===true
  const runtime=profile.runtime===true
  let shadowed=false
  if(tools && role==='planner'){
    // restrict([]) alone leaves the run_code root. The native registry with
    // an empty allowlist also excludes any tools registered on this scope.
    emptyNativeRoot(scope,{allow:[]})
  }else if(tools && agent.session.firstLiveSeq===0 && !scope.get('execHosts')){
    // Resumed sessions need PTC's original entry for its retained-state notice.
    let live=true
    const local=()=>live && !scope.get('execHosts')
    const [base,...rest]=scope.tools.getAll(agent)
    if(local() && base && !rest.length && base.name==='run_code' && base.host==='bound' &&
       !base.resolveHost && !base.origin && compactDescription(base.description)!==base.description){
      cleanup.push(scope.tools.setHosts(localView(agent,base,local)))
      cleanup.push(scope.on('ptc-runtime/state-lost',({owner})=>{
        if(owner!==agent || !live)return
        live=false
        stop()
      }))
    }
  }
  function isLead(){
    try{
      const names=scope.get('subagents')?.namesOf(agent)
      return names?.parent===undefined && names?.self==='lead'
    }catch{return false}
  }
  return {
    present(p:PromptPresentation,context:AssembleContext){
      if(context.agent!==agent || context.scope!==agent || context.session!==agent.session ||
         context.toolStep?.agent!==agent)return p
      const entries=context.toolStep.declarations
      if(role==='planner' && tools && entries.length)throw Error('planner-tools-present')
      if(role==='executor' && (entries.length!==1 || entries[0].name!=='run_code'))throw Error('expired-ptc-view')
      if(p.sections.some(s=>s.complete))return p
      // refreshContext resolves registered facts again on every attempt.
      // Preserve the required root identity, omit only unavailable chat tools.
      // Leave non-root identities, unfamiliar providers and all policies alone.
      if(runtime && !shadowed && isLead() && p.contexts.some(c=>c.name===identityName &&
         c.interpolate===false && c.text===fullIdentity)){
        cleanup.push(scope.systemPrompt.context({name:identityName,required:true,interpolate:false,
          order:scope.systemPrompt.getContextOrder('SUBAGENT_DELEGATION'),text:context=>{
            if(context.agent!==agent || !isLead())throw Error('unexpected-agent-identity')
            return identity
          }}))
        shadowed=true
      }
      return system?compactGuidance(p,role):p
    },
    dispose(){while(cleanup.length)cleanup.pop()!()}
  }
}
