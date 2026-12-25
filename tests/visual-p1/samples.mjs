import { TileCache } from '../../experiments/visual-p1/protocol.ts'

// Keep ground truth in the generator, separate from the tracker. No screenshot
// files, wall clock sleeps, network, platform helpers or model calls.
export function image(width, height, intensity) {
  const pixels = Buffer.allocUnsafe(width * height * 4)
  let offset = 0
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
    const v = Math.min(255, Math.max(0, Math.round(intensity(x, y))))
    pixels[offset++] = v
    pixels[offset++] = v
    pixels[offset++] = v
    pixels[offset++] = 255
  }
  return pixels
}

export function outline({ width=128, height=96, center=63.5, axis='x', shift=0, slope=0,
  contrast=144, background=44, blur=2, bulge=false, illuminate=x=>x, noise=0, seed=0 }={}) {
  const other = axis === 'x' ? height : width
  // Deform a central portion while keeping the top and bottom fixed.
  const positions = Float64Array.from({ length:other }, (_, i) => {
    const t = (i + 0.5) / other - 0.5
    const normal = bulge ? Math.max(0, 1 - (t / 0.42) ** 2) : 1
    return center + shift * normal + slope * t * other
  })
  let state = seed | 0
  return image(width, height, (x,y) => {
    const along = axis === 'x' ? x : y
    const pos = positions[axis === 'x' ? y : x]
    const cov = Math.min(1, Math.max(0, (pos - along - 0.5) / blur + 0.5))
    state = (Math.imul(1664525, state) + 1013904223) | 0
    return illuminate(background + contrast * cov, x, y) + noise * ((state >>> 0) / 2147483648 - 1)
  })
}

export function square(level, width=64, height=64, origin=8) {
  return image(width, height, (x,y) => x >= origin && x < origin+8 && y >= 12 && y < 20 ? level : 0)
}

function tiles(width,height,bytes,prior) {
  const out=[]
  for(let y=0;y<height;y+=64) for(let x=0;x<width;x+=64) {
    const w=Math.min(64,width-x), h=Math.min(64,height-y)
    let changed = !prior
    for(let row=0;row<h&&!changed;row++) {
      const start=((y+row)*width+x)*4
      changed=!bytes.subarray(start,start+w*4).equals(prior.subarray(start,start+w*4))
    }
    if(!changed) continue
    const data=Buffer.allocUnsafe(w*h*4)
    for(let row=0;row<h;row++) {
      const start=((y+row)*width+x)*4
      bytes.copy(data,row*w*4,start,start+w*4)
    }
    out.push({x,y,w,h,data:data.toString('base64')})
  }
  return out
}

// Reproduce the actual packet contract including silent unchanged frames and
// post-ACK gaps. Cache materializes complete snapshots for a skipped reader.
export class Sequence {
  cache=new TileCache()
  sample=0
  seq=0
  unchanged=0
  coalesced=0
  breaks=0
  bytes=0
  oldBytes=0
  oldSeq=0
  gapBytes=0
  maxBytes=0
  constructor(width=128,height=96,epoch='test') {
    Object.assign(this,{width,height,epoch})
  }
  send(bytes, options={}) {
    const {width,height,epoch}=this
    if (bytes.length!==width*height*4) throw Error('Bad sample size')
    const skipped=options.skip??0
    this.sample += 1+skipped
    this.coalesced += skipped
    if (options.interrupt) { this.breaks++; this.prior=undefined }
    const t=options.at===null ? undefined : (options.at??Math.round((this.sample-1)*1e6/30))
    const blocks=tiles(width,height,bytes,this.prior)
    if(!blocks.length && skipped===0) { this.unchanged++; return }
    const seq=++this.seq
    const source={epoch,sample:this.sample,displayUs:t,coalesced:this.coalesced,
      unchanged:this.unchanged,breaks:this.breaks}
    this.prior=bytes
    const packet={seq,width,height,tiles:blocks}
    if(blocks.length) this.oldBytes+=JSON.stringify({...packet, seq:++this.oldSeq}).length+1
    // All keys and values on this synthetic wire are ASCII.
    const length=JSON.stringify({...packet,source}).length+1
    this.bytes+=length
    if(!blocks.length) this.gapBytes+=length
    this.maxBytes=Math.max(this.maxBytes,length)
    const frame=this.cache.accept({...packet,source})
    if (options.readerSkip) { this.behind=true; return }
    if (this.behind) { this.behind=false; return this.cache.snapshot() }
    return frame
  }
}
