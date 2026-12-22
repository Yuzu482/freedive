import { randomUUID } from 'node:crypto'
import { AuditUnavailable } from './audit.js'
import type { ApprovalOutcome } from '@deepseek-ai/dsh-user-approval/types'
import { input, type Input } from './policy.js'
import { workflow,type Journal,type Route } from './workflow.js'
import { current, type Lease } from './target.js'

export type Phase='hidden'|'opening'|'ready'|'working'|'approval'|'stopping'|'result'|'error'
export type View={kind:'view',phase:Phase,message:string,scope?:string,app?:string,title?:string,
  task?:string,question?:string,detail?:string,practice?:boolean}
export type Execution={
  lease:Lease
  workflow?:{flow:string,index:number}
  planLive?:()=>boolean
  planNavigation?:boolean
  sourceSnapshot?:(snapshot:unknown)=>void
  input:Input
  signal:AbortSignal
  progress:(message:string)=>void
  ask:(detail:string,signal?:AbortSignal)=>Promise<ApprovalOutcome>
}
export type Execute=(exec:Execution)=>Promise<{ok:boolean,message:string,answer?:string}>
type Run={id:string,abort:AbortController,done:Promise<void>,replacement?:Input}
type Question={id:string,detail:string,answer:(choice:ApprovalOutcome)=>void}
type Source=(signal:AbortSignal)=>Promise<Lease>

// One process, one panel, one live window, at most one operation. Scope and
// question ids rotate even for identical tasks in the same unchanged window.
export function resident(capture:Source,execute:Execute,send:(view:View)=>void,
  journal:Journal=async()=>{throw new AuditUnavailable()},
  activate?:(from:Lease,to:Route,signal:AbortSignal)=>Promise<(fresh:Lease)=>boolean>){
  let changing=false
  let opening:AbortController|undefined, lease:Lease|undefined, scope:string|undefined
  let task:Run|undefined, question:Question|undefined
  let closed=false, visible=false, cleanupFailed=false
  let auditFailed=false
  const auditWarning='无法确认审计记录已保存。已停止后续操作，请先核对已派发的步骤，再重新启动 Freedive。'
  const observations=new Set<Promise<void>>()
  let cleanup=Promise.resolve()
  function release(old:Lease){
    try{
      const closing=old.close()
      if(closing)cleanup=Promise.all([cleanup,closing]).then(()=>{},()=>{cleanupFailed=true})
    }catch{cleanupFailed=true}
  }
  let last:View={kind:'view',phase:'hidden',message:''}
  function show(phase:Phase,message:string){
    last={kind:'view',phase,message,scope,app:lease?.target.name,title:lease?.target.title,
      ...(scope && lease?.practice?{practice:true}:{}),
      ...(scope?{task:task?.id,question:question?.id,detail:question?.detail}:{})}
    if(!closed)send(last)
  }
  function stop(replacement?:Input){
    if(!task)return
    task.replacement=replacement
    task.abort.abort()
    question?.answer('cancelled')
    if(visible && lease)show('stopping',replacement?'正在收尾，随后执行新指令':'已停止后续操作，等待在途调用结束')
  }
  function clear(){
    const old=lease
    scope=lease=undefined
    opening?.abort()
    opening=undefined
    stop()
    if(old)release(old)
  }
  function expired(){
    clear()
    if(visible)show('error','窗口已变化或无法确认。已停止后续操作，请核对已派发的步骤并重新唤醒。')
  }
  async function wake(){
    if((task && visible) || opening || closed)return
    // Hiding revokes the old scope immediately. Wait for its DSH session
    // to drain before acquiring a new lease, even on a rapid second wake.
    const prior=task
    clear()
    visible=true
    if(auditFailed)return show('error',auditWarning)
    const source=opening=new AbortController()
    show('opening','正在确认前台窗口')
    try{
      if(prior)await prior.done
      await cleanup
      if(cleanupFailed)throw Error('lease-cleanup-failed')
      if(closed||opening!==source)return
      const found=await capture(source.signal)
      if(closed||opening!==source||!current(found)){
        release(found)
        if(opening===source)expired()
        return
      }
      lease=found
      scope=randomUUID()
      found.lost.addEventListener('abort',()=>{if(lease===found&&!changing)expired()},{once:true})
      show('ready',process.platform==='win32'?'任务和控件摘要会发给模型。可只读询问，或勾选逐步确认后操作当前窗口。':found.practice?'输入当前窗口的任务，每次修改前都会请你确认。':
        '可输入单步指令，或用「自主：」描述目标。每次修改前都会请你确认。\n流程窗口标记 @'+found.target.bundle+'「'+found.target.title+'」')
    }catch{
      if(opening===source)show('error',process.env.FREEDIVE_PRACTICE_PID!==undefined?
        '练习模式仅允许操作自带的「显示选项」窗口。请收起面板，切回练习窗口后重新唤醒。':
        '无法确认当前窗口。请检查辅助功能权限，切到有标题的应用窗口后重试。')
    }finally{if(opening===source)opening=undefined}
  }
  function ask(run:Run,detail:string,signal?:AbortSignal):Promise<ApprovalOutcome>{
    const cancel=run.abort.signal
    if(task!==run||!lease||!current(lease)||cancel.aborted||signal?.aborted||question)return Promise.resolve('cancelled')
    return new Promise(resolve=>{
      const abort=()=>item.answer('cancelled')
      const timer=setTimeout(abort,60_000)
      const item:Question={id:randomUUID(),detail,answer(choice){
        if(question!==item)return
        clearTimeout(timer)
        question=undefined
        cancel.removeEventListener('abort',abort)
        signal?.removeEventListener('abort',abort)
        if(signal?.aborted||cancel.aborted||!lease||task!==run||!current(lease))choice='cancelled'
        resolve(choice)
        if(task===run && !cancel.aborted && lease)show('working',
          choice==='allowed-once'?'仅批准本次，正在重新核对目标':choice==='rejected'?'已拒绝，正在收尾':'确认已失效，正在收尾')
      }}
      question=item
      cancel.addEventListener('abort',abort,{once:true})
      signal?.addEventListener('abort',abort,{once:true})
      show('approval','请核对本次操作')
    })
  }
  function start(value:Input){
    if(!lease||!current(lease))return expired()
    let target:Lease=lease
    scope=randomUUID()
    const run:Run={id:randomUUID(),abort:new AbortController(),done:Promise.resolve()}
    task=run
    const signal=run.abort.signal
    const progress=(message:string)=>{
      if(task===run&&lease===target&&!signal.aborted&&!question)show('working',message)
    }
    async function move(route:Route,index:number){
      if(!activate||target.practice||signal.aborted||!current(target))return
      const choice=await ask(run,'切到已运行的 '+route.bundle+'，读取窗口「'+route.title+'」并把相关控件发给模型？这会改变前台应用。')
      await journal({flow:run.id,index,phase:choice==='allowed-once'?'activation-approved':'activation-refused'})
      if(choice!=='allowed-once'||signal.aborted||!await target.focus.confirm(target.ticket)||!current(target)||signal.aborted)return
      changing=true
      let fresh:Lease|undefined
      const source=new AbortController()
      const abort=()=>source.abort()
      signal.addEventListener('abort',abort,{once:true})
      try{
        progress('正在切换应用并核对新窗口')
        const matches=await activate(target,route,signal)
        signal.throwIfAborted()
        fresh=await capture(source.signal)
        if(signal.aborted||lease!==target||fresh.practice||!current(fresh)||!matches(fresh)||
            fresh.target.bundle!==route.bundle||fresh.target.title!==route.title)return
        const old=target
        lease=target=fresh
        fresh=undefined
        scope=randomUUID()
        const bound=target
        bound.lost.addEventListener('abort',()=>{if(lease===bound&&!changing)expired()},{once:true})
        release(old)
        changing=false
        await cleanup
        if(cleanupFailed||signal.aborted||!current(bound))return
        progress('已确认新窗口，重新读取控件')
        return bound
      }catch{return}
      finally{
        signal.removeEventListener('abort',abort)
        if(fresh)release(fresh)
        if(changing){
          changing=false
          if(lease===target)expired()
        }
      }
    }
    run.done=Promise.resolve().then(async()=>{
      let result={ok:false,message:'本轮未完成，请检查桌面权限和模型连接。已派发的操作可能已经生效。'}
      try{
        if(!signal.aborted && await target.focus.confirm(target.ticket) && current(target) && !signal.aborted){
          result=await workflow({lease:target,input:value,signal,progress,ask:(detail,s)=>ask(run,detail,s)},execute,move,journal,run.id)
        }else if(!signal.aborted && target===lease)expired()
      }catch(error){
        if(error instanceof AuditUnavailable){
          auditFailed=true
          clear()
          if(visible)show('error',auditWarning)
        }
        // Other errors use the fixed message above, never the raw payload.
      }finally{
        question?.answer('cancelled')
        if(task===run)task=undefined
      }
      if(closed||!visible||target!==lease)return
      if(!current(target))return expired()
      if(run.replacement)return start(run.replacement)
      scope=randomUUID()
      if(signal.aborted)show('result','已停止，之前派发的操作可能已生效。请核对窗口。')
      else show(result.ok?'result':'error',result.message)
    })
    progress('正在核对窗口和本轮权限')
  }

  function receive(message:unknown){
    if(closed||!message||typeof message!=='object'||Array.isArray(message))return
    const m=message as Record<string,unknown>
    if(m.op==='wake'){
      const work=wake()
      observations.add(work)
      void work.finally(()=>observations.delete(work))
      return
    }
    if(m.op==='status'){send(last);return}
    if(m.op==='hide'){
      visible=false
      clear()
      show('hidden','')
      return
    }
    if(!lease||!scope||!visible)return
    if(m.scope!==scope){
      // The task may have finished while the user was submitting a replacement.
      if(m.op==='replace'||m.op==='run')send(last)
      return
    }
    if(changing){
      if(m.op==='stop'&&task&&m.task===task.id)stop()
      else send(last)
      return
    }
    if(!current(lease))return expired()
    if(m.op==='run'||m.op==='replace'){
      if(m.op==='run'?!!task:!task||m.task!==task.id||task.abort.signal.aborted)return
      const value=input(m.goal,m.mode)
      if(!value){
        if(task)send(last)
        else show('error','请输入一行不超过 800 字的任务，不能包含控制字符或以命令开头。')
        return
      }
      if(task)stop(value)
      else start(value)
      return
    }
    if(!task||m.task!==task.id)return
    if(m.op==='stop')stop()
    if(m.op==='answer' && question && m.question===question.id && typeof m.allow==='boolean')
      question.answer(m.allow?'allowed-once':'rejected')
  }
  return {receive,async close(){
    closed=true
    visible=false
    clear()
    await Promise.all([...observations,task?.done])
    await cleanup
    if(cleanupFailed)throw Error('lease-cleanup-failed')
  }}
}
