import {nativeTransport} from '#desktop-native'
import {DesktopError, inspectView, reply, requireDesktop, snapshot, windows,
  type Authorize, type Command, type DesktopTransport, type Inspection, type Target, type WindowInfo} from './protocol.js'

export type OpenDesktopOptions = Readonly<{pid: number, requestTimeoutMs?: number, signal?: AbortSignal} & (
  | {executable: string, transport?: never}
  | {transport: DesktopTransport, executable?: never}
)>
export interface DesktopSession {
  readonly pid: number
  readonly windows: readonly WindowInfo[]
  /** Permanently binds this session to the selected window. Returns no values or action refs. */
  inspect(window: string, authorize: Authorize, signal?: AbortSignal): Promise<Inspection>
  close(): Promise<void>
}

type Fields<T> = T extends unknown ? Omit<T, 'id' | 'pid'> : never
type Message = Fields<Command>
const sessions = new WeakMap<DesktopSession, Connection>()
const claimed = new WeakSet<DesktopTransport>()
// Native window tokens are local to a helper. Two helpers cannot compare
// them, so reserve the process until the first helper has fully shut down.
const nativePids = new Set<number>()

// Serialize reads as well as writes. A replacement may start while the previous
// read is still unwinding. Never let that answer become the new run's snapshot.
class Connection {
  readonly transport: DesktopTransport
  readonly pid: number
  readonly timeout: number
  readonly revoked = new AbortController()
  private serial = Promise.resolve()
  private next = 0
  private revision = 0
  private bound?: string
  private stopped?: Promise<void>
  occupied = false
  uncertain = false

  constructor(pid: number, transport: DesktopTransport, timeout: number, private readonly native: boolean) {
    this.pid = pid
    this.transport = transport
    this.timeout = timeout
  }

  bind(session: DesktopSession, window: string): Target {
    requireDesktop(!this.revoked.signal.aborted, 'closed')
    requireDesktop(!this.occupied, 'busy')
    const entry = session.windows.find(item => item.window === window)
    requireDesktop(entry && (!this.bound || this.bound === window), 'stale')
    this.bound = window
    return Object.freeze({...entry, pid:this.pid})
  }

  send(message: Message, live: () => boolean) {
    const task = this.serial.then(async () => {
      requireDesktop(!this.revoked.signal.aborted && live() && !this.revoked.signal.aborted, 'stale')
      const command = Object.freeze({...message, id:++this.next, pid:this.pid}) as Command
      const deadline = new AbortController()
      let timer: ReturnType<typeof setTimeout> | undefined
      // Closing a whole session can tear down a pending read, including list.
      // A task replacement only discards its answer. It must leave the pipe
      // intact for the next task and cannot interrupt an in-flight mutation.
      let cancelRead: (() => void) | undefined
      const timeout = new Promise<never>((_, reject) => {
        if (command.op !== 'write') {
          cancelRead = () => {
            reject(new DesktopError('closed'))
            deadline.abort()
          }
          this.revoked.signal.addEventListener('abort', cancelRead, {once:true})
        }
        timer = setTimeout(() => {
          reject(new DesktopError('timeout'))
          deadline.abort()
        }, this.timeout)
      })
      try {
        const response = await Promise.race([this.transport.request(command, deadline.signal), timeout])
        return reply(response, command)
      } catch (error) {
        // A lost or uncorrelated response must never be retried on this pipe.
        void this.close().catch(() => {})
        throw error instanceof DesktopError ? error : new DesktopError('unavailable')
      } finally {
        clearTimeout(timer)
        if (cancelRead) this.revoked.signal.removeEventListener('abort', cancelRead)
      }
    })
    this.serial = task.then(() => {}, () => {})
    return task
  }

  async read(target: Target, live: () => boolean) {
    const result = await this.send({op:'read', window:target.window}, live)
    let view
    try { view = snapshot(result, this.revision) }
    catch (error) {
      void this.close().catch(() => {})
      throw error
    }
    this.revision = view.revision
    requireDesktop(live() && !this.revoked.signal.aborted, 'stale')
    return view
  }

  close() {
    // Invalidate permissions synchronously but let an already sent write drain.
    this.stopped ??= this.serial.then(async () => {
      await this.transport.close()
      if (this.native) nativePids.delete(this.pid)
    })
    this.revoked.abort()
    return this.stopped
  }
}

export function connection(session: DesktopSession) {
  const link = sessions.get(session)
  requireDesktop(link, 'closed')
  return link
}

/** The caller grants enumeration of this PID alone. No automatic discovery,
 * focus changes, permission prompts or cross-window fallback. */
export async function openDesktop(options: OpenDesktopOptions): Promise<DesktopSession> {
  const {pid, signal, requestTimeoutMs:timeout = 5000} = options
  requireDesktop(Number.isSafeInteger(pid) && pid > 0 && pid <= 2147483647 &&
    Number.isSafeInteger(timeout) && timeout >= 1 && timeout <= 60000 &&
    (signal === undefined || signal instanceof AbortSignal) &&
    (options.executable === undefined) !== (options.transport === undefined), 'invalid')
  requireDesktop(!signal?.aborted, 'closed')
  const native = options.transport === undefined
  requireDesktop(!native || !nativePids.has(pid), 'busy')
  const transport = options.transport !== undefined ? options.transport : nativeTransport(options.executable!)
  requireDesktop(transport && typeof transport.request === 'function' && typeof transport.close === 'function', 'invalid')
  requireDesktop(!claimed.has(transport), 'busy')
  claimed.add(transport)
  if (native) nativePids.add(pid)
  const link = new Connection(pid, transport, timeout, native)
  const cancel = () => { void link.close().catch(() => {}) }
  signal?.addEventListener('abort', cancel, {once:true})
  link.revoked.signal.addEventListener('abort', () => signal?.removeEventListener('abort', cancel), {once:true})
  try {
    const response = await link.send({op:'list'}, () => !signal?.aborted)
    requireDesktop(!link.revoked.signal.aborted, 'closed')
    const session: DesktopSession = {
      pid, windows:windows(response.windows),
      async inspect(window, authorize, until) {
        const target = link.bind(session, window)
        link.occupied = true
        try {
          const ready = () => !until?.aborted && authorize(target) === true && !until?.aborted
          return inspectView(await link.read(target, ready))
        } finally { link.occupied = false }
      },
      close:() => link.close(),
    }
    sessions.set(session, link)
    return Object.freeze(session)
  } catch (error) {
    void link.close().catch(() => {})
    throw error
  }
}
