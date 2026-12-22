import type { Context } from '@deepseek-ai/cordis'
import { spawn } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { streamWindow, type WindowTarget, type Receiver } from './host/window-stream.js'
import type { Session } from '@deepseek-ai/dsh-session'
import { attach } from './host/bridge.js'
import { buildControlBase } from './host/control-base.js'
import { observeNext, type Version } from './host/next-observer.js'
import { filterTask, type FilterBaseline } from './host/task-filter.js'

export const name = 'freedive'
export interface Config {
  /** Opt-in local diagnostics for exactly one DSH session. */
  observeSessionId?: string
  /** Explicit, single-window opt-in. Capture starts only for an active subscriber. */
  windowStream?: WindowTarget & { fps?: number }
  shortcut?: 'Option+Space' | 'Control+Option+Space' | 'Option+Shift+Space'
}

// Local only. Omit driver identifiers, tree and value fields. Labels may still contain user data.
function project(view: ReturnType<typeof filterTask>) {
  const protectedRows = new Set(view.protectedRows)
  const relevant = new Set(view.candidates)
  const local = new Set(view.local)
  return Object.freeze({
    changes: Object.freeze([...view.changes]),
    rows: Object.freeze(view.combined.map(item => {
      const { element, kind, layer, overlayHint } = item
      return Object.freeze({
        protected: protectedRows.has(item), relevant: relevant.has(item), local: local.has(item),
        overlayHint,
        role: element.role, kind, layer, enabled: element.enabled, selected: element.selected,
        label: kind === 'content' || /Text|Secure|Password/.test(element.role) ? undefined : element.label,
      })
    })),
  })
}

declare module '@deepseek-ai/cordis' {
  interface Context {
    freediveViews: ReturnType<typeof observeTaskViews>
  }
}

export function observeTaskViews(ctx: Context, sessionId: string, config?: Config['windowStream']) {
  const target = config && Object.freeze({ ...config })
  let live: { session: Session; scope: string; stream: ReturnType<typeof streamWindow> } | undefined
  ctx.effect(() => () => { live?.stream.stop() })
  const baselines = new WeakMap<object, FilterBaseline>()
  const latest = new WeakMap<object, { version: Version; allowed: boolean; view: ReturnType<typeof project> }>()
  const current = observeNext(ctx, sessionId, (observation, { session, scope, task, version, intent }) => {
    const allowed = target?.pid === observation.pid && target.window_id === observation.window_id
    if (live && (live.session !== session || live.scope !== scope || !allowed)) live.stream.stop()
    const { ranked } = buildControlBase(observation)
    const view = filterTask({ scope, ranked, tree: observation.tree_markdown, intent }, task, baselines.get(session))
    baselines.set(session, view.baseline)
    latest.set(session, { version, allowed, view: project(view) })
    ctx.logger.info('freedive: %d indexed, %d relevant, %d local, %d protected, %d changes',
      ranked.length, view.candidates.length, view.local.length, view.protectedRows.length, view.changes.length)
  }, session => {
    if (live?.session === session) live.stream.stop()
    baselines.delete(session)
    latest.delete(session)
  })
  const read = (session: Session) => {
    const entry = latest.get(session)
    if (!entry || !current(session, entry.version)) return undefined
    return { view: entry.view, isCurrent: () => latest.get(session) === entry && current(session, entry.version) }
  }
  function subscribe(session: Session, receive: Receiver) {
    if (!target || session.id !== sessionId || !sessionId || ctx.get('computerUse')?.providerName !== 'cua-driver-native')
      throw Error('Window streaming not enabled for this session')
    if (live?.session === session) return live.stream.subscribe(receive)
    const entry = latest.get(session)
    if (live || !entry?.allowed || !current(session, entry.version)) throw Error('Current NEXT window required')
    const stream = streamWindow(target, target.fps ?? 30,
      () => session.id === sessionId && ctx.get('computerUse')?.providerName === 'cua-driver-native',
      () => latest.delete(session),
      () => { live = undefined },
      message => ctx.logger.warn(message))
    live = { session, scope: entry.version.scope, stream }
    return stream.subscribe(receive)
  }
  const stopStream = () => {
    if (live) {
      latest.delete(live.session)
      live.stream.stop()
    }
  }
  return Object.assign(read, { subscribe, stopStream })
}

export function apply(ctx: Context, config: Config = {}) {
  if (process.platform !== 'darwin') return
  const views = config.observeSessionId ? observeTaskViews(ctx, config.observeSessionId, config.windowStream) : undefined
  if (views) ctx.provide('freediveViews', views)
  const shortcut = config.shortcut ?? 'Option+Space'
  const binary = fileURLToPath(new URL('../native/.build/debug/Freedive', import.meta.url))
  ctx.effect(() => {
    const child = spawn(binary, [shortcut], {
      stdio: ['pipe', 'pipe', 'ignore'],
      env: {},
    })
    return attach(child, message => ctx.logger.warn(message), 2000, views?.stopStream)
  })
}
