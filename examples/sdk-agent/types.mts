// Compile this consumer with strict NodeNext resolution and no host types.
import {
  createKernel, type AuditEvent, type Decision, type InteractionPort,
  type Model, type Outcome, type Question,
} from '@freedive/core'
import {createModel, type ModelOptions} from '@freedive/core/models'
import {createCanvasKernel, type CanvasKernelOptions, type CanvasPress, type CanvasReceipt,
  createExternalCanvasKernel, type ExternalCanvasOptions,
  createVisualKernel, type VisualKernelOptions, type MenuTarget, createVisualFallback, type VisualFallbackOptions, type VisualFrame, createDesktopHost, createDesktopKernel, createRouteMemory, createEffectLearning, openDesktop,
  createDesktopWorkflow, type DesktopWorkflowOptions, type WorkflowResult, type WorkflowStage,
  createDesktopExperience, type DesktopExperience, type DesktopDecision, type OrderHint,
  type OrderScope, type Target, type WorkflowQuestion,
  type DecayOptions, type DesktopHostOptions, type DesktopOptions,
  type Clarification, type DesktopTaskState, type TaskProgress,
  type Effect, type OpenDesktopOptions} from '@freedive/core/desktop'

export function optionalOrder(options: DesktopWorkflowOptions,
  identify: (authorized: Target)=>string|undefined,
  rejectOrder: (question: WorkflowQuestion)=>boolean) {
  const memory:DesktopExperience=createDesktopExperience({halfLifeMs:60_000,adaptive:false})
  const workflow=createDesktopWorkflow({...options,
    experienceFor(target):OrderScope|undefined {
      const application=identify(target)
      return application ? {memory,application} : undefined
    },
    onOrderHint(hint) {
      const position:readonly [string,number,OrderHint]=[hint.taskId,hint.stage,hint]
      void position
      // @ts-expect-error A suggested position cannot be written back.
      hint.index=0
      // @ts-expect-error A hint carries no device identity.
      void hint.ref
    },
    async approve(q,signal):Promise<DesktopDecision> {
      if (q.kind==='action' && q.orderHint && rejectOrder(q))
        return {id:q.id,outcome:'rejected',correction:'order'}
      return options.approve(q,signal)
    },
  })
  // @ts-expect-error An application scope cannot be inferred from a numeric PID.
  const wrong:OrderScope={application:42,memory}
  void wrong
  // @ts-expect-error Correcting a suggestion cannot authorize its execution.
  const contradictory:DesktopDecision={id:'q',outcome:'allowed-once',correction:'order'}
  void contradictory
  return {workflow,forget:(application:string)=>memory.clear(application),forgetAll:()=>memory.clear()}
}

export async function visit(options: DesktopWorkflowOptions, steps: readonly WorkflowStage[]) {
  const workflow = createDesktopWorkflow({...options,
    live:{intervalMs:150,onContext(context) {
      const visible:readonly [string,number,number]=[context.taskId,context.stage,context.revision]
      void visible
      // @ts-expect-error Display snapshots cannot be reused for a write.
      void context.controls[0].ref
      // @ts-expect-error Ordinary text contents stay within the current connection.
      void context.controls[0].value
    }},
    async selectWindow(question,signal) {
      // @ts-expect-error A progress snapshot cannot be promoted by an observer.
      question.progress.completed++
      return options.selectWindow(question,signal)
    },
  })
  try {
    const result:WorkflowResult = await workflow.submit(steps)
    return result.stages.map(s=>[s.stage,s.verified])
  } finally { await workflow.close() }
}

export function interactive(options: DesktopHostOptions) {
  const preview: DesktopHostOptions['lookahead'] = options.model &&
    {mode:'overlap',model:options.model,maxAgeMs:5000}
  // @ts-expect-error Planning has no access to an approval callback.
  void preview?.approve
  const decay:DecayOptions = {adaptive:true,halfLifeMs:30*60_000}
  const routeMemory = createRouteMemory(decay)
  const learning = createEffectLearning(decay)
  const interval:number = learning.halfLifeMs({action:'check',label:'Grid',checked:true})
  void interval
  // @ts-expect-error Auto-tuning is an explicit boolean setting.
  const invalid:DecayOptions = {adaptive:'true'}
  void invalid
  routeMemory.clear()
  // @ts-expect-error No public insertion of caller-provided routes.
  void routeMemory.remember
  const host = createDesktopHost({...options,routeMemory,learning,learnPrerequisites:true,lookahead:preview,
    onTaskState(state:DesktopTaskState) {
      const step:TaskProgress=state.goals[0]
      // @ts-expect-error A progress item is not an action reference.
      void step.ref
      // @ts-expect-error No text payload in a progress event.
      void step.value
      // @ts-expect-error The snapshot belongs to a single observation.
      step.state='verified'
    },
    onClarification(hint:Clarification) {
      // @ts-expect-error A choice always needs a fresh instruction.
      void hint.approve
    },
    onPrerequisite(hint) {
      const info:readonly [string,number,number]=[hint.detail,hint.support,hint.confidence]
      void info
      // @ts-expect-error A suggestion cannot be dispatched.
      void hint.ref
      // @ts-expect-error Never include the local draft.
      void hint.value
      // @ts-expect-error The host's freshness guard stays private.
      void hint.current
    },
  })
  // @ts-expect-error This entry accepts a goal, not a caller-supplied action list.
  createDesktopHost({...options, actions: []})
  return host
}

export async function desktop(config: OpenDesktopOptions, host: Omit<DesktopOptions, 'session'>, goal: string) {
  const session = await openDesktop(config)
  try {
    const inspection = await session.inspect(host.window, host.authorize)
    for (const control of inspection.controls) {
      // @ts-expect-error The read-only view never contains native write references.
      void control.ref
    }
    const kernel = createDesktopKernel({...host, session})
    try { return await kernel.submit(goal) }
    finally { await kernel.close() }
  } finally { await session.close() }
}
const menu:MenuTarget = {scope:'window',path:['View','Guides','Grid']}
export const p3:readonly Effect[] = [
  {action:'press',menu,label:'Grid',expect:{label:'Grid active',checked:true}},
  {action:'fill',mode:'insert',label:'Filter',value:'abc',result:{role:'list',label:'Projects',test:'filter',value:'abc'}},
]
// @ts-expect-error An insertion needs independent evidence.
const uncheckedInsert:Effect = {action:'fill',mode:'insert',label:'Filter',value:'abc'}
export function visual(options:VisualKernelOptions) { return createVisualKernel(options) }

export const p2: readonly Effect[] = [
  {action:'select',kind:'radio',label:'Red'},
  {action:'select',kind:'tab',label:'Details'},
  {action:'select',kind:'popup',label:'Size',value:'150'},
  {action:'press',label:'Inspector',result:{role:'text',label:'Sidebar',test:'appears',value:''}},
]
// @ts-expect-error An option needs an explicit value.
const missingChoice:Effect = {action:'select',kind:'popup',label:'Size'}
// @ts-expect-error A tab has no local option argument.
const wrongTab:Effect = {action:'select',kind:'tab',label:'Details',value:'150'}
export async function locate(options:VisualFallbackOptions, frame:VisualFrame) {
  const observer=createVisualFallback(options)
  try {
    const hint=await observer.observe(frame)
    // @ts-expect-error Pixel bounds are never a native action reference.
    void hint?.ref
    return hint?.box
  } finally { observer.close() }
}

// @ts-expect-error A button needs a separately observable postcondition.
const bareClick: Effect = {action: 'press', label: 'Apply'}
const a = {label:'Grid',checked:true}, b = {label:'Rulers',checked:true}
export const layout: Effect = {action:'press',label:'Layout',requirePress:true,expectAll:[a,b]}
// @ts-expect-error Multiple results must be an explicit conjunction of two or three conditions.
const shortList: Effect = {action:'press',label:'Layout',expectAll:[a]}
// @ts-expect-error A single outcome and a group cannot compete.
const mixed: Effect = {action:'press',label:'Layout',expect:a,expectAll:[a,b]}
// @ts-expect-error A checkbox has no mandatory press policy.
const forceBox: Effect = {action:'check',label:'Grid',checked:true,requirePress:true}
// @ts-expect-error No implicit permission to discover all processes.
const implicitProcess: OpenDesktopOptions = {executable: 'driver'}

// Constructing a provider starts no request. Either slot accepts a standard Model.
export const providers = (options: ModelOptions): {model: Model, planner: Model} => ({
  model: createModel(options),
  planner: createModel({provider: 'ollama', model: 'reviewer'}),
})
// @ts-expect-error The official provider requires an explicit API key.
const missingKey: ModelOptions = {provider: 'openai', model: 'example'}
// @ts-expect-error Compatible servers have no implicit remote destination.
const missingBase: ModelOptions = {provider: 'compatible', model: 'example'}

type Receipt = Readonly<{accepted: boolean}>

export async function run(
  goal: string,
  port: InteractionPort<Receipt>,
  model: Model,
  approve: (question: Question, signal: AbortSignal) => Promise<Decision>,
  audit: (event: AuditEvent) => void,
): Promise<Outcome> {
  const kernel = createKernel({port, model, approve, audit})
  try {
    return await kernel.submit(goal)
  } finally {
    await kernel.close()
  }
}

// Verify that the receipt type survives across the package boundary.
export async function delivered(port: InteractionPort<Receipt>,
  ...args: Parameters<InteractionPort<Receipt>['dispatch']>): Promise<boolean> {
  const {receipt} = await port.dispatch(...args)
  // @ts-expect-error Acknowledgement and independent verification are separate.
  void receipt.verified
  return receipt.accepted
}

// The window owner supplies the only receiver. A receipt cannot attest success.
export async function canvas(options: CanvasKernelOptions, command: CanvasPress, receipt: CanvasReceipt) {
  // @ts-expect-error Local frame coordinates can only originate in the SDK.
  command.x = 0
  // @ts-expect-error Only independent observations establish an effect.
  void receipt.verified
  // @ts-expect-error This path has no arbitrary point argument.
  createCanvasKernel({...options, x: 52})
  // @ts-expect-error This entry point has no provider slot.
  createCanvasKernel({...options, model: async () => '1:1'})
  // @ts-expect-error Motion review is specific to the external window adapter.
  createCanvasKernel({...options, motion:true})
  // @ts-expect-error Adaptive reference matching is not a host receiver option.
  createCanvasKernel({...options, adaptive:true})
  // @ts-expect-error The host receiver cannot request the window helper's staged protocol.
  createCanvasKernel({...options, staged:true})
  const kernel = createCanvasKernel(options)
  try { return await kernel.submit(options.goal) }
  finally { await kernel.close() }
}

export async function externalCanvas(options:ExternalCanvasOptions) {
  // @ts-expect-error No app receiver or injected screen provider on this path.
  createExternalCanvasKernel({...options, capture: async () => ({})})
  // @ts-expect-error No arbitrary point can be submitted.
  createExternalCanvasKernel({...options, point:[15,25]})
  // @ts-expect-error Foreground use requires a dedicated desktop.
  createExternalCanvasKernel({...options, scope:'isolated-front', dedicatedDesktop:false})
  // @ts-expect-error Opting in cannot change the protection radius.
  createExternalCanvasKernel({...options, motion:{margin:0}})
  // @ts-expect-error A calibration requires both complete reference images.
  createExternalCanvasKernel({...options,motion:true,referenceFrames:{before:options.button.template}})
  const kernel=createExternalCanvasKernel({...options, motion:true})
  try { return await kernel.submit(options.goal) }
  finally { await kernel.close() }
}

export async function adaptiveCanvas(options:ExternalCanvasOptions,
    referenceFrames:NonNullable<ExternalCanvasOptions['referenceFrames']>,
    buttonAfter:NonNullable<ExternalCanvasOptions['buttonAfter']>, schedule:'paced'|'balanced'|'paired'|'overlap'='paced') {
  const calibration={...options, referenceFrames, buttonAfter, motion:true, scales:[1]} as const
  // @ts-expect-error The host may opt in but cannot set a weaker threshold.
  createExternalCanvasKernel({...calibration, adaptive:{maxPixels:100000}})
  // @ts-expect-error The host may select a schedule but cannot set deadlines.
  createExternalCanvasKernel({...calibration, adaptive:true, staged:{timeoutMs:600}})
  // @ts-expect-error The wire protocol has no unguarded scheduling mode.
  createExternalCanvasKernel({...calibration, adaptive:true, staged:'unchecked'})
  const kernel=createExternalCanvasKernel({...calibration, adaptive:true, staged:schedule})
  try { return await kernel.submit(options.goal) }
  finally { await kernel.close() }
}
