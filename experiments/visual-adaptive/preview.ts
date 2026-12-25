// Optional source-side hint for a producer that already has a raw BGRA
// buffer. No extra capture is requested. It never publishes a detection.
export interface Preview {
  readonly pixels: Uint8Array
  readonly width: number
  readonly height: number
}

const MIN_DELTA = 24
const STRIDE = 6

// Keep projections of the change mask. An unchanged scan line separates
// a fixed strip from a busy viewport. With no separator in either direction
// the probe deliberately falls back to the whole changing area.
function add(lines:Int32Array, at:number, pos:number, b:number, g:number, r:number) {
  const i=STRIDE*at
  if (lines[i]++ === 0) lines[i+1]=lines[i+2]=pos
  else lines[i+2]=pos // rows and columns are both visited in ascending order
  lines[i+3]+=b
  lines[i+4]+=g
  lines[i+5]+=r
}

function compact(lines:Int32Array, maxArea:number) {
  let events=0, left=Infinity, right=0, span=0, b=0, g=0, r=0
  for (let i=0;i<=lines.length;i+=STRIDE) {
    if (i<lines.length && lines[i]) {
      span++
      events+=lines[i]
      left=Math.min(left,lines[i+1])
      right=Math.max(right,lines[i+2])
      b+=lines[i+3]
      g+=lines[i+4]
      r+=lines[i+5]
    } else if (span) {
      const width=right-left+1, area=width*span
      // Scrolling rows of cards frequently expose long, narrow bright
      // stripes. Do not spend a priority credit on those separators.
      const thin=Math.min(width,span)
      if (thin>=2 && Math.max(width,span)<=8*thin && area<=maxArea && events>=Math.max(4,area*0.5) &&
        Math.max(Math.abs(b),Math.abs(g),Math.abs(r))>=events*0.8) return true
      events=span=right=b=g=r=0
      left=Infinity
    }
  }
  return false
}

function sign(d:number) { return Math.abs(d) >= MIN_DELTA ? Math.sign(d) : 0 }

export class ChangeProbe {
  private samples?: Uint8Array
  private rows = new Int32Array(0)
  private cols = new Int32Array(0)
  private width = 0
  private height = 0

  clear() {
    this.samples = undefined
    this.rows = this.cols = new Int32Array(0)
  }

  // Up to 160 x 120 points. A localized, mostly same-direction change in
  // a color channel can pull forward one acquisition. Reject broad lighting
  // changes, scattered noise, and most patches of textured translation.
  inspect({pixels,width,height}: Preview): boolean {
    if (!Number.isInteger(width) || !Number.isInteger(height) || width < 1 || height < 1 ||
        width > 1280 || height > 960 || !(pixels instanceof Uint8Array) || pixels.length !== 4*width*height)
      throw RangeError('Invalid BGRA preview')
    const step = width<=640 && height<=480 ? 4 : 8
    const cols = Math.ceil(width/step), rows = Math.ceil(height/step)
    const reset = !this.samples || width !== this.width || height !== this.height
    if (reset) {
      this.samples = new Uint8Array(cols*rows*3)
      this.rows = new Int32Array(rows*STRIDE)
      this.cols = new Int32Array(cols*STRIDE)
      this.width = width
      this.height = height
    }
    const prior = this.samples!
    this.rows.fill(0)
    this.cols.fill(0)
    let k=0
    for (let row=0;row<rows;row++) {
      const y=Math.min(height-1,row*step+step/2)
      for (let col=0;col<cols;col++) {
        const i=4*(y*width+Math.min(width-1,col*step+step/2))
        const db=pixels[i]-prior[k], dg=pixels[i+1]-prior[k+1], dr=pixels[i+2]-prior[k+2]
        prior[k++]=pixels[i]
        prior[k++]=pixels[i+1]
        prior[k++]=pixels[i+2]
        if (Math.max(Math.abs(db),Math.abs(dg),Math.abs(dr)) < MIN_DELTA) continue
        const b=sign(db),g=sign(dg),r=sign(dr)
        add(this.rows,row,col,b,g,r)
        add(this.cols,col,row,b,g,r)
      }
    }
    const maxArea=cols*rows*0.25
    return !reset && (compact(this.rows,maxArea) || compact(this.cols,maxArea))
  }
}
