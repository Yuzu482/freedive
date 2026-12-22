import { spawn } from 'node:child_process'
import { fileURLToPath } from 'node:url'

export interface WindowTarget { pid: number; window_id: number }
interface Tile { x: number; y: number; w: number; h: number; data: string }
export interface VisualFrame {
  readonly seq: number
  readonly width: number
  readonly height: number
  readonly full: boolean
  readonly tiles: readonly Readonly<Tile>[]
}
export type Receiver = (frame: VisualFrame) => void | Promise<void>

// A late reader needs a complete frame, not just the latest changed tiles.
export class TileCache {
  private seq = 0
  private width = 0
  private height = 0
  private tiles = new Map<number, Tile>()

  accept(packet: Omit<VisualFrame, 'full'>): VisualFrame {
    const { width, height, seq, tiles } = packet
    if (seq !== this.seq + 1 || !Number.isInteger(width) || !Number.isInteger(height)
      || width < 1 || height < 1 || width > 1280 || height > 960
      || (this.seq && (width !== this.width || height !== this.height))
      || !Array.isArray(tiles) || !tiles.length) throw Error('Invalid stream header')
    const seen = new Set<number>()
    for (const tile of tiles) {
      const { x, y, w, h, data } = tile
      const key = y * width + x
      if (!Number.isInteger(x) || !Number.isInteger(y) || x < 0 || y < 0 || x >= width || y >= height
        || x % 64 || y % 64 || w !== Math.min(64, width - x) || h !== Math.min(64, height - y)
        || seen.has(key) || typeof data !== 'string' || data.length !== 4 * Math.ceil(w * h * 4 / 3)
        || !/^[A-Za-z0-9+/]+={0,2}$/.test(data) || Buffer.byteLength(data, 'base64') !== w * h * 4)
        throw Error('Invalid stream tile')
      seen.add(key)
    }
    if (!this.seq && seen.size !== Math.ceil(width / 64) * Math.ceil(height / 64)) throw Error('Missing keyframe')
    this.width = width
    this.height = height
    this.seq = seq
    for (const tile of tiles) this.tiles.set(tile.y * width + tile.x, Object.freeze(tile))
    return Object.freeze({ width, height, seq, full: seq === 1, tiles: Object.freeze(tiles) })
  }

  snapshot(): VisualFrame | undefined {
    if (!this.seq) return
    return Object.freeze({ seq: this.seq, width: this.width, height: this.height,
      full: true, tiles: Object.freeze([...this.tiles.values()]) })
  }
}

// One pending delivery per reader. A stalled reader rejoins at the newest complete
// image rather than accumulating a queue or blocking the other reader.
export class FrameHub {
  private cache = new TileCache()
  private readers = new Set<(frame: VisualFrame) => void>()
  private empty: () => void
  private error: () => void
  constructor(empty: () => void, error: () => void) { this.empty = empty; this.error = error }

  publish(packet: Omit<VisualFrame, 'full'>) {
    const frame = this.cache.accept(packet)
    for (const deliver of [...this.readers]) deliver(frame)
  }

  subscribe(receive: Receiver) {
    let busy = false, missed = false
    const cancel = () => {
      if (this.readers.delete(deliver) && !this.readers.size) this.empty()
    }
    const deliver = (frame: VisualFrame) => {
      if (!this.readers.has(deliver)) return
      if (busy) { missed = true; return }
      busy = true
      const failed = () => { cancel(); this.error() }
      try {
        Promise.resolve(receive(frame)).then(() => {
          busy = false
          if (missed && this.readers.has(deliver)) {
            missed = false
            deliver(this.cache.snapshot()!)
          }
        }, failed)
      } catch { failed() }
    }
    this.readers.add(deliver)
    const initial = this.cache.snapshot()
    if (initial) deliver(initial)
    return cancel
  }

  clear() {
    this.readers.clear()
    this.cache = new TileCache()
  }
}

export function streamWindow(target: WindowTarget, fps: number, valid: () => boolean,
  changed: () => void, ended: () => void, warn: (message: string) => void) {
  const { pid, window_id } = target
  if (![pid, window_id, fps].every(n => Number.isSafeInteger(n) && n > 0) || fps > 30)
    throw RangeError('Invalid window or frame rate')
  const binary = fileURLToPath(new URL('../../native/.build/debug/FreediveStream', import.meta.url))
  const child = spawn(binary, [String(pid), String(window_id), String(fps)], { stdio: ['pipe', 'pipe', 'ignore'], env: {} })
  let closed = false, line = ''
  const hub = new FrameHub(stop, () => warn('画面订阅者异常，已取消该订阅'))
  const monitor = setInterval(() => { if (!valid()) stop() }, 250)
  const startup = setTimeout(fail, 8000)
  function stop() {
    if (closed) return
    closed = true
    clearInterval(monitor)
    clearTimeout(startup)
    hub.clear()
    line = ''
    child.stdin.end()
    if (child.exitCode === null && child.signalCode === null) child.kill()
    ended()
  }
  function fail() {
    if (closed) return
    stop()
    warn('窗口流不可用，请核对 FreediveStream 构建、录屏权限和目标窗口')
  }
  child.once('error', fail)
  child.once('close', fail)
  child.stdin.on('error', fail)
  child.stdout.on('error', fail)
  child.stdout.setEncoding('ascii')
  child.stdout.on('data', (chunk: string) => {
    if (closed) return
    if (!valid()) return stop()
    line += chunk
    if (line.length > 7_000_000) return fail()
    if (!line.endsWith('\n')) return
    try {
      const packet = JSON.parse(line)
      line = ''
      clearTimeout(startup)
      if (packet.seq > 1) changed()
      hub.publish(packet)
      if (!closed) child.stdin.write('ack\n')
    } catch { fail() }
  })
  return { subscribe: (receive: Receiver) => hub.subscribe(receive), stop }
}
