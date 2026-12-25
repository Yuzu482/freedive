import {Buffer} from 'node:buffer'

// One bank per EvidenceReader. No frame or mutable caller byte escapes
// from an observation. Only the four one-step consumers share these
// views. Longer lived probes and anchors still own their region copies.
const planes=new WeakMap<Uint8Array,Uint32Array>()
const protectedViews=new WeakSet<Uint32Array>()

type Page={bytes:Uint8Array;words:Uint32Array}
function page(size:number):Page{
  const bytes=new Uint8Array(size)
  const words=new Uint32Array(bytes.buffer)
  planes.set(bytes,words)
  protectedViews.add(words)
  return {bytes,words}
}

export class RasterPair {
  #latest?:Page
  #other?:Page
  // Only for a validated, synchronously borrowed image. No concurrent
  // writer: the ring reader has already copied and checked the generation.
  keep(bytes:Uint8Array){
    const n=bytes.byteLength
    if(!(bytes instanceof Uint8Array)||!n||n%4||n>1280*960*4)throw Error('Invalid packed pixels')
    if(this.#latest&&this.#latest.bytes.byteLength!==n)throw Error('Raster size changed')
    if(this.#latest&&Buffer.compare(bytes,this.#latest.bytes)===0)return this.#latest.bytes
    const target=this.#other??page(n)
    target.bytes.set(bytes)
    this.#other=this.#latest
    this.#latest=target
    return target.bytes
  }
  clear(){
    this.#latest?.bytes.fill(0)
    this.#other?.bytes.fill(0)
    this.#latest=this.#other=undefined
  }
}

// Standalone callers of Monitor, CaretObserver and GapReview still own
// mutable images. Only an internally issued page can be retained by
// reference. Always use the exact range for a subview or unaligned input.
export function words(bytes:Uint8Array){
  const stable=planes.get(bytes)
  if(stable)return stable
  const data=bytes.byteOffset%4?new Uint8Array(bytes):bytes
  return new Uint32Array(data.buffer,data.byteOffset,data.byteLength/4)
}
export function retain(next:Uint32Array,old?:Uint32Array){
  if(protectedViews.has(next))return next
  if(!old||old.length!==next.length||protectedViews.has(old))return next.slice()
  old.set(next)
  return old
}
