import {fromUIA} from './windows.js'
import type { Journal } from './workflow.js'
import { randomUUID } from 'node:crypto'
import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-agent-default-model'
import type { Agent } from '@deepseek-ai/dsh-agent'
import { installModelSelection,assembleContextFor } from '@deepseek-ai/dsh-agent'
import type { SessionId } from '@deepseek-ai/dsh-session'
import type {} from '@deepseek-ai/dsh-session-persistence'
import { ToolStep } from '@deepseek-ai/dsh-tools/pipeline'
import type {} from '../light-ptc.js'
import type {} from '../desktop.js'
import { actions,readName } from '../host/light-commands.js'
import {navigationView,description,moveReceipt,chord,wheel} from '../host/window-navigation.js'
import { controlBindings } from '../host/executor-session.js'
import { setValue,validFlowReceipt } from '../host/flow-plan.js'
import { desktopPolicy,instruction,safeText } from './policy.js'
import type {} from '../early-ptc-registry.js'
import {localPress} from '../host/early-binding.js'
import {buttonStepAudit} from './button-step-audit.js'
import {buttonAudit,type ButtonPreview,type Reconciliation} from './button-audit.js'
import {confirmedButton,type ButtonEffect,type ButtonChange} from '../host/button-effect.js'
import type { Progress } from '../host/dynamic-task.js'
import { intent,privateGoal } from './intent.js'
import { current,pinnedObservations,type ReadStatus } from './target.js'
import type { ToolCallId } from '@deepseek-ai/dsh-llm/types'
import type { Execute, Execution } from './resident.js'
import { AuditUnavailable,checkpoint,commandAudit,type AuditSummary } from './audit.js'

declare module '@deepseek-ai/dsh-session/types' {
  interface SessionEventMap {
    'freedive/button-reconciled':Reconciliation
    'freedive/command-incomplete':{stage:'dispose'|'events'|'owner',reason:string}
    'freedive/workflow':Parameters<Journal>[0]
    'freedive/command-settled':AuditSummary & {navigation?:{kind:string,verified:boolean},workflow?:Execution['workflow'],reads:number,readbacks:number,dispatched:number}
    'freedive/pinned-read':{callId:ToolCallId,readback:boolean,followup?:true,status:ReadStatus|'provider-error'}
  }
}

type Action=NonNullable<ReturnType<Context['freedivePtc']['pendingApproval']>>
type Task=Execution & {
  audit:ReturnType<typeof commandAudit>
  executor?:Agent
  planner?:Agent
  refused:boolean
  blocked:boolean
  asked:Set<string>
  allowed:Set<string>
  reads:number
  readbacks:number
  observe:ReturnType<typeof pinnedObservations>
  requests:number
  dispatched:number
  verified:Progress[]
  buttons:ReturnType<typeof buttonAudit>
  preview?:ButtonPreview
  effect?:ButtonEffect
  navigationVerified?:boolean
  latestView?:string
  delayed:boolean
  localAttempts:number
  localConfirmed:number
  declinedStep:boolean
}

function describeChange(effect?:ButtonChange){
  return effect==='overlay'?'出现相关弹层':effect==='content'?'出现相关内容和控件':
    effect==='button-state'?'按钮状态已变化':'关联控件状态已变化'
}

type Evidence=Pick<Task,'preview'|'verified'|'effect'|'readbacks'|'dispatched'|'refused'|'delayed'|'blocked'|'reads'|'input'> & Partial<Pick<Task,'localAttempts'|'localConfirmed'|'declinedStep'|'navigationVerified'>>
export function report(t:Evidence,title:string,result?:{kind:string,text?:string}){
  const action=t.input.mode==='act'?intent(t.input.goal,title):undefined
  if(action?.op==='navigate'){
    const ok=t.navigationVerified===true&&t.dispatched===1&&t.readbacks===1&&t.reads>=2&&
      !t.delayed&&!t.blocked&&!t.refused&&result?.kind==='success'
    return {ok,message:ok?'已核验窗口变化。'+description(action.move):
      t.refused?'未获批准，已停止。':t.dispatched?'已派发，未核验到预期结果。停止后续操作，不自动重试。':'窗口、控件或操作条件不符，未派发。'}
  }
  if(action?.op==='pair'){
    const [button,box]=t.verified
    const valid=t.verified.length===2 && button.op==='click' && button.label===action.label &&
      button.status==='verified' && button.effect===t.effect && (t.effect==='linked-state'||t.effect==='button-state') &&
      box.status==='verified' && box.op==='ensure' && box.label===action.next.label && box.checked===action.next.checked &&
      !t.blocked && !t.delayed && !t.refused && !t.declinedStep && result?.kind==='success' &&
      t.readbacks===t.dispatched && t.dispatched+(t.localAttempts??0)===2 &&
      (t.localAttempts??0)===(t.localConfirmed??0) && (!t.preview||!t.preview.invalidated&&t.preview.effect===t.effect)
    if(valid)return {ok:true,message:'已核验两步界面变化。点击 '+JSON.stringify(action.label)+' 后，'+
      describeChange(confirmedButton(t.effect)?t.effect:undefined)+'。已'+(box.checked?'勾选 ':'取消勾选 ')+JSON.stringify(box.label)+'。'}
    const reason=t.refused||t.declinedStep?'未获批准或审批已过期。':
      t.dispatched!==t.readbacks?'回读不完整。':t.delayed?'回执异常。':'界面或操作证据不足。'
    const sent=t.dispatched+(t.localAttempts??0)
    return {ok:false,message:(t.preview?'已撤回提前核验结果。':'')+reason+
      (sent>=2?'两步均可能已生效，未自动撤销。请核对窗口，勿重复执行。':
        sent?'第一步可能已生效，未派发第二步。请核对窗口。':'未派发操作。')}
  }
  // A model reply, a delivery receipt or even a progress flag alone cannot
  // establish a click. Require the corresponding executor audit event.
  const conflict=!!t.preview && (t.preview.invalidated||t.preview.effect!==t.effect||t.delayed||t.blocked||result?.kind!=='success')
  const verified=t.verified.filter(step=>step.op!=='click'||
    (!conflict&&t.dispatched===1&&t.readbacks===1&&step.status==='verified'&&
     confirmedButton(step.effect)&&step.effect===t.effect))
  const n=verified.length
  const detail=verified.map(step=>{
    if(step.op==='click'){
      const change=describeChange(confirmedButton(step.effect)?step.effect:undefined)
      return '点击 '+JSON.stringify(step.label)+' 后，'+change+'。仅核验了界面变化。'
    }
    const verb=step.op==='type'?'已核验输入':step.checked?'已勾选':'已取消勾选'
    return verb+' '+JSON.stringify(step.label)
  })
  const evidence=['已派发 '+t.dispatched+' 次，已核验 '+n+' 项。',...detail].join('\n')
  const withdrawn=t.preview?'已撤回提前核验结果。':''
  const failure=(message:string)=>({ok:false,message:withdrawn+message+'\n'+evidence})
  if(t.refused)return failure('本次操作未获批准，已停止。')
  if(t.dispatched!==t.readbacks)return {ok:false,message:withdrawn+'操作回读不完整，未能确认结果。请查看窗口，勿重复执行。\n已派发 '+
    t.dispatched+' 次，收到有效回读 '+t.readbacks+' 次。'}
  const reason=t.effect==='receipt'?'回执异常':t.effect==='warning'?'出现警告或错误':
    t.effect==='unchanged'?'未观察到相关变化':t.effect==='unstable'?'回读期间窗口发生变化':
    t.effect==='incomplete'?'控件信息不足':'无法将变化与按钮对应'
  if(conflict||t.delayed||t.dispatched>n)return failure(t.dispatched&&action?.op==='click'?
    '已回读窗口，'+reason+'，未能确认结果。请核对实际效果，勿重复点击。':'有操作未能确认结果，请查看窗口，勿重复执行。')
  if(t.blocked||result?.kind!=='success'||!t.reads)return failure(!t.reads?
    '未能完成观察，请检查窗口、权限或模型登录状态。':
    t.input.mode==='read'?'本轮只读，未执行操作。请尝试询问具体控件。':
    action?'窗口、控件或计划未通过核验。请确认控件名称和当前状态。':
      '未识别出明确的操作和完整控件名称。请用「勾选」加控件全名，或切换到只读。')
  if(n && !verified.every(step=>action && (action.op==='ensure'?
    step.op==='ensure' && action.labels.includes(step.label) && step.checked===action.checked :
    action.op===step.op && action.label===step.label)))
    return failure('回读结果与本轮目标不完全一致，请核对当前窗口。')
  if(action?.op==='ensure'){
    const missing=action.labels.filter(label=>!t.verified.some(step=>
      step.op==='ensure'&&step.checked===action.checked&&step.label===label))
    if(missing.length)return failure('未能核验 '+missing.map(s=>JSON.stringify(s)).join('、')+'。请检查是否已满足。')
  }
  if(n)return {ok:true,message:evidence+(t.dispatched?'':'\n目标已满足，未作修改。')}
  if(action)return failure('没有找到可核验的操作结果，未作修改。请检查控件名称和当前状态。')
  const answer=result.text?.split('模型回复（以核验记录为准）\n')[1]
    ?.replace(/[\p{Cf}\p{Cs}]|[^\S\n ]/gu,' ').replace(/[\x00-\x09\x0b-\x1f\x7f-\x9f]/gu,'').trim()
  if(!answer)return failure('本轮未修改窗口，也没有取得可展示的回答。')
  const content=Array.from(answer)
  return {ok:true,answer,message:'只读结果，未修改窗口。模型回答如下。\n'+content.slice(0,1500).join('')+
    (content.length>1500?'…（已截短）':'')}
}

export function describe(a:Action){
  if(!safeText(a.label,100))return
  if(a.op==='navigate')return safeText(a.detail,400)?a.detail:undefined
  const name=JSON.stringify(a.label)
  if('until' in a && a.op==='ensure' && typeof a.checked==='boolean' && a.role==='AXCheckBox')
    return '第 2 步。前一步仅初步核验，NEXT 回执尚未返回。允许本机通过 AXPress '+(a.checked?'勾选 ':'取消勾选 ')+name+
      ' 一次吗？如果前一步随后失效，已执行的操作不会自动撤销。'
  const note=a.independent?'\n这是独立首步，后续规划失败也可能保留此操作。':''
  if(a.op==='ensure'&&a.role==='AXCheckBox'&&typeof a.checked==='boolean')
    return (a.checked?'勾选 ':'取消勾选 ')+name+note
  if(a.op==='click'&&a.role==='AXButton')return '点击按钮 '+name+'。请先确认按钮的实际效果。'
  if(a.op==='type'&&a.role==='AXTextField'&&safeText(a.text,256))return '在空白输入框 '+name+' 中写入\n'+JSON.stringify(a.text)
}

// Create a tool-less owner for the local UI, never a general CLI task.
// All submitted commands still pass through DSH's command and PTC pipelines.
export async function driver(ctx:Context){
  const selection={...ctx.agentDefaultModel.currentSelection(),maxTokens:4096}
  if(selection.provider!=='deepseek-official'||selection.model!=='deepseek-flash'||selection.reasoningEffort!=='off')
    throw Error('unexpected-model')
  const cwd=process.cwd()
  const create=(owner:boolean)=>ctx.agents.create({
    sessionId:('session-'+randomUUID()) as SessionId,agentOptions:selection,meta:{cwd},
    setup(scope){
      installModelSelection(scope)
      scope.tools.restrict({allow:owner?[]:[...controlBindings]})
    },
  })
  if(ctx.computerUse.providerName!=='cua-driver-native')throw Error('native-provider-required')
  const handle=await create(true)
  const owner=handle.agent
  let active:Task|undefined
  let disabled=false
  function live(t:Task){
    return active===t&&!disabled&&!t.signal.aborted&&current(t.lease)&&
      (t.dispatched>0||!t.planLive||t.planLive())
  }
  ctx.on('agent/created',({agent})=>{
    const t=active
    if(!t)return
    if(!t.executor)t.executor=agent
    else if(!t.planner)t.planner=agent
    else throw Error('unexpected-agent')
  })
  ctx.on('session/event',(s,e)=>{
    const t=active
    if(!t||(s!==owner.session&&s!==t.executor?.session&&s!==t.planner?.session))return
    t.audit.observe(s.id,e)
    if(s===t.executor?.session){
      const preview=t.buttons.observe(e)
      if(preview && live(t) && t.dispatched===1 && t.readbacks===0){
        t.preview=preview
        t.progress(preview.invalidated?'界面再次变化，已撤回提前核验结果，等待最终回读':
          '初步核验到'+describeChange(preview.effect)+'，等待 NEXT 回执和最终回读')
      }
    }
    if(e.type==='freedive/button-effect' && s===t.executor?.session){
      const pair=t.input.mode==='act'&&intent(t.input.goal,t.lease.target.title)?.op==='pair'
      if(t.effect || t.dispatched!==t.readbacks || (pair?t.dispatched<1||t.dispatched>2:t.dispatched!==1))t.blocked=true
      else {
        t.effect=e.data.effect
        if(!pair&&confirmedButton(t.effect)&&live(t)&&!t.blocked&&!t.delayed&&
           (!t.preview||(!t.preview.invalidated&&t.preview.effect===t.effect)))t.progress('已核验 1 步')
      }
    }
  })
  ctx.on('tools/pre-execute',async(e,next)=>{
    const t=active
    if(!t||!live(t)||!e.agent||e.agent!==t.executor||!ctx.freedivePtc.bound(e.agent)||e.host||
       e.signal.aborted||!e.toolStep||e.toolStep.agent!==e.agent || t.refused || t.blocked)
      return {kind:'deny',reason:'dedicated-executor-required'}
    return next()
  },{prepend:true})
  ctx.on('llm/stream',(opt,next)=>{
    const t=active
    if(!t||!live(t)||t.refused||t.blocked||opt.provider!==selection.provider||opt.model!==selection.model||
       !opt.sessionId||(opt.sessionId!==t.executor?.session.id&&opt.sessionId!==t.planner?.session.id)||
       ++t.requests>10)throw Error('request-outside-task')
    return next()
  },{prepend:true})
  // Validate the structured SDK reply before PTC or the model can use it.
  // The proof has no window title, AX text, credential or executable token.
  ctx.on('tools/execute',async(e,next)=>{
    if(e.name!==readName)return next()
    const t=active
    const denied=()=>{
      const message='pinned-observation-rejected'
      return {isError:true as const,error:{message},content:[{type:'text' as const,text:message}]}
    }
    if(!t||!live(t)||!e.agent||e.agent!==t.executor||e.signal.aborted)return denied()
    const readback=t.dispatched>t.readbacks
    const followup=!readback && t.dispatched===1 && !t.effect && t.input.mode==='act' &&
      intent(t.input.goal,t.lease.target.title)?.op==='click'
    let r=await next()
    if(process.platform==='win32'&&!r.isError&&r.value&&typeof r.value==='object'&&!Array.isArray(r.value)){
      const view=fromUIA(r.value.structuredContent)
      if(!view)return denied()
      r={...r,value:Object.assign({...r.value},{structuredContent:view})}
    }
    const status=r.isError?'provider-error':await t.observe(
      (r.value as {structuredContent?:unknown}|undefined)?.structuredContent,readback||followup)
    e.agent.session.append('freedive/pinned-read',{callId:e.callId,readback,...(followup?{followup:true as const}:{}),status})
    if(r.isError)return r
    if(status!=='ok'||!live(t)||e.signal.aborted){
      t.blocked=true
      return denied()
    }
    if(!readback&&t.input.mode==='read'){
      const snapshot=(r.value as {structuredContent?:unknown}|undefined)?.structuredContent
      t.sourceSnapshot?.(snapshot)
      if(t.planNavigation)t.latestView=navigationView(snapshot,label=>safeText(label,96)&&!privateGoal(label))
    }
    if(readback)t.readbacks++
    return r
  })
  ctx.on('tools/result',(e,r)=>{
    const t=active
    if(!t||e.agent!==t.executor||r.isError)return
    if(e.name===readName)t.reads++
    if((e.name===wheel||e.name===chord)&&!moveReceipt(e.name,r.value))t.delayed=true
    if((e.name===actions[0]||e.name===setValue)&&!validFlowReceipt(e.name,r.value))t.delayed=true
  })
  ctx.on('approval/request',async req=>{
    const t=active
    if(!t||!live(t)||t.input.mode!=='act'||t.refused||t.blocked||!t.executor||req.agent!==t.executor||
      !req.callId||req.signal?.aborted||t.asked.size>=6)return 'rejected'
    const a=ctx.freedivePtc.pendingApproval(t.executor,req.callId,req.toolName)
    const detail=a && describe(a)
    if((t.planLive&&t.asked.size>0)||!a||!detail||a.pid!==t.lease.target.pid||a.window_id!==t.lease.target.window_id||
      t.asked.has(a.id)||t.allowed.has(req.callId))return 'rejected'
    t.asked.add(a.id)
    const until='until' in a && a.until instanceof AbortSignal?a.until:undefined
    const questionSignal=until&&req.signal?AbortSignal.any([until,req.signal]):until??req.signal
    const choice=await t.ask(detail,questionSignal)
    if(choice!=='allowed-once'){
      // The original approved NEXT call must still drain and read back.
      if(until)t.declinedStep=true
      else t.refused=true
      return choice
    }
    if(!live(t)||questionSignal?.aborted||
      ctx.freedivePtc.pendingApproval(t.executor,req.callId,req.toolName)?.id!==a.id)return 'cancelled'
    t.allowed.add(req.callId)
    return 'allowed-once'
  },{prepend:true})
  ctx.tools.guard(e=>{
    const t=active
    if(!t||!live(t)||e.agent!==t.executor||e.signal.aborted)return 'no-active-executor'
    if((actions.includes(e.name)||e.name===chord||e.name===setValue||e.name===localPress) && (t.input.mode!=='act'||t.refused||!t.allowed.delete(e.callId)))
      return 'no-panel-approval'
  })

  async function checkBindings(){
    const temp=await create(false)
    try{
      const agent=temp.agent
      ctx.freedivePtc.bindDesktop(agent,{allowApp:()=>false,allowWindow:()=>false,allow:()=>false},()=>undefined)
      const step=ToolStep.capture(ctx.tools,agent)
      const assembled=await ctx.systemPrompt.assemble({...assembleContextFor(agent,AbortSignal.timeout(5000)),
        toolStep:step,modelSelection:selection})
      const sdk=assembled.sections.find(s=>s.name==='tools:sdk')?.text
      if(!sdk || !controlBindings.every(name=>sdk.includes(name)) || assembled.tools.length!==1||
          assembled.tools[0].name!=='run_code')throw Error('missing-ptc-bindings')
    }finally{await temp.dispose()}
  }

  const execute:Execute=async input=>{
    if(disabled||active)throw Error('host-busy')
    if(privateGoal(input.input.goal))return {ok:false,message:'这条指令可能含敏感信息，未发送给模型。请在原应用内自行处理。'}
    const action=input.input.mode==='act'?intent(input.input.goal,input.lease.target.title):undefined
    if(process.platform==='win32'&&action?.op==='navigate')
      return {ok:false,message:'Windows 预览版目前只支持按钮、复选框和空白普通输入框。'}
    const pair=action?.op==='pair'
    const t:Task={...input,audit:commandAudit(),buttons:pair?buttonStepAudit():buttonAudit(),
      localAttempts:0,localConfirmed:0,declinedStep:false,refused:false,blocked:false,asked:new Set(),allowed:new Set(),reads:0,requests:0,
      dispatched:0,readbacks:0,observe:pinnedObservations(input.lease),verified:[],delayed:false}
    active=t
    const policy=desktopPolicy(t.lease,t.input,t.signal,t.progress)
    if(t.planNavigation&&t.input.mode==='read')policy.navigationView=()=>live(t)?t.latestView:undefined
    if(policy.navigation)policy.navigation.verified=ok=>{t.navigationVerified=ok}
    if(pair&&process.env.FREEDIVE_BUTTON_STEPS==='1'&&ctx.freediveAxRegistry)
      policy.buttonStep={registry:ctx.freediveAxRegistry}
    const state=policy.onState
    policy.onState=s=>{
      state?.(s)
      if(s.phase==='rejected'||s.phase==='changed')t.blocked=true
      if(s.phase==='progress'){
        t.verified=s.progress.filter(step=>step.status==='verified' && safeText(step.label,100))
        if(s.progress.at(-1)?.status!=='verified')t.delayed=true
      }
    }
    const permit=policy.allow
    policy.allow=(...args)=>!(policy.pinned?.button&&t.dispatched&&
      !(pair && t.dispatched===1 && args[0].op==='ensure'))&&
      !t.refused&&!t.declinedStep&&!t.blocked&&!t.delayed&&live(t)&&permit(...args)
    policy.onDispatch=stage=>{
      if(stage==='dispatch')t.dispatched++
      if(stage==='ax-dispatch')t.localAttempts++
      if(stage==='ax-confirmed'){
        t.localConfirmed++
        t.progress('两步变化已在本机观察到，正在等待 NEXT 最终核验')
      }
      if(stage==='blocked')t.blocked=true
    }
    let binding:ReturnType<typeof ctx.freediveDesktop.bind>|undefined
    let ok=false
    try{
      binding=ctx.freediveDesktop.bind(owner,policy,selection,cwd,{preload:true,timeoutMs:120000})
      const goal=instruction(t.input,t.lease.target.title)
      const command=await ctx.commands.execute(owner,'/freedive '+goal,[],t.signal)
      const result=report(t,t.lease.target.title,command?.result)
      ok=result.ok
      return result
    }finally{
      let stage:'dispose'|'events'|'owner'='dispose'
      try{
        // DSH teardown cancels, waits for idle, then drains each child writer.
        // A per-child flush during turn/end races the writer's own close.
        await binding?.close()
        stage='events'
        const summary=await t.audit.drain()
        await checkpoint(ctx.sessionPersistence.flush())
        stage='owner'
        const reconciliation=t.buttons.seal(ok&&live(t))
        if(reconciliation)owner.session.append('freedive/button-reconciled',reconciliation)
        owner.session.append('freedive/command-settled',{...summary,...(policy.navigation?{navigation:{kind:policy.navigation.move.kind,verified:ok}}:{}),...(t.workflow?{workflow:t.workflow}:{}),reads:t.reads,readbacks:t.readbacks,dispatched:t.dispatched,
          ...(pair?{localAttempts:t.localAttempts,localConfirmed:t.localConfirmed}:{})})
        await checkpoint(ctx.sessions.flush(owner.session))
      }catch(error){
        disabled=true
        const reason=error instanceof Error&&['audit-timeout','audit-checkpoint','audit-inconsistent'].includes(error.message)
          ?error.message:'unconfirmed'
        try{owner.session.append('freedive/command-incomplete',{stage,reason})}
        catch{/* The same failed writer might also reject this diagnostic. */}
        throw new AuditUnavailable()
      }finally{active=undefined}
    }
  }
  const journal:Journal=async event=>{
    try{
      owner.session.append('freedive/workflow',event)
      await checkpoint(ctx.sessions.flush(owner.session))
    }catch{disabled=true;throw new AuditUnavailable()}
  }
  return {checkBindings,execute,journal,async close(){disabled=true;await handle.dispose()}}
}
