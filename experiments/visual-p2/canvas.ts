import type { VisualFrame } from '../visual-p1/protocol.ts'

export interface Rect {
  readonly x: number
  readonly y: number
  readonly w: number
  readonly h: number
}

export function rect(x: number, y: number, w: number, h: number): Rect {
  return Object.freeze({x,y,w,h})
}

export function intersect(a: Rect, b: Rect): Rect | undefined {
  const x = Math.max(a.x, b.x), y = Math.max(a.y, b.y)
  const w = Math.min(a.x + a.w, b.x + b.w) - x
  const h = Math.min(a.y + a.h, b.y + b.h) - y
  if (w > 0 && h > 0) return rect(x,y,w,h)
}

export function move(a: Rect, dx: number, dy: number) {
  return rect(a.x + dx, a.y + dy, a.w, a.h)
}

// Two raw canvases alternate. Only source tiles ever update the image. Luma
// and the 2:1 mean pyramid propose matches, BGRA verifies the residual.
export class Canvas {
  readonly width: number
  readonly height: number
  readonly stride: number
  readonly pixels: Uint32Array
  readonly gray: Uint8Array
  readonly half: Uint8Array
  readonly tileColumns: number
  readonly dirty: Uint8Array
  private readonly tile = Buffer.alloc(64*64*4)
  private readonly packed = new Uint32Array(this.tile.buffer,this.tile.byteOffset,64*64)
  dirtyArea = 0
  extent = rect(0,0,0,0)

  constructor(width: number, height: number) {
    this.width = width
    this.height = height
    this.stride = Math.ceil(width/2)
    this.pixels = new Uint32Array(width*height)
    this.gray = new Uint8Array(width*height)
    this.half = new Uint8Array(this.stride * Math.ceil(height/2))
    this.tileColumns = Math.ceil(width/64)
    this.dirty = new Uint8Array(this.tileColumns*Math.ceil(height/64))
  }

  load(frame: VisualFrame, prior?: Canvas) {
    const {width,height,pixels,gray,half,stride} = this
    // TileCache has validated unique, grid-aligned, tight tiles. An ordinary
    // delta may cover the whole canvas even without the snapshot flag.
    if (!frame.full && prior && frame.tiles.length < this.dirty.length) {
      pixels.set(prior.pixels)
      gray.set(prior.gray)
      half.set(prior.half)
    }
    let left = width, top = height, right = 0, bottom = 0
    this.dirty.fill(0)
    this.dirtyArea = 0
    for (const {x,y,w,h,data} of frame.tiles) {
      this.dirty[(y>>6)*this.tileColumns+(x>>6)] = 1
      this.dirtyArea += w*h
      left = Math.min(left,x)
      top = Math.min(top,y)
      right = Math.max(right,x+w)
      bottom = Math.max(bottom,y+h)
      const bytes = this.tile
      if (bytes.write(data,'base64')!==w*h*4) throw Error('Incomplete visual tile')
      for (let row=y, k=0; row<y+h; row++) {
        let p = row*width+x
        for (let col=0; col<w; col++, k+=4, p++) {
          // Treat the four bytes as an opaque word. Only gray depends on
          // channel order. The per-channel threshold is permutation invariant.
          pixels[p] = this.packed[k>>2]
          gray[p] = (bytes[k] + 2*bytes[k+1] + bytes[k+2]) >> 2
        }
      }
      // Tile origins are multiples of 64. Replicate odd right/bottom edges.
      for (let row=y; row<y+h; row+=2) {
        let out = (row>>1)*stride+(x>>1)
        const down = row+1 < height ? width : 0
        for (let col=x, p=row*width+x; col<x+w; col+=2,p+=2) {
          const next = col+1 < width ? p+1 : p
          half[out++] = (gray[p]+gray[next]+gray[p+down]+gray[next+down]+2)>>2
        }
      }
    }
    this.extent = this.dirtyArea ? rect(left,top,right-left,bottom-top) : rect(0,0,0,0)
  }
}

// Same per-channel threshold as PtcVisual, including alpha. Equal luminance
// can still be a significant colour change.
export function changed(a: number, b: number): boolean {
  return a !== b && (Math.abs((a&255)-(b&255)) >= 24 ||
    Math.abs(((a>>>8)&255)-((b>>>8)&255)) >= 24 ||
    Math.abs(((a>>>16)&255)-((b>>>16)&255)) >= 24 ||
    Math.abs((a>>>24)-(b>>>24)) >= 24)
}

export interface Delta {
  readonly pixels: number
  readonly bounds?: Rect
  readonly peak?: Readonly<{x:number; y:number; pixels:number}>
}

export class Changes {
  private columns: number
  private cells: Uint16Array
  private peak = 0
  private x0 = Infinity
  private y0 = Infinity
  private x1 = -1
  private y1 = -1
  count = 0

  constructor(width: number, height: number) {
    this.columns = Math.ceil(width/16)
    this.cells = new Uint16Array(this.columns * Math.ceil(height/16))
  }

  add(x: number, y: number) {
    const i = (y>>4)*this.columns + (x>>4)
    if (++this.cells[i] > this.cells[this.peak]) this.peak = i
    this.x0 = Math.min(this.x0,x)
    this.y0 = Math.min(this.y0,y)
    this.x1 = Math.max(this.x1,x)
    this.y1 = Math.max(this.y1,y)
    this.count++
  }

  result(): Delta {
    if (!this.count) return Object.freeze({pixels:0})
    const {x0,y0,x1,y1,columns,peak} = this
    return Object.freeze({
      pixels:this.count, bounds:rect(x0,y0,x1-x0+1,y1-y0+1),
      peak:Object.freeze({x:peak%columns*16, y:Math.floor(peak/columns)*16, pixels:this.cells[peak]}),
    })
  }
}
