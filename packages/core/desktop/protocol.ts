export type WindowInfo = Readonly<{window: string, title: string}>
export type Target = WindowInfo & Readonly<{pid: number}>
export type Authorize = (target: Target) => boolean
export type Effect =
  | Readonly<{action: 'check', label: string, checked: boolean}>
  | Readonly<{action: 'fill', label: string, value: string}>
  | Readonly<{action: 'press', label: string, expect: Readonly<{label: string, checked: boolean}>}>

export type Command = Readonly<{id: number, pid: number} & (
  | {op: 'list'}
  | {op: 'read', window: string}
  | ({op: 'write', window: string, revision: number, ref: string} & (
    | {action: 'check', checked: boolean}
    | {action: 'press'}
    | {action: 'fill', value: string}
  ))
)>
export interface DesktopTransport {
  /** Privileged, in-order channel. One owner per process instance. */
  request(command: Command, signal: AbortSignal): Promise<unknown>
  close(): void | Promise<void>
}

type Base = Readonly<{label: string, enabled: boolean}>
export type ControlInfo = Base & (
  | Readonly<{role: 'check', checked: boolean}>
  | Readonly<{role: 'button'}>
  | Readonly<{role: 'text', empty: boolean}>
)
export type Inspection = Readonly<{revision: number, panel: boolean, controls: readonly ControlInfo[]}>
export type Control = Base & {ref: string} & (
  | {role: 'check', checked: boolean}
  | {role: 'button'}
  | {role: 'text', value: string}
)
export type Snapshot = {revision: number, panel: boolean, controls: Control[]}

const errors = ['stale','permission','invalid','unavailable','ambiguous','limit','blocked','unknown',
  'busy','closed','timeout','protocol','unverified'] as const
export class DesktopError extends Error {
  readonly code: typeof errors[number]
  constructor(code: typeof errors[number]) {
    super('desktop-' + code)
    this.name = 'DesktopError'
    this.code = code
  }
}
export function requireDesktop(ok: unknown, code: DesktopError['code'] = 'protocol'): asserts ok {
  if (!ok) throw new DesktopError(code)
}
export function plain(value: unknown, max: number): value is string {
  return typeof value === 'string' && value.length <= max && !/[\ud800-\udfff]/u.test(value) &&
    !/[\x00-\x1f\x7f-\x9f\u202a-\u202e\u2066-\u2069]/u.test(value)
}
function record(row: unknown): row is Record<string, unknown> {
  return typeof row === 'object' && row !== null && !Array.isArray(row)
}
export function reply(response: unknown, command: Command) {
  requireDesktop(record(response) && response.id === command.id)
  if (response.ok === false && errors.some(code => code === response.error)) {
    throw new DesktopError(response.error as DesktopError['code'])
  }
  requireDesktop(response.ok === true && !('error' in response))
  return response
}
export function windows(rows: unknown): readonly WindowInfo[] {
  requireDesktop(Array.isArray(rows) && rows.length <= 64)
  const seen = new Set<string>()
  return Object.freeze(rows.map(row => {
    requireDesktop(record(row))
    const {window, title} = row
    requireDesktop(typeof window === 'string' && /^[1-9]\d{0,19}$/.test(window) &&
      !seen.has(window) && plain(title, 512) && title.trim())
    seen.add(window)
    return Object.freeze({window, title})
  }))
}
export function snapshot(data: Record<string, unknown>, last: number): Snapshot {
  const {revision, panel, controls} = data
  requireDesktop(typeof revision === 'number' && Number.isSafeInteger(revision) && revision > last &&
    typeof panel === 'boolean' && Array.isArray(controls) && controls.length <= 128)
  const seen = new Set<string>()
  return {revision, panel, controls: controls.map((row): Control => {
    requireDesktop(record(row))
    const {ref, role, label, enabled, checked, value} = row
    requireDesktop(typeof ref === 'string' && /^[\w-]{1,64}$/.test(ref) && !seen.has(ref) &&
      plain(label, 256) && label.trim() && typeof enabled === 'boolean')
    seen.add(ref)
    if (role === 'check' && typeof checked === 'boolean') return {ref, role, label, enabled, checked}
    if (role === 'button') return {ref, role, label, enabled}
    requireDesktop(role === 'text' && typeof value === 'string' && value.length <= 1024)
    return {ref, role, label, enabled, value}
  })}
}
export function inspectView({revision, panel, controls}: Snapshot): Inspection {
  return Object.freeze({revision, panel, controls: Object.freeze(controls.map((c): ControlInfo => {
    const {role, label, enabled} = c
    if (role === 'text') return Object.freeze({role, label, enabled, empty: c.value === ''})
    if (role === 'check') return Object.freeze({role, label, enabled, checked: c.checked})
    return Object.freeze({role, label, enabled})
  }))})
}
