import { streamWindow, type VisualFrame, type WindowTarget } from './window-stream.js'

export interface VisualOptions {
  fps?: number
  onUpdate?: (state: VisualState) => void
}

export interface VisualState {
  readonly seq: number
  readonly axRevision: number
  readonly phase: 'idle' | 'writing' | 'verifying'
  readonly action?: string
  readonly observedAt: number
  readonly sheet: boolean
  readonly hint?: 'possible-open' | 'possible-close'
  readonly needsReview: boolean
  readonly event: 'baseline' | 'delta' | 'ax' | 'unavailable'
  readonly pixels: number
  readonly peak?: Readonly<{ x: number; y: number; pixels: number }>
  readonly bounds?: Readonly<{ x: number; y: number; w: number; h: number }>
}

// A separate, non-actionable view. Pixel buffers never enter PTC or its audit log.
export class PtcVisual {
  private stream?: ReturnType<typeof streamWindow>
  private tiles = new Map<number,Buffer>()
  private stopped = false
  private started = false
  private current?: VisualState
  private phase: VisualState['phase'] = 'idle'
  private action?: string
  private revision = 0
  private sheet = false
  private hint?: VisualState['hint']
  private dirty = false
  private seq = 0
  private options: VisualOptions
  private startStream: typeof streamWindow

  constructor(options: VisualOptions, startStream = streamWindow) {
    this.options = {...options}
    this.startStream = startStream
  }

  read() { return this.current }

  observe(target: WindowTarget, revision: number, sheet: boolean, valid: () => boolean) {
    if (this.stopped || !valid()) return
    this.sheet = sheet
    this.revision = revision
    this.phase = 'idle'
    this.action = this.hint = undefined
    this.dirty = false
    if (this.started) {
      if (this.stream) this.publish('ax')
      return
    }
    this.started = true
    const live = () => !this.stopped && valid()
    const ended = () => {
      this.stream = undefined
      this.tiles.clear()
      if (live()) this.publish('unavailable')
    }
    try {
      this.stream = this.startStream(target, this.options.fps ?? 30, live, () => {}, ended, () => {})
      this.stream.subscribe(frame => { if (live()) this.accept(frame) })
    } catch {
      if (this.stream) this.stream.stop()
      else ended()
    }
  }

  write(action: string) {
    this.phase = 'writing'
    this.action = action
  }

  receipt() { this.phase = 'verifying' }

  stop() {
    this.stopped = true
    this.stream?.stop()
    this.tiles.clear()
    this.current = undefined
  }

  private publish(event: VisualState['event'], pixels = 0, bounds?: VisualState['bounds'], peak?: VisualState['peak']) {
    this.current = Object.freeze({event, seq:this.seq, axRevision:this.revision, sheet:this.sheet,
      phase:this.phase, action:this.action, hint:this.hint, observedAt:performance.now(),
      needsReview:this.dirty || event === 'unavailable', pixels, bounds, peak})
    try {
      Promise.resolve(this.options.onUpdate?.(this.current)).catch(() => {})
    } catch { /* observers cannot fail a dispatch */ }
  }

  private accept(frame: VisualFrame) {
    let x0=frame.width, y0=frame.height, x1=-1, y1=-1, pixels=0
    // Preserve all changes, but locate the densest 16px cell separately so sparse
    // border animation does not obscure a small checkbox or text insertion.
    const columns = Math.ceil(frame.width/16)
    const cells = new Uint16Array(columns * Math.ceil(frame.height/16))
    let hot = 0, central = 0
    this.seq = frame.seq
    for (const tile of frame.tiles) {
      const key = tile.y * frame.width + tile.x
      const prev = this.tiles.get(key)
      const next = Buffer.from(tile.data,'base64')
      this.tiles.set(key,next)
      if (!prev) continue
      for (let i=0; i<next.length; i+=4) {
        if (Math.abs(prev[i]-next[i]) < 24 && Math.abs(prev[i+1]-next[i+1]) < 24
          && Math.abs(prev[i+2]-next[i+2]) < 24 && Math.abs(prev[i+3]-next[i+3]) < 24) continue
        const x = tile.x + (i/4)%tile.w, y = tile.y + Math.floor(i/4/tile.w)
        x0=Math.min(x0,x); y0=Math.min(y0,y); x1=Math.max(x1,x); y1=Math.max(y1,y)
        const cell = (y >> 4)*columns + (x >> 4)
        cells[cell]++
        if (cells[cell] > cells[hot]) hot = cell
        if (x >= frame.width/4 && x < frame.width*0.75) central++
        pixels++
      }
    }
    if (frame.seq === 1) return this.publish('baseline')
    if (!pixels) return
    this.dirty = true
    const bounds = Object.freeze({x:x0,y:y0,w:x1-x0+1,h:y1-y0+1})
    // Large central changes are prompts for AX verification, never proof of a sheet.
    if (pixels > frame.width*frame.height*0.05 && central > frame.width*frame.height*0.015
      && bounds.h > frame.height*0.2)
      this.hint = this.sheet ? 'possible-close' : 'possible-open'
    const peak = Object.freeze({ x:(hot%columns)*16, y:Math.floor(hot/columns)*16, pixels:cells[hot] })
    this.publish('delta',pixels,bounds,peak)
  }
}
