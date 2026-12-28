import {adaptiveBackground} from './canvas-adaptive.js'
import {canvasMotion} from './canvas-motion.js'
import {requireDesktop} from './protocol.js'
import {locate,validPlane,visualPatterns,type Box,type VisualTemplate} from './visual.js'

/** Areas are in pixels of the full captured window, with a top-left origin. */
export type CanvasPattern = Readonly<{label:string,template:VisualTemplate,area:Box}>
export type CanvasPatterns = Readonly<{
  button:CanvasPattern
  before:CanvasPattern
  after:CanvasPattern
  scales?:readonly number[]
}>

type State = 'before'|'after'
type Observation = Readonly<{state:State,box:Box,marker:Box}>

function equal(a:Box,b:Box) {
  return a.x===b.x && a.y===b.y && a.width===b.width && a.height===b.height
}
function inside(box:Box,area:Box) {
  return box.x>=area.x && box.y>=area.y && box.x+box.width<=area.x+area.width &&
    box.y+box.height<=area.y+area.height
}
function opaque(pixels:Uint8Array) {
  for (let i=3; i<pixels.length; i+=4) if (pixels[i]!==255) return false
  return true
}

function apart(a:Box,b:Box) {
  return a.x+a.width<=b.x || b.x+b.width<=a.x || a.y+a.height<=b.y || b.y+b.height<=a.y
}

function prepare(input:CanvasPattern,scales?:readonly number[]) {
  requireDesktop(input && input.area && input.template,'invalid')
  const {x,y,width,height} = input.area
  requireDesktop([x,y,width,height].every(Number.isSafeInteger) && x>=0 && y>=0 && width>=6 && height>=6 &&
    x+width<=16384 && y+height<=16384,'invalid')
  const template = {width:input.template.width,height:input.template.height,pixels:input.template.pixels}
  requireDesktop(validPlane(template,128) && opaque(template.pixels),'invalid')
  // visualPatterns snapshots every sampled variant. Do not retain the input.
  const patterns = visualPatterns(template,scales)
  // A copy with small defects in both original edge probes can still be
  // ambiguous. Choose two more disjoint, high-contrast pairs on the same
  // channel. They share the normal full-patch comparison and work budget.
  for (const {data,anchors,channel} of patterns) {
    for (let pair=0;pair<2;pair++) {
      let low=-1,high=-1
      for (let i=channel;i<data.length;i+=4) {
        if (anchors.includes(i)) continue
        if (low<0 || data[i]<data[low]) low=i
        if (high<0 || data[i]>data[high]) high=i
      }
      if (low<0 || data[high]-data[low]<64) break
      anchors.push(low,high)
    }
  }
  requireDesktop(patterns.some(p=>p.width<=width && p.height<=height),'invalid')
  return {area:{x,y,width,height},w:template.width,h:template.height,patterns}
}

function crop(frame:VisualTemplate,box:Box):VisualTemplate {
  const {width,height} = box, row = 4*width
  const pixels = new Uint8Array(row*height)
  for (let y=0; y<height; y++) {
    const start = 4*((box.y+y)*frame.width+box.x)
    pixels.set(frame.pixels.subarray(start,start+row),row*y)
  }
  return {width,height,pixels}
}
// The face alone could survive a hover, overlay or neighbouring repaint.
// Keep three pixels of context around each hit, independent of the size of
// the search area. Only explicit motion or reference modes retain frames.
const margin = 3
function guard(box:Box):Box {
  return {x:box.x-margin,y:box.y-margin,width:box.width+2*margin,height:box.height+2*margin}
}
function sameBorder(a:Uint8Array,b:Uint8Array,width:number) {
  const row = 4*width
  for (let i=0; i<a.length; i++) {
    const x = i%row
    if ((i<margin*row || i>=a.length-margin*row || x<margin*4 || x>=row-margin*4) && a[i]!==b[i]) return false
  }
  return true
}

function same(a:Uint8Array,b:Uint8Array) {
  if (a.length!==b.length) return false
  for (let i=0; i<a.length; i++) if (a[i]!==b[i]) return false
  return true
}

// Once the union has one strict hit, compare both interpretations at that
// exact box without any search anchors. The competing state must differ by
// more than 24 in at least one channel over more than 5% of the marker.
function plausible(status:VisualTemplate,variants:ReturnType<typeof visualPatterns>) {
  const {pixels,width,height}=status
  return variants.some(v=>{
    if (v.width!==width-2*margin || v.height!==height-2*margin) return false
    const limit=v.width*v.height*.05
    let misses=0
    for (let y=margin,j=0; y<height-margin; y++) {
      for (let x=0,i=4*(y*width+margin); x<v.width; x++,i+=4,j+=4) {
        if ((Math.abs(pixels[i]-v.data[j])>24 || Math.abs(pixels[i+1]-v.data[j+1])>24 ||
            Math.abs(pixels[i+2]-v.data[j+2])>24) && ++misses>limit) return false
      }
    }
    return true
  })
}

// A disabled label may have too little contrast for native probes. This
// transform is confined to a declared *result* on a two-face toggle. Keep
// the original bytes as a second, exact requirement at the pinned marker.
function contrast(template:VisualTemplate) {
  const raw=new Uint8Array(template.pixels)
  let low=255, high=0
  for (let i=0;i<raw.length;i++) if (i%4!==3) {
    low=Math.min(low,raw[i])
    high=Math.max(high,raw[i])
  }
  const table=Uint8Array.from({length:256},(_,n)=>Math.max(0,Math.min(255,128+2*n-low-high)))
  const map=({width,height,pixels}:VisualTemplate)=>{
    const data=new Uint8Array(pixels)
    for (let i=0;i<data.length;i++) if (i%4!==3) data[i]=table[data[i]]
    return {width,height,pixels:data}
  }
  return {raw,map}
}

/** One binding for one capture epoch. The caller owns timing, approval and
 * settlement. Only a complete transition at the original marker counts. */
export function canvasPixels({button,before,after,scales}:CanvasPatterns,buttonAfter?:VisualTemplate,motion=false) {
  const background=motion ? canvasMotion() : undefined
  const target = prepare(button,scales), initial = prepare(before,scales)
  const dim = buttonAfter && scales?.length===1 && scales[0]===1 && after?.template &&
    !visualPatterns(after.template,scales).length ? contrast(after.template) : undefined
  const result = prepare(dim ? {...after,template:dim.map(after.template)} : after,scales)
  const a = target.area, b = initial.area
  requireDesktop(equal(b,result.area) && initial.w===result.w && initial.h===result.h && apart(a,b),'invalid')
  const states = [...initial.patterns,...result.patterns]
  const changed = buttonAfter===undefined ? undefined : prepare({...button,template:buttonAfter},scales)
  requireDesktop(!changed || changed.w===target.w && changed.h===target.h,'invalid')
  const faces = changed ? [...target.patterns,...changed.patterns] : target.patterns
  let closed = false
  let pin:{width:number,height:number,box:Box,marker:Box,button:Uint8Array,newFace?:Uint8Array,before:Uint8Array,after?:Uint8Array}|undefined

  function close() {
    closed = true
    pin?.button.fill(0)
    pin?.newFace?.fill(0)
    background?.close()
    dim?.raw.fill(0)
    pin?.before.fill(0)
    pin?.after?.fill(0)
    pin = undefined
    for (const p of [...faces,...states]) p.data.fill(0)
  }

  function observe(frame:VisualTemplate,phase:State,fresh:()=>boolean):Observation|undefined {
    const live = ()=>!closed && fresh() && !closed
    if (!live() || phase==='after' && !pin) return
    const {width,height,pixels} = frame
    const bounds = {x:0,y:0,width,height}
    if (!validPlane({width,height,pixels},16384) || !inside(a,bounds) || !inside(b,bounds) ||
        pin && (pin.width!==width || pin.height!==height)) return
    const owned = {width,height,pixels:new Uint8Array(pixels)}
    // Search the full window, including outside the permitted areas. A
    // competing near hit anywhere invalidates even an exact local match.
    const box = locate(owned,faces,live,true)
    if (!box || !inside(box,a) || pin && !equal(box,pin.box)) return
    const buttonArea = guard(box)
    if (!inside(buttonArea,bounds)) return
    const patch = crop(owned,buttonArea)
    const face = patch.pixels
    if (!opaque(face) || !changed && pin && !same(pin.button,face)) return
    // The union must have exactly one intact match. Then reject even a
    // loose interpretation as the other state at the very same location.
    let marker = locate(owned,dim ? initial.patterns : states,live,true)
    if (dim) {
      if (marker===null || !live()) return
      const alternative=locate(dim.map(owned),result.patterns,live,true)
      if (alternative===null || !!marker===!!alternative) return
      marker??=alternative
    }
    if (!marker || !inside(marker,b) || pin && !equal(marker,pin.marker)) return
    const statusArea = guard(marker)
    if (!inside(statusArea,bounds) || !apart(buttonArea,changed ? statusArea : marker)) return
    const status = crop(owned,statusArea)
    if (!opaque(status.pixels)) return
    const old = plausible(status,initial.patterns)
    const next = plausible(dim ? dim.map(status) : status,result.patterns)
    if (dim && next && !same(crop(owned,marker).pixels,dim.raw)) return
    if (old===next || phase==='before' && next || !live()) return
    const state = old ? 'before' : 'after'
    if (changed) {
      // A declared toggle must agree with the separate indicator, including
      // the first sample. Neither a highlight nor a marker can suffice alone.
      if (plausible(patch,target.patterns)!==old || plausible(patch,changed.patterns)!==next) return
      if (pin && old && !same(pin.button,face)) return
      if (pin && next) {
        if (!sameBorder(pin.button,face,patch.width) || pin.newFace && !same(pin.newFace,face)) return
        pin.newFace??=face
      }
    }
    if (!pin) {
      pin = {width,height,box:Object.freeze(box),marker:Object.freeze(marker),button:face,before:status.pixels}
    } else if (state==='before') {
      if (pin.after || !same(pin.before,status.pixels)) return
    } else if (!pin.after) {
      if (!sameBorder(pin.before,status.pixels,status.width)) return
      pin.after = status.pixels
    } else if (!same(pin.after,status.pixels)) return
    if (background && !background.accept(owned,pin.box,pin.marker,next,!!changed,live)) return
    return {state,box:pin.box,marker:pin.marker}
  }
  return {observe,close,projection:undefined}
}

// Every placement intersecting a changed pixel fits in this rectangle.
// Outside it, every byte of that placement already passed the full-window
// uniqueness check at calibration. A near match anywhere else is a veto.
function noRival(frame:VisualTemplate,dirty:Box,known:Box,
    variants:ReturnType<typeof visualPatterns>,fresh:()=>boolean) {
  const dx=known.width-1, dy=known.height-1
  const x=Math.max(0,dirty.x-dx), y=Math.max(0,dirty.y-dy)
  const width=Math.min(frame.width,dirty.x+dirty.width+dx)-x
  const height=Math.min(frame.height,dirty.y+dirty.height+dy)-y
  const part=crop(frame,{x,y,width,height})
  try {
    const hit=locate(part,variants,fresh,'rivals')
    return hit===undefined || !!hit && equal({...hit,x:x+hit.x,y:y+hit.y},known)
  } finally { part.pixels.fill(0) }
}

// The reference and the two template unions are independent of live frames.
// Both directions were already proven at the same positions and scale.
function adaptiveReader(fields:CanvasPatterns,other:VisualTemplate,box:Box,marker:Box,
    before:VisualTemplate,after:VisualTemplate) {
  const {button,scales}=fields
  const face=[...prepare(button,scales).patterns,...prepare({...button,template:other},scales).patterns]
  const witness=[...prepare(fields.before,scales).patterns,...prepare(fields.after,scales).patterns]
  const background=adaptiveBackground(before.width,before.height,box,marker)
  const original=crop(before,box).pixels
  function close() {
    background.close()
    original.fill(0)
    for (const p of [...face,...witness]) p.data.fill(0)
  }
  function read(frame:VisualTemplate,phase:State,changed:boolean,fresh:()=>boolean) {
    // The button can select the expected scene only after dispatch. The
    // other witness and the whole frame must independently agree with it.
    const prior=phase==='before' || !changed && same(crop(frame,box).pixels,original)
    if (changed && prior) return
    const decision=background.compare(frame,prior?before:after,fresh)
    if (decision.kind==='redraw') {
      if (!noRival(frame,decision.dirty,box,face,fresh) ||
          !noRival(frame,decision.dirty,marker,witness,fresh)) return
    } else if (decision.kind!=='exact') return
    return prior?'before':'after'
  }
  return {read,close}
}

// A trusted, fixed-size test scene can repaint the very border that must
// remain untouched for ordinary motion. Classify each declared image from
// scratch in both directions, including whole-window uniqueness. Exact
// matching remains the default. No retry under a weaker policy on failure.
export function referencePixels(patterns:CanvasPatterns,other:VisualTemplate|undefined,
    frames:Readonly<{before:VisualTemplate,after:VisualTemplate}>,adaptive=false) {
  requireDesktop(other && patterns.scales?.length===1 && patterns.scales[0]===1 &&
    frames?.before && frames?.after,'invalid')
  const copy=({width,height,pixels}:VisualTemplate)=>{
    requireDesktop(validPlane({width,height,pixels},16384),'invalid')
    return {width,height,pixels:new Uint8Array(pixels)}
  }
  const before=copy(frames.before), after=copy(frames.after)
  const {width,height}=before
  let closed=false, started=false, changed=false
  let reader:ReturnType<typeof adaptiveReader>|undefined
  function close() {
    closed=true
    reader?.close()
    before.pixels.fill(0)
    after.pixels.fill(0)
  }
  function classify(frame:VisualTemplate,fields:CanvasPatterns,toggle:VisualTemplate) {
    const reader=canvasPixels(fields,toggle,true)
    try {
      const hit=reader.observe(frame,'before',()=>true)
      requireDesktop(hit && same(crop(frame,hit.box).pixels,fields.button.template.pixels) &&
        same(crop(frame,hit.marker).pixels,fields.before.template.pixels),'invalid')
      return hit
    } finally { reader.close() }
  }
  try {
    requireDesktop(width===after.width && height===after.height,'invalid')
    const {button,after:result,before:initial,scales}=patterns
    const {box,marker}=classify(before,patterns,other)
    const next=classify(after,{button:{...button,template:other},before:result,after:initial,scales},button.template)
    requireDesktop(equal(box,next.box) && equal(marker,next.marker),'invalid')
    if (adaptive) reader=adaptiveReader(patterns,other,box,marker,before,after)
    function observe(frame:VisualTemplate,phase:State,fresh:()=>boolean):Observation|undefined {
      if (closed || !fresh() || closed || phase==='after' && !started ||
          frame.width!==width || frame.height!==height || !validPlane(frame,16384)) return
      const state=reader ? reader.read(frame,phase,changed,fresh)
        : !changed && same(frame.pixels,before.pixels) ? 'before'
        : phase==='after' && same(frame.pixels,after.pixels) ? 'after' : undefined
      if (!state || !fresh() || closed) return
      started=true
      changed=state==='after'
      return {state,box,marker}
    }
    // Both trusted scenes have exactly these immutable, independently
    // classified bounds. They allow a post-capture AX query to start before
    // pixel transfer finishes. No label or candidate can move either box.
    return {observe,close,projection:Object.freeze({box,marker,width,height})}
  } catch (e) { close(); throw e }
}
