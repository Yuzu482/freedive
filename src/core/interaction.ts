import type {Model} from './model.js'
import type {LoopResult} from './loop.js'
import type {ExperienceTask} from './experience.js'

/** key is a stable effect identity across observations, never a UI token.
 * Only label is sent to the models. detail must describe the actual local
 * operation, including any value to be written, for the human reviewer. */
export type Candidate=Readonly<{key:string,label:string,detail:string}>
export type Observation=Readonly<{
  scope:string
  revision:number
  context?:string
  /** A verified navigation step did not expose the requested target.
   * The host found a different path, with no new write or prior approval. */
  replanned?:boolean
  /** Optional numeric categories are local to the host. They are removed
   * before projection to a model, approval, dispatch or audit. */
  candidates:readonly (Candidate & {
    /** Local effect identity (1–256 UTF-16 units). Keep it unique within
     * the window and stable across a reflow. Change it if the target or
     * its prerequisites change. Never used to dispatch or shown to models. */
    readonly continuity?:string
    readonly category?:number
    readonly cell?:number
    /** Optional local names for matching an instruction across languages.
     * At most eight, each up to 128 UTF-16 units. Never sent to a model. */
    readonly aliases?:readonly string[]
    /** The trusted host classifies this effect as view navigation only.
     * Omit for edits, commitments and any unknown effect. */
    readonly navigation?:boolean
    /** Local, host-assigned group of interchangeable choices (1–65535).
     * Omit unless the host can verify later user selections in this group. */
    readonly feedbackGroup?:number
  })[]
  /** Up to nine explicitly requested, identifiable effects the host can
   * consider after a successful step. Omit unresolved conditions. Include
   * only public labels, with private arguments in detail as for candidates.
   * These rows cannot be selected until freshly offered as candidates. */
  successors?:readonly (Candidate & {readonly continuity:string})[]
  /** Bind the same handle and intent on every view, including completion.
   * An unclassified intervening step permanently breaks the ordered prefix. */
  experience?:Readonly<{
    task:ExperienceTask,intent:number
    /** The current instruction explicitly overrides a habit. Withhold the
     * hint for this view while still learning from verified completion. */
    suppressHint?:boolean
  }>
  invalidated?:AbortSignal
}>
export type TaskStep=Readonly<{runId:string,step:number}>
export type ViewRef=TaskStep & Readonly<{scope:string,revision:number}>
export type Operation=ViewRef & Candidate & Readonly<{id:string}>
export type Delivery<R>=Readonly<{id:string,delivered:boolean,receipt:R}>
export type Evidence=Readonly<{id:string,scope:string,revision:number,verified:boolean}>

/** A host owns the bindings and all private arguments. Keep them outside the
 * request. A new run must have its own bindings even if the goal is unchanged. */
export interface InteractionPort<R> {
  observe(step:TaskStep,goal:string,signal:AbortSignal):Promise<Observation>
  current(view:ViewRef):boolean
  revalidate(action:Operation,signal:AbortSignal):Promise<boolean>
  /** Optional, synchronous. Only consulted after a negative preflight and
   * before any release. True requests one fresh proposal, never a dispatch. */
  allowReplan?(action:Operation):boolean
  /** A queued adapter may withdraw at its last guard before touching the
   * device. Never call this after attempting I/O or for an uncertain result. */
  dispatch(action:Operation,signal:AbortSignal,withdrawBeforeSend?:()=>never):Promise<Delivery<R>>
  /** Must independently read a newer view. A delivery receipt is not evidence. */
  readback(action:Operation,receipt:R,signal:AbortSignal):Promise<Evidence>
}

export type Question=ViewRef & Readonly<{id:string,goal:string}> & (
  | Readonly<{kind:'action',label:string,detail:string}>
  | Readonly<{kind:'done',history:readonly string[]}>
)
export type Decision=Readonly<{id:string,outcome:'allowed-once'|'rejected'|'cancelled'}>
export type Status=LoopResult['reason']|'denied'|'disagreement'|'model-error'|'audit-error'|
  'invalid-view'|'failed'|'replaced'|'timeout'
export type Outcome=Readonly<{
  runId:string,status:Status,dispatched:number,receipts:number,verified:number
}>
export interface Kernel {
  readonly busy:boolean
  submit(goal:string):Promise<Outcome>
  replace(goal:string):Promise<Outcome>
  stop():Promise<void>
  close():Promise<void>
}
export type AuditEvent=TaskStep & Readonly<{
  phase:'started'|'observed'|'asked'|'allowed'|'rejected'|'cancelled'|'replanned'|'released'|
    'dispatch'|'receipt'|'verified'|'finished'
  elapsedMs:number
  id?:string
  status?:Status
  /** Terminal counters. The dispatch event is a preflight audit of intent. */
  dispatched?:number
  receipts?:number
  verified?:number
}>
export interface KernelOptions<R> {
  readonly port:InteractionPort<R>
  readonly model:Model
  /** Optional host generation pinned before the first asynchronous observe.
   * Use the same signal as the contextual memory binding, across all views. */
  readonly watchContext?:(runId:string)=>AbortSignal
  /** Optional second model. Both must agree on the same complete choice. */
  readonly planner?:Model
  /** Optional, advisory only. Plan one successor after approval and full
   * agreement. Serial waits before preflight, overlap waits after readback.
   * Both require fresh model selection, review and approval for that step. */
  readonly lookahead?:Readonly<{
    mode:'serial'|'overlap'
    model:Model
    /** From request start through fresh binding, 1–30000 ms. Defaults to
     * 5000. Expiry discards only the hint. The task deadline still applies. */
    maxAgeMs?:number
  }>
  readonly approve:(question:Question,signal:AbortSignal)=>Promise<Decision>
  /** Synchronous. Throw or return false if the local record cannot be appended. */
  readonly audit:(event:AuditEvent)=>void|boolean
  readonly limit?:number
  readonly timeoutMs?:number
}
