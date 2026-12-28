import {serialTasks, type SerialTask} from '#desktop-serial'
import type {AuditEvent, Kernel, Outcome, Status} from '@freedive/core'
import type {DesktopDecision, DesktopHostOptions, DesktopQuestion, DesktopTaskState, OrderHint, OrderScope} from './index.js'
import {createLiveContext, type DesktopContext, type LiveContextOptions} from './live.js'
import {name} from './effects.js'
import {connection, type DesktopSession} from './session.js'
import {DesktopError, plain, requireDesktop, type Target, type WindowInfo} from './protocol.js'
import type {Verdict} from './evidence.js'

export type WorkflowStage = Readonly<{pid:number, goal:string}>
type Position = Readonly<{taskId:string, stage:number}>
export type WorkflowProgress = Position & Readonly<{
  total:number
  /** Count only stages that completed final confirmation and closed cleanly. */
  completed:number
  dispatched:number
  receipts:number
  verified:number
}>
type StageOutcome = Outcome & Readonly<{stage:number}>
export type WorkflowResult = WorkflowProgress & Readonly<{status:Status, stages:readonly StageOutcome[]}>
type StageContext = Position & Readonly<{progress:WorkflowProgress}>
export type WindowQuestion = StageContext & Readonly<{id:string,pid:number,windows:readonly WindowInfo[]}>
export type WindowDecision = Readonly<{id:string, window?:string}>
export type WorkflowQuestion = StageContext & DesktopQuestion
export type WorkflowAudit = Position & (AuditEvent & Readonly<{verdict?:Verdict,order?:'suggested'|'correction'}> | Readonly<{
  phase:'window-asked'|'window-allowed'|'window-rejected'|'window-ended'
  id:string
  status?:Status
}>)
export type DesktopWorkflowOptions = Pick<DesktopHostOptions,
  'approvalLanguage'|'model'|'planner'|'lookahead'|'onIssue'|'onClarification'|'onEffect'|'timeoutMs'> & Readonly<{
  /** The trusted caller obtains permission to list this PID before opening.
   * Return a newly opened session on every visit, including a return trip. */
  open:(pid:number,signal:AbortSignal)=>Promise<DesktopSession|undefined>
  selectWindow:(question:WindowQuestion,signal:AbortSignal)=>Promise<WindowDecision>
  approve:(question:WorkflowQuestion,signal:AbortSignal)=>Promise<DesktopDecision>
  /** Resolve after each new grant. No automatic PID- or title-based sharing. */
  experienceFor?:(target:Target)=>OrderScope|undefined
  onOrderHint?:(hint:OrderHint & Position)=>void
  audit:(event:WorkflowAudit)=>void|boolean
  /** Optional additional policy. A revoked grant can never become live again. */
  authorize?:(target:Target)=>boolean
  /** A trusted focus/identity source can synchronously revoke this visit only. */
  watchWindow?:(target:Target,invalidate:()=>void)=>()=>void
  live?:Omit<LiveContextOptions,'onContext'> & Readonly<{onContext?:(view:DesktopContext & Position)=>void}>
  onProgress?:(progress:WorkflowProgress)=>void
  onTaskState?:(state:DesktopTaskState & Position)=>void
}>
export interface DesktopWorkflow {
  readonly busy:boolean
  submit(stages:readonly WorkflowStage[]):Promise<WorkflowResult>
  replace(stages:readonly WorkflowStage[]):Promise<WorkflowResult>
  /** Revoke an unexpected window transition. Never auto-follow focus. */
  invalidate():Promise<void>
  stop():Promise<void>
  close():Promise<void>
}

type Run = SerialTask & {id:string,stale?:boolean}

// Snapshot all inputs synchronously, before a caller can mutate a later stage.
// The serial writer accepts strings. Never put this private payload in audit.
function capture(stages:readonly WorkflowStage[]) {
  requireDesktop(Array.isArray(stages) && stages.length>0 && stages.length<=16,'invalid')
  return JSON.stringify(Array.from(stages,stage=>{
    requireDesktop(stage && Object.keys(stage).every(k=>k==='pid' || k==='goal'),'invalid')
    const {pid,goal}=stage
    requireDesktop(Number.isSafeInteger(pid) && pid>0 && pid<=2147483647 &&
      plain(goal,800) && goal.trim() && !/[\p{C}\p{Zl}\p{Zp}]/u.test(goal),'invalid')
    return {pid,goal}
  }))
}

// Consent dialogs can ignore cancellation. Never let an unanswered question
// keep a replacement waiting or a late answer start an inspection.
async function interruptible<T>(signal:AbortSignal,ask:()=>Promise<T>,late?:(value:T)=>void) {
  signal.throwIfAborted()
  let cancel!:()=>void
  const aborted=new Promise<never>((_,reject)=>{cancel=()=>reject(signal.reason)})
  signal.addEventListener('abort',cancel,{once:true})
  const answer=Promise.resolve().then(()=>{signal.throwIfAborted();return ask()})
  try { return await Promise.race([aborted,answer]) }
  catch (error) {
    if (late) void answer.then(late).catch(()=>{})
    throw error
  } finally { signal.removeEventListener('abort',cancel) }
}

const used=new WeakSet<DesktopSession>()

function discard(session:DesktopSession|undefined) {
  if (session && !used.has(session) && connection(session).fresh)
    void session.close().catch(()=>{})
}

function display<T>(callback:((value:T)=>void)|undefined,value:T) {
  try { void Promise.resolve(callback?.(value)).catch(()=>{}) } catch { /* Local display only. */ }
}

export function workflow(options:DesktopWorkflowOptions,createHost:(options:DesktopHostOptions)=>Kernel):DesktopWorkflow {
  const {open,selectWindow,approve,audit,authorize,watchWindow,live={},onProgress,onTaskState,experienceFor,onOrderHint,
    approvalLanguage,model,planner,lookahead,onEffect,onIssue,onClarification,timeoutMs=120000}=options
  requireDesktop([open,selectWindow,approve,audit].every(f=>typeof f==='function') &&
    [authorize,watchWindow,onProgress,onTaskState,experienceFor,onOrderHint,model,planner,onEffect,onIssue,onClarification]
      .every(f=>f===undefined || typeof f==='function') &&
    Number.isSafeInteger(timeoutMs) && timeoutMs>=1 && timeoutMs<=1800000,'invalid')
  requireDesktop(live && typeof live==='object' && !Array.isArray(live),'invalid')
  const {onContext,...config}=live
  requireDesktop(onContext===undefined || typeof onContext==='function','invalid')
  createLiveContext(config) // Validate before opening the first catalog.
  let fault:'audit-error'|'unverified'|'failed'|undefined
  const queue=serialTasks<Run,WorkflowResult>({
    timeout:timeoutMs,errors:{closed:'closed-workflow',busy:'busy-workflow'},
    faulted:()=>!!fault,validate(){},create:()=>({id:crypto.randomUUID(),abort:new AbortController()}),
    execute:async (run,privatePlan)=>execute(run,JSON.parse(privatePlan)),
  })

  function record(event:WorkflowAudit) {
    if (fault==='audit-error') throw Error('audit-unavailable')
    try {
      const saved=audit(Object.freeze(event))
      if (saved===undefined || saved===true) return
      void Promise.resolve(saved).catch(()=>{})
    } catch { /* No continuation after an unconfirmed durable record. */ }
    fault='audit-error'
    throw Error('audit-unavailable')
  }

  async function execute(run:Run,plan:WorkflowStage[]):Promise<WorkflowResult> {
    const taskId=run.id,total=plan.length
    const stages:StageOutcome[]=[]
    let stage=0,completed=0,dispatched=0,receipts=0,verified=0
    const progress=():WorkflowProgress=>Object.freeze({taskId,stage,total,completed,dispatched,receipts,verified})
    const result=(status:Status):WorkflowResult=>Object.freeze({...progress(),status,stages:Object.freeze(stages)})
    const interrupted=():Status|undefined=>run.stale ? 'stale' : run.reason==='stopped' ? 'cancelled' : run.reason
    if (fault || interrupted()) return result(fault ?? interrupted()!)
    for (const {pid,goal} of plan) {
      stage++
      const position={taskId,stage}
      const prior=progress()
      const id=crypto.randomUUID()
      const lease=new AbortController()
      const signal=AbortSignal.any([lease.signal,run.abort.signal])
      let session:DesktopSession|undefined,host:Kernel|undefined,unwatch:(()=>void)|undefined
      let asked=false,answered=false
      let status:Status='failed'
      const current=()=>queue.current(run) && !signal.aborted
      const retire=()=>{
        if (!current()) return
        run.stale=true
        run.abort.abort()
      }
      const check=()=>{if (!current()) throw new DesktopError('stale')}
      try {
        check()
        display(onProgress,prior)
        check()
        const opened=await interruptible(signal,()=>open(pid,signal),discard)
        if (!opened) { status='denied'; throw new DesktopError('blocked') }
        const link=connection(opened)
        // Never close a borrowed busy session, even on an invalid open().
        requireDesktop(!used.has(opened) && !link.occupied,'stale')
        if (!link.fresh && !link.revoked.signal.aborted) throw new DesktopError('stale')
        used.add(opened)
        session=opened
        check()
        requireDesktop(link.fresh && session.pid===pid && !session.failure,'stale')
        const {windows}=session
        record({...position,phase:'window-asked',id})
        asked=true
        check()
        const answer=await interruptible(signal,()=>selectWindow(Object.freeze({...position,id,pid,windows,progress:prior}),signal))
        check()
        const entry=answer?.id===id && windows.find(w=>w.window===answer.window)
        if (!entry || windows.filter(w=>name(w.title)===name(entry.title)).length!==1) {
          status=answer?.id!==id || answer?.window!==undefined ? 'stale' : 'denied'
        } else {
          const target=Object.freeze({...entry,pid})
          const authorized=(t:Target)=>{
            if (!current() || t.pid!==pid || t.window!==entry.window || t.title!==entry.title) return false
            try { if (!authorize || authorize(target)===true) return current() } catch { /* fail closed */ }
            retire()
            return false
          }
          if (watchWindow) {
            unwatch=watchWindow(target,retire)
            requireDesktop(typeof unwatch==='function','invalid')
          }
          requireDesktop(authorized(target),'stale')
          record({...position,phase:'window-allowed',id})
          answered=true
          check()
          const experience=experienceFor?.(target)
          check()
          host=createHost({
            session,window:entry.window,invalidated:signal,authorize:authorized,
            experience,onOrderHint:hint=>{if (current()) display(onOrderHint,Object.freeze({...hint,...position}))},
            approvalLanguage,model,planner,lookahead,onEffect,onIssue,onClarification,timeoutMs,
            live:{...config,onContext:view=>{if (current()) display(onContext,Object.freeze({...view,...position}))}},
            onTaskState:state=>{if (current()) display(onTaskState,Object.freeze({...state,...position}))},
            approve:(q,until)=>{
              check()
              return approve(Object.freeze({...q,...position,progress:progress()}),until)
            },
            audit(event) {
              record({...event,...position})
              // A dispatch event is intent, not evidence of a physical write.
              if (event.phase==='receipt') { receipts++; dispatched++ }
              if (event.phase==='verified') { verified++; if (current()) display(onProgress,progress()) }
            },
          })
          const outcome=await host.submit(goal)
          stages.push(Object.freeze({...outcome,stage}))
          dispatched=prior.dispatched+outcome.dispatched
          receipts=prior.receipts+outcome.receipts
          verified=prior.verified+outcome.verified
          status=outcome.status
          if (status==='audit-error') fault='audit-error'
          if (link.uncertain || outcome.dispatched!==outcome.verified || outcome.receipts!==outcome.verified) {
            fault??='unverified'
            if (status==='done') status='unverified'
          }
        }
      } catch (error) {
        if (status!=='denied') status=error instanceof DesktopError && error.code==='stale' ? 'stale' : 'failed'
      } finally {
        // Retire synchronously before any disposal, including when selectors
        // throw or a stop races the final confirmation. Never transfer a pipe.
        lease.abort()
        try { unwatch?.() } catch { fault??='failed' }
        try { await host?.close() } catch { fault??='failed' }
        try { await session?.close() } catch { fault??='failed' }
        if (asked && fault!=='audit-error') {
          try {
            if (!answered) record({...position,phase:'window-rejected',id})
            record({...position,phase:'window-ended',id,status:interrupted() ?? fault ?? status})
          } catch { status='audit-error' }
        }
      }
      if (fault==='audit-error') return result('audit-error')
      if (interrupted()) return result(interrupted()!)
      if (fault || status!=='done') return result(fault ?? status)
      completed++
      display(onProgress,progress())
      if (interrupted()) return result(interrupted()!)
    }
    return result('done')
  }

  return Object.freeze({
    get busy(){return queue.busy},
    submit:(stages:readonly WorkflowStage[])=>queue.submit(capture(stages)),
    replace:(stages:readonly WorkflowStage[])=>queue.replace(capture(stages)),
    invalidate() {
      const run=queue.active
      if (run && !run.reason) run.stale=true
      return queue.stop()
    },
    stop:queue.stop,close:queue.close,
  })
}
