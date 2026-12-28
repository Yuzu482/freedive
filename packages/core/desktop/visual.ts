import {createVisualStream} from '@freedive/core'
import {name} from './effects.js'
import {DesktopError, plain, requireDesktop, type Authorize} from './protocol.js'
import {connection, type DesktopSession} from './session.js'

/** Tightly packed BGRA8 in window pixels. The trusted host supplies both
 * the template and the authorized window capture. No desktop capture here. */
export type VisualTemplate = Readonly<{width:number, height:number, pixels:Uint8Array}>
export type VisualFrame = VisualTemplate & Readonly<{
  pid:number, window:string, epoch:string, seq:number, atMs:number,
  format:'bgra8', discontinuity?:boolean
}>
export type Box = Readonly<{x:number, y:number, width:number, height:number}>
/** Pixel bounds for re-observation only. A persistent visual difference
 * cannot establish the identity, nature or success of an action. */
export type VisualHint = Readonly<{
  kind:'located'|'changed', box:Box, seq:number, atMs:number, revision:number
}>
export type VisualFallbackOptions = Readonly<{
  session:DesktopSession, window:string, authorize:Authorize, epoch:string,
  template:VisualTemplate, scales?:readonly number[],
  /** Without a target label, only a completely empty control tree qualifies. */
  label?:string,
  /** Same monotonic timebase as frame.atMs. Recreate on capture restart. */
  clock?:()=>number, invalidated?:AbortSignal
}>
export interface VisualFallback {
  observe(frame:VisualFrame, signal?:AbortSignal):Promise<VisualHint|undefined>
  close():void
}

export function validPlane({width,height,pixels}:VisualTemplate, limit:number) {
  return Number.isInteger(width) && Number.isInteger(height) && width>=6 && height>=6 &&
    width<=limit && height<=limit && width*height<=4096*2160 && pixels instanceof Uint8Array &&
    pixels.buffer instanceof ArrayBuffer && pixels.length===4*width*height
}

// Catmull-Rom on the template only. The two separable passes share a
// temporary plane of at most 256 x 128 pixels. No resampling of windows.
function cubic({width:w,height:h,pixels}:VisualTemplate, width:number, height:number, data:Uint8Array) {
  function axis(input:number,output:number,stride:number) {
    return Array.from({length:output},(_,i)=>{
      const x = (i+.5)*input/output-.5, base = Math.floor(x), t = x-base
      const at = (d:number)=>Math.max(0,Math.min(input-1,base+d))*stride
      const a = at(-1), b = at(0), c = at(1), d = at(2)
      const wa = -.5*t*(1-t)*(1-t), wb = 1+t*t*(1.5*t-2.5)
      const wc = t*(.5+t*(2-1.5*t)), wd = -.5*t*t*(1-t)
      return (src:Uint8Array|Float32Array,k:number)=>src[k+a]*wa+src[k+b]*wb+src[k+c]*wc+src[k+d]*wd
    })
  }
  const xs = axis(w,width,4), ys = axis(h,height,4*width)
  const rows = new Float32Array(4*width*h)
  for (let y=0; y<h; y++) for (let x=0; x<width; x++) {
    for (let ch=0; ch<3; ch++) rows[4*(y*width+x)+ch] = xs[x](pixels,4*y*w+ch)
  }
  for (let y=0; y<height; y++) for (let i=0; i<4*width; i++)
    data[4*y*width+i] = Math.max(0,Math.min(255,Math.round(ys[y](rows,i))))
}

// Reject flat patches and isolated hot pixels. Pick two disjoint pairs of
// light/dark samples in the channel with the strongest interdecile range.
function pattern(template:VisualTemplate, scale:number, phase:number|'cubic') {
  const {pixels,width:w,height:h} = template
  const width = Math.round(w*scale), height = Math.round(h*scale), area = width*height
  if (width<6 || height<6) return
  const data = new Uint8Array(area*4)
  if (phase==='cubic') cubic(template,width,height,data)
  else for (let y=0,i=0; y<height; y++) {
    const row = Math.floor((y+phase)*h/height)*w
    for (let x=0; x<width; x++,i+=4) {
      const j = 4*(row+Math.floor((x+phase)*w/width))
      data[i] = pixels[j]
      data[i+1] = pixels[j+1]
      data[i+2] = pixels[j+2]
    }
  }
  let channel = 0, low = 0, high = 0
  for (let c=0; c<3; c++) {
    const counts = new Uint32Array(256)
    for (let i=c; i<data.length; i+=4) counts[data[i]]++
    let left = 0, right = 255, l = 0, r = 0
    while ((l+=counts[left])<area*.1) left++
    while ((r+=counts[right])<area*.1) right--
    if (right-left>high-low) { channel = c; low = left; high = right }
  }
  if (high-low<64) return
  const anchors = [-1,-1,-1,-1]
  for (let i=channel; i<data.length; i+=4) {
    if (data[i]<=low) { if (anchors[0]<0) anchors[0] = i; anchors[2] = i }
    if (data[i]>=high) { if (anchors[1]<0) anchors[1] = i; anchors[3] = i }
  }
  return {width,height,data,channel,anchors}
}
type Pattern = NonNullable<ReturnType<typeof pattern>>

function difference(a:Uint8Array, i:number, b:Uint8Array, j:number) {
  return Math.max(Math.abs(a[i]-b[j]), Math.abs(a[i+1]-b[j+1]), Math.abs(a[i+2]-b[j+2]))
}

// Index each pair by its less common anchor in the current image. The
// sparse histogram only chooses probe order. Every position is still tested.
function probes({pixels,width}:VisualTemplate, patterns:Pattern[], channel:number) {
  const counts = new Uint32Array(257)
  for (let i=channel; i<pixels.length; i+=4*97) counts[1+pixels[i]]++
  for (let i=1; i<counts.length; i++) counts[i] += counts[i-1]
  const frequency = (v:number)=>counts[Math.min(256,v+25)]-counts[Math.max(0,v-24)]
  type Probe = {pattern:Pattern, x:number, y:number, offset:number, other:number}
  const index:Probe[][] = Array.from({length:256},()=>[])
  for (const pattern of patterns) {
    if (pattern.channel!==channel) continue
    const {data,anchors,width:w} = pattern
    const offset = (i:number)=>i+4*Math.floor(i/(4*w))*(width-w)
    for (let i=0; i+1<anchors.length; i+=2) {
      let a = anchors[i], b = anchors[i+1]
      if (frequency(data[b])<frequency(data[a])) [a,b] = [b,a]
      const probe = {pattern,x:Math.floor(a/4)%w,y:Math.floor(a/(4*w)),offset:offset(b)-offset(a),other:data[b]}
      for (let v=Math.max(0,data[a]-24); v<=Math.min(255,data[a]+24); v++) index[v].push(probe)
    }
  }
  return index
}

// Any surviving pair can nominate a slightly occluded copy. Bound full
// comparisons and abstain on distinct matching regions, even when an exact
// copy was found first. Never interpret ambiguity or overload as loss.
// When checking a changed region for rivals, report even a single
// imperfect near hit. It can veto a prior match but never certify a new one.
export function locate(frame:VisualTemplate, patterns:Pattern[], live:()=>boolean, strict:boolean|'rivals'=false) {
  const {width:w,height:h,pixels} = frame
  let budget = 8_000_000, best:Box|undefined, score = Infinity, clean = false
  for (const channel of new Set(patterns.map(p=>p.channel))) {
    const index = probes(frame,patterns,channel)
    for (let px=channel; px<pixels.length; px+=4) {
      if ((px-channel)%131072===0 && !live()) return null
      const candidates = index[pixels[px]]
      if (!candidates.length) continue
      outer: for (const probe of candidates) {
        if (--budget<0 || ((budget & 131071)===0 && !live())) return null
        if (Math.abs(pixels[px+probe.offset]-probe.other)>24) continue
        const {width,height,data} = probe.pattern
        const x = Math.floor(px/4)%w-probe.x, y = Math.floor(px/(4*w))-probe.y
        if (x<0 || y<0 || x+width>w || y+height>h) continue
        const area = width*height
        let misses = 0, sum = 0
        for (let row=0,j=0; row<height; row++) {
          for (let col=0,i=4*((row+y)*w+x); col<width; col++,i+=4,j+=4) {
            // Charge work actually performed. A failed first row should not
            // consume the cost of an entire large, interpolated template.
            if (--budget<0 || ((budget & 131071)===0 && !live())) return null
            const delta = difference(pixels,i,data,j)
            if (delta>24 && ++misses>area*.05) continue outer
            sum += delta
            if (sum>area*14) continue outer
          }
        }
        // A visual action requires an intact patch and exactly one box.
        // Keep searching with the looser threshold to veto a second near hit.
        const slack = strict ? 0 : 1
        if (best && (Math.abs(best.x-x)+Math.abs(best.y-y)>slack ||
          Math.abs(best.width-width)>slack || Math.abs(best.height-height)>slack)) return null
        if (!misses && sum<=area*8) clean = true
        if (sum/area<score) { best = {x,y,width,height}; score = sum/area }
      }
    }
  }
  return strict===true && !clean ? undefined : best
}

// Keep the target and a two-pixel guard band, never an entire frame between calls.
function crop({width,height,pixels}:VisualTemplate, box:Box) {
  const left = Math.max(0,box.x-2), top = Math.max(0,box.y-2)
  const right = Math.min(width,box.x+box.width+2), bottom = Math.min(height,box.y+box.height+2)
  const row = 4*(right-left), data = new Uint8Array(row*(bottom-top))
  for (let y=top; y<bottom; y++) {
    const start = 4*(y*width+left)
    data.set(pixels.subarray(start,start+row),row*(y-top))
  }
  return {left,top,right,bottom,data}
}
type Patch = ReturnType<typeof crop>
function changes(box:Box, before:Patch, after:Patch) {
  let inside = 0, outside = 0
  for (let y=before.top,i=0; y<before.bottom; y++) {
    for (let x=before.left; x<before.right; x++,i+=4) {
      if (difference(before.data,i,after.data,i)<=24) continue
      if (x>=box.x && x<box.x+box.width && y>=box.y && y<box.y+box.height) inside++
      else outside++
    }
  }
  const area = box.width*box.height, ring = before.data.length/4-area
  return {fraction:inside/area, quiet:ring>0 && outside<=ring*.03}
}

// Shared by both paths. Internal helpers stay outside the package exports.
export function visualPatterns(template:VisualTemplate, scales:readonly number[]=[.75,1,1.25,1.5,2]) {
  requireDesktop(template && validPlane(template,128) &&
    Array.isArray(scales) && scales.length>=1 && scales.length<=5 &&
    Array.from(scales).every(n=>Number.isFinite(n) && n>=.5 && n<=2), 'invalid')
  // At most five scales, three samplers per scale and 256 x 256 bytes
  // per channel per variant. Search every variant in one ambiguity/budget
  // decision, so a second interpolated target can veto an exact native hit.
  const native = pattern(template,1,0)
  const patterns = [...new Set(scales)].flatMap(s=>{
    if (!native) return [] // Interpolation must not manufacture contrast.
    const variants = [s===1 ? native : pattern(template,s,0)]
    if (!Number.isInteger(s)) variants.push(pattern(template,s,.5))
    if (s!==1) variants.push(pattern(template,s,'cubic'))
    return variants
  }).filter(p=>p!==undefined)
  return patterns
}

/** An opt-in read-only observer. The host must issue a new epoch for each
 * task/capture and invalidate the previous one when its grant ends. */
export function createVisualFallback(options:VisualFallbackOptions):VisualFallback {
  const {session,window,epoch,authorize,invalidated,template,label,
    scales,clock=()=>performance.now()} = options
  requireDesktop(plain(epoch,128) && epoch.trim() && typeof authorize==='function' &&
    typeof clock==='function' && (invalidated===undefined || invalidated instanceof AbortSignal) &&
    (label===undefined || plain(label,256) && name(label)), 'invalid')
  const patterns = visualPatterns(template,scales)
  const link = connection(session)
  const target = link.bind(session,window)
  const key = {runId:'visual-fallback',scope:target.pid+'/'+window,epoch}
  const stream = createVisualStream({...key,learning:false})
  let baseline:{box:Box,patch:Patch,atMs:number}|undefined, pending:{patch:Patch,atMs:number}|undefined
  let lastSeq = -1, lastAt = -1, lastNow = -1, generation = 0, closed = false
  function reset() {
    generation++
    baseline = pending = undefined
    stream.invalidate()
    return undefined
  }
  function close() {
    if (closed) return
    closed = true
    reset()
    stream.close()
    for (const p of patterns) p.data.fill(0)
    invalidated?.removeEventListener('abort', close)
    link.revoked.signal.removeEventListener('abort', close)
  }
  if (invalidated?.aborted) close()
  else {
    invalidated?.addEventListener('abort', close, {once:true})
    link.revoked.signal.addEventListener('abort', close, {once:true})
  }

  function compare(frame:VisualFrame, revision:number, live:()=>boolean):VisualHint|undefined {
    const update = stream.push({...frame,...key})
    if (!update) return reset()
    if (update.kind!=='still') baseline = pending = undefined
    const {seq,atMs} = frame
    const match = locate(frame,patterns,live)
    if (match===null) return reset()
    if (match) {
      const box = Object.freeze(match)
      baseline = {box,patch:crop(frame,box),atMs}
      pending = undefined
      return Object.freeze({kind:'located',box,seq,atMs,revision})
    }
    if (!baseline || atMs-baseline.atMs>120) return reset()
    const {box} = baseline, patch = crop(frame,box)
    const delta = changes(box,baseline.patch,patch)
    if (!delta.quiet || delta.fraction<.2) return reset()
    if (!pending) { pending = {patch,atMs}; return }
    const stable = changes(box,pending.patch,patch)
    if (!stable.quiet || stable.fraction>.02) return reset()
    if (atMs-pending.atMs<16) return
    baseline = pending = undefined
    return Object.freeze({kind:'changed',box,seq,atMs,revision})
  }

  async function observe(frame:VisualFrame, signal?:AbortSignal) {
    const run = ++generation
    const {pid,window:win,epoch:source,seq,atMs,format,width,height,discontinuity} = frame
    function live() {
      const now = clock()
      if (!Number.isFinite(now) || now<lastNow || now<atMs || now-atMs>120) return false
      lastNow = now
      return !closed && run===generation && !signal?.aborted && !link.uncertain
    }
    if (!patterns.length || pid!==target.pid || win!==window || source!==epoch || format!=='bgra8' ||
      !Number.isSafeInteger(seq) || seq<=lastSeq || !Number.isFinite(atMs) || atMs<0 || atMs<=lastAt ||
      (discontinuity!==undefined && typeof discontinuity!=='boolean') || !live() || link.occupied) return reset()
    lastSeq = seq
    lastAt = atMs
    try {
      if (authorize(target)!==true || !live()) return reset()
      const plane = {width,height,pixels:frame.pixels}
      if (!validPlane(plane,16384)) return reset()
      // Capture a private copy before awaiting AX. A producer can immediately
      // reuse its buffer, but cannot replace the contents of this frame.
      const pixels = new Uint8Array(plane.pixels)
      const view = await session.inspect(window, () => live() && authorize(target)===true && live(),signal)
      if (!live() || link.occupied || view.panel || (label===undefined ? view.controls.length :
        view.controls.some(c=>name(c.label)===name(label)))) return reset()
      const before = baseline?.atMs
      const hint = compare({pid,window,epoch,seq,atMs,format,width,height,pixels,discontinuity},view.revision,live)
      if (hint || pending) {
        if (authorize(target)!==true || !live() || link.occupied || !stream.read(key,lastNow)) return reset()
        if (hint?.kind!=='located' && (before===undefined || lastNow-before>120)) return reset()
      }
      return hint
    } catch (error) {
      reset()
      if (error instanceof DesktopError && ['stale','closed','busy'].includes(error.code)) return
      throw error
    }
  }
  return Object.freeze({observe,close})
}
