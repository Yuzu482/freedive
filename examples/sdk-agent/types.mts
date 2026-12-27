// Compile this consumer with strict NodeNext resolution and no host types.
import {
  createKernel, type AuditEvent, type Decision, type InteractionPort,
  type Model, type Outcome, type Question,
} from '@freedive/core'
import {createModel, type ModelOptions} from '@freedive/core/models'
import {createDesktopHost, createDesktopKernel, openDesktop, type DesktopHostOptions, type DesktopOptions,
  type Effect, type OpenDesktopOptions} from '@freedive/core/desktop'

export function interactive(options: DesktopHostOptions) {
  const host = createDesktopHost(options)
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
// @ts-expect-error A button needs a separately observable postcondition.
const bareClick: Effect = {action: 'press', label: 'Apply'}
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
