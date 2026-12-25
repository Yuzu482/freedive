// Offline protocol only. No helper process or live desktop connection.
interface Tile { x: number; y: number; w: number; h: number; data: string }
// The three counters are cumulative within one helper process. No wall clock,
// window name or persistent identity is needed to interpret a resync snapshot.
export interface FrameSource {
  readonly epoch: string
  readonly sample: number
  readonly displayUs?: number
  readonly coalesced: number
  readonly unchanged: number
  readonly breaks: number
}
export interface VisualFrame {
  readonly seq: number
  readonly source?: FrameSource
  readonly width: number
  readonly height: number
  readonly full: boolean
  readonly tiles: readonly Readonly<Tile>[]
}
export type Receiver = (frame: VisualFrame) => void | Promise<void>

function checkedSource(seq: number, source?: FrameSource, last?: FrameSource) {
  if (source === undefined && !last) return
  if (!source || (seq > 1 && !last)) throw Error('Missing stream source')
  const { epoch, sample, displayUs, coalesced, unchanged, breaks } = source
  if (typeof epoch !== 'string' || !/^[a-zA-Z0-9_-]{1,64}$/.test(epoch)
    || ![sample, coalesced, unchanged, breaks].every(n => Number.isSafeInteger(n) && n >= 0)
    || (displayUs !== undefined && (!Number.isSafeInteger(displayUs) || displayUs < 0))
    || sample !== seq + coalesced + unchanged
    || (last && (epoch !== last.epoch || coalesced < last.coalesced || unchanged < last.unchanged
      || breaks < last.breaks || sample <= last.sample))) throw Error('Invalid stream source')
  return Object.freeze({epoch, sample, displayUs, coalesced, unchanged, breaks})
}

// A late reader needs a complete frame, not just the latest changed tiles.
export class TileCache {
  private seq = 0
  private source?: FrameSource
  private width = 0
  private height = 0
  private tiles = new Map<number, Tile>()

  accept(packet: Omit<VisualFrame, 'full'>): VisualFrame {
    const { width, height, seq, tiles } = packet
    if (!Number.isSafeInteger(seq) || seq !== this.seq + 1 || !Number.isInteger(width) || !Number.isInteger(height)
      || width < 1 || height < 1 || width > 1280 || height > 960
      || (this.seq && (width !== this.width || height !== this.height))
      || !Array.isArray(tiles)) throw Error('Invalid stream header')
    const source = checkedSource(seq, packet.source, this.source)
    const full = !this.seq || source?.breaks !== this.source?.breaks
    // Only an overwritten source sample can justify a gap-only packet.
    if (!tiles.length && !(source && this.source && source.coalesced > this.source.coalesced))
      throw Error('Empty stream packet')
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
    if (full && seen.size !== Math.ceil(width / 64) * Math.ceil(height / 64)) throw Error('Missing keyframe')
    this.width = width
    this.height = height
    this.seq = seq
    this.source = source
    for (const tile of tiles) this.tiles.set(tile.y * width + tile.x, Object.freeze(tile))
    return Object.freeze({ width, height, seq, full, ...(source && {source}), tiles: Object.freeze(tiles) })
  }

  snapshot(): VisualFrame | undefined {
    if (!this.seq) return
    return Object.freeze({ seq: this.seq, width: this.width, height: this.height,
      full: true, ...(this.source && {source: this.source}), tiles: Object.freeze([...this.tiles.values()]) })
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
