import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-computer-use'
import type {} from '@deepseek-ai/dsh-tools'
import type { Session } from '@deepseek-ai/dsh-session'
import type { AxElement } from './control-base.js'

const actions = new Set(['cua_driver_native__click', 'cua_driver_native__set_value'])
const tool = 'cua_driver_native__get_window_state'

export interface NextObservation {
  pid: number
  window_id: number
  snapshot_id: string
  elements: readonly AxElement[]
  tree_markdown: string
}

function record(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v)
}

function index(v: unknown): v is number {
  return typeof v === 'number' && Number.isSafeInteger(v) && v >= 0
}

export function validObservation(v: unknown): v is NextObservation {
  if (!record(v) || !index(v.pid) || !index(v.window_id) || typeof v.snapshot_id !== 'string' || !v.snapshot_id
    || typeof v.tree_markdown !== 'string' || !v.tree_markdown || !Array.isArray(v.elements)) return false
  const ids = new Set<number>()
  for (const e of v.elements) {
    if (!record(e) || !index(e.element_index) || ids.has(e.element_index) || typeof e.role !== 'string'
      || (e.parent_index !== undefined && !index(e.parent_index))
      || (e.enabled !== undefined && typeof e.enabled !== 'boolean')
      || (e.selected !== undefined && typeof e.selected !== 'boolean')
      || (e.label !== undefined && typeof e.label !== 'string')
      || (e.value !== undefined && typeof e.value !== 'string')
      || (e.actions !== undefined && !(Array.isArray(e.actions) && e.actions.every(a => typeof a === 'string')))
      || e.layer !== undefined || e.secondaryActions !== undefined) return false
    ids.add(e.element_index)
  }
  return true
}

export interface Version {
  readonly revision: number
  readonly frame: number
  readonly scope: string
  readonly snapshot: string
}

export function sameVersion(a: Version, b: Version) {
  return a.revision === b.revision && a.frame === b.frame && a.scope === b.scope
    && a.snapshot === b.snapshot
}

// Only a committed action can supply "from". Its hint expires after one observation.
export function canCarry(from: Version, next: Version) {
  return from.revision === next.revision && from.frame + 1 === next.frame
    && from.scope === next.scope && from.snapshot !== next.snapshot
}

export interface Anchor { readonly role: string; readonly label: string }

interface Binding {
  version: Version
  pid: number
  window: number
  anchors: Map<number, Anchor>
}

// Keep only unique, short semantic anchors. Never reuse a row index in the next frame.
function bind(snapshot: NextObservation, version: Version): Binding {
  const anchors = new Map<number, Anchor>()
  const seen = new Map<string, number>()
  for (const e of snapshot.elements) {
    if (!e.label?.trim() || e.label.length > 96 || /Text|Secure|Password/.test(e.role)) continue
    const key = JSON.stringify([e.role, e.label])
    const first = seen.get(key)
    if (first !== undefined) anchors.delete(first)
    else {
      seen.set(key, e.element_index)
      anchors.set(e.element_index, Object.freeze({ role: e.role, label: e.label }))
    }
  }
  return { version, pid: snapshot.pid, window: snapshot.window_id, anchors }
}

interface Pending {
  id: string
  name: string
  seq: number
  turn: number
  step: number
  observation?: NextObservation
  signal?: AbortSignal
  coverage?: string
  binding?: Binding
  anchor?: Anchor
}

export interface TaskContext {
  task: string
  scope: string
  session: Session
  version: Version
  intent?: Anchor
}

interface State {
  revision: number
  frame: number
  task: string
  current?: Binding
  pending?: Pending
  hint?: { version: Version; anchor: Anchor }
}

/** One local session. A newer native call supersedes any outstanding prediction. */
export function observeNext(ctx: Context, sessionId: string,
  accept: (snapshot: NextObservation, context: TaskContext) => void,
  reset?: (session: Session) => void) {
  const states = new WeakMap<Session, State>()
  let disposed = false
  ctx.effect(() => () => { disposed = true })
  let revision = 0
  const active = () => !disposed && ctx.get('computerUse')?.providerName === 'cua-driver-native'

  ctx.on('session/event', (session, event) => {
    if (!sessionId || session.id !== sessionId) return
    if (event.type === 'turn/end' || event.type === 'turn/start') {
      states.delete(session)
      reset?.(session)
      return
    }
    if (event.type === 'user/message' && event.data.source.kind === 'user') {
      const task = event.data.content.flatMap(b => b.type === 'text' ? [b.text] : []).join(' ')
      states.set(session, { revision: ++revision, frame: 0, task })
      reset?.(session)
      return
    }
    const state = states.get(session)
    if (event.type === 'step/end' || event.type === 'step/start') {
      if (state?.pending) {
        state.pending = undefined
        state.hint = undefined
      }
    } else if (event.type === 'tool/call' && event.data.name.startsWith('cua_driver_native__')) {
      const s: State = state ?? { revision: ++revision, frame: 0, task: '' }
      states.set(session, s)
      const { callId, turn, step, name } = event.data
      const binding = s.current
      s.current = undefined
      if (s.pending || name !== tool || !active()) s.hint = undefined
      s.pending = active() && (name === tool || actions.has(name))
        ? { id: callId, name, seq: event.seq, turn, step, binding } : undefined
    } else if (event.type === 'tool/result' && state?.pending) {
      const { message, turn, step } = event.data
      const call = state.pending
      if (call.id !== message.toolCallId) return
      state.pending = undefined
      const hint = state.hint
      state.hint = undefined
      if (!call.signal || call.signal.aborted || message.isError || !active()
        || call.turn !== turn || call.step !== step || event.sourceEventSeqs?.length !== 1
        || event.sourceEventSeqs[0] !== call.seq) return
      if (call.anchor && call.binding) {
        state.hint = { version: call.binding.version, anchor: call.anchor }
        return
      }
      const snapshot = call.observation
      if (!snapshot || !message.content.some(b => b.type === 'text' && b.text.includes(snapshot.tree_markdown))) return
      const scope = JSON.stringify([snapshot.pid, snapshot.window_id, call.coverage])
      const version = Object.freeze({ revision: state.revision, frame: ++state.frame, scope, snapshot: snapshot.snapshot_id })
      const intent = hint && canCarry(hint.version, version) ? hint.anchor : undefined
      state.current = bind(snapshot, version)
      accept(snapshot, { task: state.task, scope, session, version, intent })
    }
  })
  ctx.on('tools/result', (exec, result) => {
    if (exec.definition?.name !== exec.name || exec.host || exec.parent
      || exec.rootCallId !== exec.callId || !exec.agent || exec.signal.aborted || result.isError) return
    const call = states.get(exec.agent.session)?.pending
    if (!call || call.id !== exec.callId || call.name !== exec.name || !active() || !record(exec.arguments)) return
    const a = exec.arguments
    const target = a.target ?? a
    if (!record(target)) return
    if (call.name !== tool) {
      const b = call.binding
      if (!b || (target !== a && ['pid', 'window_id', 'element_index', 'snapshot_id', 'element_token', 'x', 'y'].some(k => k in a))
        || !index(target.element_index) || target.snapshot_id !== b.version.snapshot
        || target.pid !== b.pid || target.window_id !== b.window
        || target.element_token !== undefined || target.x !== undefined || target.y !== undefined) return
      call.anchor = b.anchors.get(target.element_index)
    } else {
      if (!record(result.value)) return
      const snapshot = result.value.structuredContent
      if (!validObservation(snapshot) || target.pid !== snapshot.pid || target.window_id !== snapshot.window_id) return
      call.observation = snapshot
      call.coverage = JSON.stringify([a.query, a.max_elements, a.max_depth])
    }
    call.signal = exec.signal
  })
  // Local consumers must check again before reusing a result computed asynchronously.
  return (session: Session, version: Version) => {
    const current = states.get(session)?.current
    return !!current && active() && session.id === sessionId && sameVersion(current.version, version)
  }
}
