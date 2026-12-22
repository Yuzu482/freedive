import type { Context } from '@deepseek-ai/cordis'
import type { Agent, AgentOptions } from '@deepseek-ai/dsh-agent'
import type { CommandResult } from '@deepseek-ai/dsh-commands'
import { takeModelConnections } from './host/model-connections.js'
import { executorHost } from './host/executor-session.js'
import { desktopController, type Outcome } from './host/desktop-controller.js'
import type { DesktopPolicy } from './host/desktop-task.js'

export type {FlowPolicy,FlowRule,FlowIntent,FlowQuery} from './host/flow-plan.js'
export { startFocus, startEarlyCheckboxFocus, startControlFocus } from './host/focus.js'
export type { EarlyCheckboxPolicy } from './host/early-checkbox.js'
export { desktopController }
export type { DesktopPolicy, Outcome }
export type { ReceiptPlan, ReceiptStep, ReceiptUpdate } from './host/receipt.js'
export type { StreamPlanning, PlanningBudget, PlanningEvent, CheckboxIntent, DraftIntent } from './host/stream-execution.js'
export type { FixedContext } from './host/request-context.js'
export const name='freedive-desktop'
export const inject=['commands','agents','llm','freedivePtc','computerUse']

function present(out:Outcome):CommandResult{
  const state={finished:'本轮已结束',blocked:'操作被阻止',failed:'本轮失败',replaced:'已改口',
    stopped:'已停止',timeout:'本轮超时',unverified:'结果未核验'}[out.status]
  const verified=out.evidence.filter(e=>e.status==='verified').length
  const confirmed=out.status==='finished' && !out.reply && verified>0 && verified===out.evidence.length
    ? out.evidence.map(e=>e.op==='type'?'输入内容与要求一致':e.op==='click'?'已核验点击结果':e.checked?'已勾选':'已取消勾选').join('、') : ''
  const counts=out.localAX
    ? `派发 ${out.dispatched} 次，NEXT 回执 ${out.receipts-out.localAX.confirmed} 次，局部 AX 确认 ${out.localAX.confirmed} 次，最终核验 ${verified} 项。`
    : `派发 ${out.dispatched} 次，收到回执 ${out.receipts} 次，核验步骤 ${verified} 项。`
  const text=[state,counts,
    out.dispatched>out.receipts || (out.status!=='finished' && out.dispatched>verified)
      ?'已有操作可能生效，请核对后再继续。':'',
    out.status!=='finished' && verified?'此前已核验的操作不会自动撤销，请核对当前状态。':'',
    confirmed?'按操作顺序核验，'+confirmed+'。':'',
    out.reply?'模型回复（以核验记录为准）\n'+out.reply:''].filter(Boolean).join('\n')
  return {kind:out.status==='finished'?'success':'error',text}
}

/** Per-process human command. No binding or desktop permissions are inferred from model text. */
export function installDesktop(ctx:Context){
  type Controller=ReturnType<typeof desktopController>
  const owners=new Map<Agent,Controller>()
  const release=async(agent:Agent)=>{
    const runtime=owners.get(agent)
    if(!runtime)return
    await runtime.close()
    if(owners.get(agent)===runtime)owners.delete(agent)
  }
  const unregister=ctx.commands.register({
    name:'freedive',description:'桌面协作，支持 stop、replace 和 status',recordInput:false,
    async handler({agent,rawInput,signal}):Promise<CommandResult>{
      const controller=owners.get(agent)
      if(!controller)return {kind:'error',text:'当前会话未绑定专用桌面权限。'}
      const line=rawInput.trim()
      if(line==='stop'){
        const phase=controller.receipt?.phase
        const drain=controller.stop()
        if(phase && ['waiting','window-changed','checkbox-observed','received'].includes(phase)){
          // The signal has revoked all further writes synchronously. Keep the controller
          // busy until the old task actually drains, including for replace and shutdown.
          void drain.catch(()=>{})
          return {kind:'success',text:'已停止后续操作，正在等待 NEXT 收尾。已派发的动作可能已经生效。'}
        }
        await drain
        return {kind:'success',text:'已停止，不会撤销已经派发的动作。'}
      }
      if(line==='status'){
        if(controller.stopping)return {kind:'success',text:'正在停止，等待已派发的调用收尾。'}
        const receipt=controller.receipt
        const phases={waiting:'等待 NEXT 回执','window-changed':'目标窗口发生变化，等待 NEXT 回执',
          'checkbox-observed':'复选框暂时符合预期，等待 NEXT 回执和回读',
          received:'已收到 NEXT 回执，正在回读',verified:'回读已核验',unverified:'回读未确认',interrupted:'操作中断，结果待核对'}
        const work=receipt?'第 '+receipt.index+' 次操作，'+phases[receipt.phase]:controller.busy?'正在执行':'空闲'
        const planning={planning:'正在规划',thinking:'规划 Agent 正在推理',streaming:'正在接收计划',stopped:'规划已停止'}
        return {kind:'success',text:controller.planner?work+'。'+planning[controller.planner]:work}
      }
      if(!line||line==='replace')return {kind:'error',text:'请输入完整的桌面任务。'}
      if(signal.aborted)return {kind:'error',text:'任务已取消。'}
      const replace=/^replace\s+/.test(line)
      if(!replace&&controller.busy)return {kind:'error',text:'任务执行中，可用 replace 加完整新目标，或 stop。'}
      try{
        const work=replace?controller.replace(line.replace(/^replace\s+/,'')):controller.submit(line)
        const stop=()=>{if(owners.get(agent)===controller && controller.generation===generation)void controller.stop()}
        const generation=controller.generation
        signal.addEventListener('abort',stop,{once:true})
        try{return present(await work)}finally{signal.removeEventListener('abort',stop)}
      }catch{return {kind:'error',text:'桌面任务未完成，请检查专用宿主和授权。'}}
    },
  })
  // Return the promise so DSH can contain and record a failed final drain.
  ctx.on('agent/disposed',({agent})=>release(agent))
  let closed=false
  ctx.effect(()=>{
    const connections=takeModelConnections()
    return async()=>{
      closed=true
      try{
        unregister()
        const drained=await Promise.allSettled([...owners.keys()].map(release))
        const failure=drained.find(r=>r.status==='rejected')
        if(failure)throw failure.reason
      }finally{
        await connections?.close()
      }
    }
  })
  return {
    bind(agent:Agent,policy:DesktopPolicy,options:AgentOptions,cwd:string,settings?:Parameters<typeof desktopController>[2]){
      if(closed||owners.has(agent)||ctx.freedivePtc.bound(agent))throw Error('invalid-command-owner')
      const runtime=desktopController(executorHost(ctx,options,cwd),
        {...policy,finishOnVerified:policy.finishOnVerified??'simple'},settings)
      owners.set(agent,runtime)
      return {prewarm:runtime.prewarm,stop:runtime.stop,close:()=>owners.get(agent)===runtime?release(agent):Promise.resolve()}
    },
  }
}
declare module '@deepseek-ai/cordis' {
  interface Context { freediveDesktop: ReturnType<typeof installDesktop> }
}
export function apply(ctx:Context){ctx.provide('freediveDesktop',installDesktop(ctx))}
