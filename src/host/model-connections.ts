import { isMainThread } from 'node:worker_threads'
import { proxyRouteFor } from '@deepseek-ai/dsh-http-proxy'
import type { Dispatcher } from 'undici'

const api = new URL('https://api.deepseek.com')
const idleMs = 20_000

// Routing is process-wide. A trusted launcher must own the direct dispatcher,
// explicitly grant one lease, and run only this desktop in its headless process.
export function dedicatedDirect() {
  return isMainThread && !process.versions.electron && process.argv[2] === 'headless'
    && process.env.FREEDIVE_DEDICATED_HOST === '1'
    && !Object.keys(process.env).some(k => /^(?:https?|all)_proxy$/i.test(k) && process.env[k])
    && !process.env.NODE_USE_ENV_PROXY
    && ![...process.execArgv, process.env.NODE_OPTIONS ?? ''].some(v => v.includes('--use-env-proxy'))
    && !proxyRouteFor(api).proxied
}

function modelRequest({ origin, method, path }: Dispatcher.DispatchOptions) {
  return (origin === api.origin || (origin instanceof URL && origin.href === api.href))
    && ((method === 'GET' && path === '/models') ||
        (method === 'POST' && path === '/anthropic/v1/messages'))
}

type Lease = { close(): Promise<void> }
let prepared: (() => Lease | undefined) | undefined
let active = false
export function modelConnectionsActive(){return active}

/** Only pass a newly created, uncustomized direct Agent owned by this launcher.
 *  In particular, never adopt an arbitrary existing dispatcher in a shared host. */
export async function prepareDedicatedHost(direct: Dispatcher): Promise<boolean> {
  if (!dedicatedDirect()) return false
  const { Agent, getGlobalDispatcher, setGlobalDispatcher } = await import('undici')
  const owns = () => dedicatedDirect() && getGlobalDispatcher() === direct
    && direct instanceof Agent && Object.getPrototypeOf(direct) === Agent.prototype && !direct.closed && !direct.destroyed
  if (prepared || active || !owns()) return false
  prepared = () => {
    if (!owns()) return
    // Preserve Undici's concurrency, TLS and server timeout handling. No
    // keep-warm requests and no retry of a model turn or a desktop action.
    const pool = new Agent({ keepAliveTimeout: idleMs, keepAliveMaxTimeout: idleMs })
    let closing: Promise<void> | undefined
    const route: Dispatcher = direct.compose(next => (options, handler) =>
      !closing && modelRequest(options) && dedicatedDirect() && getGlobalDispatcher() === route
        ? pool.dispatch(options, handler)
        : next(options, handler))
    setGlobalDispatcher(route)
    active = true
    return {
      close() {
        if (!closing) {
          if (getGlobalDispatcher() === route) setGlobalDispatcher(direct)
          closing = pool.close().finally(() => { active = false })
        }
        return closing
      },
    }
  }
  return true
}

/** Consumed once at plugin mount. Session unbinds must not evict warm sockets. */
export function takeModelConnections(): Lease | undefined {
  const mount = prepared
  prepared = undefined
  return mount?.()
}
