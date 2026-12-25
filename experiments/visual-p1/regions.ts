import type { VisualFrame } from './protocol.ts'

// 64 px is the transport grid. A 16 px decision region owns sixteen 4×4 colour
// samples and four normal profiles in each direction, including a halo across
// tile boundaries. No displacement field or image registration is fitted here.
export const SIDE = 16
const HALO = 8
const COLORS = 16 * 3
const EDGES = 8

export class Reference {
  readonly color: Uint8Array
  readonly edge: Float32Array
  // Four bytes per profile: plateau luminances, then first/last steep slopes.
  readonly flanks: Uint32Array
  readonly mean: Uint8Array
  readonly sample: Float64Array
  readonly time: Float64Array

  constructor(count: number) {
    this.color = new Uint8Array(count * COLORS)
    this.edge = new Float32Array(count * EDGES)
    this.flanks = new Uint32Array(count * EDGES)
    this.mean = new Uint8Array(count)
    this.sample = new Float64Array(count)
    this.time = new Float64Array(count)
  }

  copy(i: number, from: Reference) {
    const c = i * COLORS, e = i * EDGES
    this.color.set(from.color.subarray(c, c + COLORS), c)
    this.edge.set(from.edge.subarray(e, e + EDGES), e)
    this.flanks.set(from.flanks.subarray(e, e + EDGES), e)
    this.mean[i] = from.mean[i]
    this.sample[i] = from.sample[i]
    this.time[i] = from.time[i]
  }

  difference(i: number, other: Reference) {
    let peak = 0
    for (let k = i * COLORS, end = k + COLORS; k < end; k++) {
      peak = Math.max(peak, Math.abs(this.color[k] - other.color[k]))
    }
    return peak
  }

  // Weak evidence may request review, never confirm an edge. Require a shared
  // direction across several patch means so one noisy pixel is not enough.
  coherent(i: number, other: Reference) {
    let brighter = 0, darker = 0
    for (let k = i * COLORS, end = k + COLORS; k < end; k += 3) {
      const a = this.color, b = other.color
      const d = a[k] - b[k] + 2 * (a[k + 1] - b[k + 1]) + a[k + 2] - b[k + 2]
      if (d >= 8 && ++brighter >= 3) return true
      if (d <= -8 && ++darker >= 3) return true
    }
    return false
  }
}

// When differentiating a very faint ramp would amplify rounding noise, measure
// its half-height crossing instead. Require two flat plateaux, a single crossing
// and at least four times the accepted two-level noise floor.
function faintEdge(luma: Uint8Array, start: number, step: number, length: number,
  flanks: Uint32Array, index: number): number {
  if (length < 12) return 0
  let a = 0, b = 0
  for (let j = 0; j < 4; j++) {
    a += luma[start + j * step] / 4
    b += luma[start + (length - 1 - j) * step] / 4
  }
  const range = Math.abs(b - a), sign = Math.sign(b - a)
  if (range < 8 || range > 32 || Math.min(a, b) < 3 || Math.max(a, b) > 252) return 0
  const half = (a + b) / 2
  let crossing = 0, left = 0, right = length
  for (let j = 1, p = start + step; j < length; j++, p += step) {
    const v = luma[p], prior = luma[p - step]
    if (Math.abs(v - a) <= 2) left = j
    if (Math.abs(v - b) <= 2 && right === length) right = j
    if ((prior - half) * sign < 0 && (v - half) * sign >= 0) {
      if (crossing) return 0
      crossing = j - 0.5 + (half - prior) / (v - prior)
    }
  }
  if (left < 2 || right > length - 3 || right <= left || right - left > 5 ||
      crossing <= left || crossing > right + 0.5) return 0
  flanks[index] = (Math.round(a) << 24) | (Math.round(b) << 16) | ((left + 1) << 8) | right
  return sign * crossing
}

// Position of an isolated edge, with polarity encoded in the sign. Zero means
// weak or ambiguous. Absolute edge energy in the whole profile rejects repeated
// stripes. A uniform offset cancels, and scaling contrast cancels in the ratio.
function edgeCenter(luma: Uint8Array, start: number, step: number, length: number,
  flanks: Uint32Array, index: number): number {
  let peak = 0, at = 0, total = 0
  for (let j = 1, p = start + step; j < length; j++, p += step) {
    const d = luma[p] - luma[p - step]
    // Ignore two levels of quantization noise only when testing for other
    // edges. Retain all weights for the fractional centroid itself.
    if (Math.abs(d) > 2) total += Math.abs(d)
    if (Math.abs(d) > Math.abs(peak)) { peak = d; at = j }
  }
  if (Math.abs(peak) < 2) return 0
  if (Math.abs(peak) < 6) return faintEdge(luma, start, step, length, flanks, index)
  const sign = Math.sign(peak)
  let moment = 0, mass = 0, first = 0, last = 0
  const left = Math.max(1, at - 7), right = Math.min(length - 1, at + 7)
  for (let j = left; j <= right; j++) {
    const p = start + j * step
    const weight = sign * (luma[p] - luma[p - step])
    if (weight <= 0 || (Math.abs(j - at) > 2 && weight <= 2)) continue
    if (weight >= Math.max(3, Math.abs(peak) * 0.1)) {
      first ||= j
      last = j
    }
    moment += j * weight
    mass += weight
  }
  if (total > mass * 1.65 + 4) return 0
  if (mass < 18) return faintEdge(luma, start, step, length, flanks, index)
  const a = luma[start + (left - 1) * step], b = luma[start + right * step]
  flanks[index] = (a << 24) | (b << 16) | (first << 8) | last
  return sign * moment / mass
}

export interface Shift {
  axis: 'x' | 'y'
  pixels: number
  support: number
}

// Corresponding profiles must keep their polarity. Require agreement of three
// spatially distinct profiles. This is evidence of visible 2D edge motion only.
export function displacement(i: number, now: Reference, ref: Reference): Shift | undefined {
  let best: Shift | undefined
  for (let a = 0; a < 2; a++) {
    const start = i * EDGES + a * 4
    let sum = 0, count = 0, lo = Infinity, hi = -Infinity
    for (let k = start; k < start + 4; k++) {
      const before = ref.edge[k], after = now.edge[k]
      if (before * after <= 0) continue
      const d = Math.abs(after) - Math.abs(before)
      if (Math.abs(d) > HALO) continue
      // Clipping and gamma can shift a stationary gradient's centroid.
      // Under changed illumination require both flanks to move with it.
      const c = ref.flanks[k], n = now.flanks[k]
      const exposure = Math.abs((c >>> 24) - (n >>> 24)) > 3 ||
        Math.abs(((c >>> 16) & 255) - ((n >>> 16) & 255)) > 3
      if (exposure && Math.abs(d) > 0.4) {
        const left = ((n >>> 8) & 255) - ((c >>> 8) & 255)
        const right = (n & 255) - (c & 255)
        if (left * d <= 0 || right * d <= 0) continue
      }
      lo = Math.min(lo, d)
      hi = Math.max(hi, d)
      sum += d
      count++
    }
    if (count < 3) continue
    const pixels = sum / count
    // A bending contour fans out slightly over the four scanlines. Bound
    // that spread both relative to the excursion and in absolute pixels.
    if (hi - lo > Math.min(1.6, 0.4 + 0.2 * Math.abs(pixels))) continue
    if (!best || Math.abs(pixels) > Math.abs(best.pixels))
      best = { axis: a === 0 ? 'x' : 'y', pixels, support: count }
  }
  return best
}

export class Regions {
  readonly width: number
  readonly height: number
  readonly columns: number
  readonly count: number
  readonly current: Reference
  private luma: Uint8Array
  private dirty: Uint8Array

  constructor(width: number, height: number) {
    this.width = width
    this.height = height
    this.columns = Math.ceil(width / SIDE)
    this.count = this.columns * Math.ceil(height / SIDE)
    this.current = new Reference(this.count)
    this.luma = new Uint8Array(width * height)
    this.dirty = new Uint8Array(this.count)
  }

  update(frame: VisualFrame) {
    this.dirty.fill(0)
    const { width, height, columns, luma, current } = this
    for (const tile of frame.tiles) {
      const data = Buffer.from(tile.data, 'base64')
      const endX = tile.x + tile.w, endY = tile.y + tile.h
      for (let y = tile.y; y < endY; y += SIDE) {
        for (let x = tile.x; x < endX; x += SIDE) {
          const cell = (y / SIDE) * columns + x / SIDE
          let total = 0
          const maxX = Math.min(endX, x + SIDE), maxY = Math.min(endY, y + SIDE)
          for (let py = y; py < maxY; py += 4) {
            for (let px = x; px < maxX; px += 4) {
              let b = 0, g = 0, r = 0
              const w = Math.min(4, maxX - px), h = Math.min(4, maxY - py)
              for (let row = py; row < py + h; row++) {
                let k = ((row - tile.y) * tile.w + px - tile.x) * 4
                let out = row * width + px
                for (let n = 0; n < w; n++, out++, k += 4) {
                  b += data[k]
                  g += data[k + 1]
                  r += data[k + 2]
                  luma[out] = (data[k] + 2 * data[k + 1] + data[k + 2]) >> 2
                }
              }
              const offset = cell * COLORS + ((py - y) + (px - x) / 4) * 3
              current.color[offset] = Math.round(b / (h*w))
              current.color[offset + 1] = Math.round(g / (h*w))
              current.color[offset + 2] = Math.round(r / (h*w))
              total += b + 2*g + r
            }
          }
          current.mean[cell] = Math.round(total / (4 * (maxX-x) * (maxY-y)))
        }
      }
      const left = Math.max(0, (tile.x - HALO) >> 4)
      const right = Math.ceil(Math.min(width, endX + HALO) / SIDE)
      const bottom = Math.ceil(Math.min(height, endY + HALO) / SIDE)
      for (let row = Math.max(0, (tile.y - HALO) >> 4); row < bottom; row++)
        this.dirty.fill(1, row * columns + left, row * columns + right)
    }

    // All tiles must be applied before scanning any profile across their seams.
    for (let i = 0; i < this.count; i++) {
      if (!this.dirty[i]) continue
      const x = i % columns * SIDE, y = Math.floor(i / columns) * SIDE
      const x0 = Math.max(0, x - HALO), y0 = Math.max(0, y - HALO)
      const nx = Math.min(width, x + SIDE + HALO) - x0
      const ny = Math.min(height, y + SIDE + HALO) - y0
      for (let k = 0; k < 4; k++) {
        const p = k * 4 + 2
        const h = i * EDGES + k, v = h + 4
        current.edge[h] = y + p < height
          ? edgeCenter(luma, (y + p) * width + x0, 1, nx, current.flanks, h) : 0
        current.edge[v] = x + p < width
          ? edgeCenter(luma, y0 * width + x + p, width, ny, current.flanks, v) : 0
      }
    }
    return this.dirty
  }
}
