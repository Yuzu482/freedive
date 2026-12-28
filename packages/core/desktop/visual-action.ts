import type {DesktopHostOptions} from './index.js'
import {effects, name} from './effects.js'
import {plain, requireDesktop, type ButtonIndicator, type Geometry, type Snapshot, type Target} from './protocol.js'
import {reusableLabel} from './task.js'
import {locate, validPlane, visualPatterns, type Box, type VisualFallbackOptions, type VisualFrame, type VisualTemplate} from './visual.js'

/** One trusted, local, predeclared action per capture epoch. Capture the entire
 * authorized window, top-left origin, without shadows, padding or cropping.
 * Produce a new frame on demand using the same monotonic clock as clock(). */
export type VisualKernelOptions = VisualFallbackOptions &
  Pick<DesktopHostOptions,'approve'|'audit'|'onEffect'|'timeoutMs'|'approvalLanguage'> & Readonly<{
    label:string
    templateLabel:string
    expect:ButtonIndicator
    capture:(target:Target, signal:AbortSignal)=>Promise<VisualFrame>
  }>

export type VisualHooks = {
  project(snapshot:Snapshot,target:Target,phase:'start'|'check'|'result',
    signal:AbortSignal,live:()=>boolean):Promise<Snapshot>
  current():boolean
  detail():string
  sent():void
  close():void
}

function inside(box:Box,bounds:Box) {
  return box.x>=bounds.x && box.y>=bounds.y && box.x+box.width<=bounds.x+bounds.width &&
    box.y+box.height<=bounds.y+bounds.height
}
function overlaps(a:Box,b:Box) {
  return a.x<b.x+b.width && a.y<b.y+b.height && a.x+a.width>b.x && a.y+a.height>b.y
}

// Geometry is a complete one-to-one projection of the native controls.
// Require both witnesses to be inside the window without overlapping another
// projected control. Host frames do not prove visibility above other apps.
function anchors(snapshot:Snapshot,button:string,indicator:string) {
  const {controls,geometry:g,panel} = snapshot
  if (!g || panel) return
  function unique(label:string) {
    const rows = controls.filter(c=>name(c.label)===name(label))
    if (rows.length===1 && rows[0].label===label) return rows[0]
  }
  const a = unique(button), b = unique(indicator)
  if (a?.role!=='button' || b?.role!=='check') return
  const rect = g.rects.find(r=>r.ref===a.ref), marker = g.rects.find(r=>r.ref===b.ref)
  const bounds = {x:0,y:0,width:g.width,height:g.height}
  if (!rect || !marker || !inside(rect,bounds) || !inside(marker,bounds) ||
    g.rects.some(r=>r!==rect && overlaps(r,rect) || r!==marker && overlaps(r,marker))) return
  return {geometry:g,rect,enabled:a.enabled,checked:b.checked,
    identity:JSON.stringify([g.width,g.height,rect,marker,b.enabled])}
}

function aligned(frame:VisualTemplate,g:Geometry,rect:Box,box:Box) {
  // Full-window capture supports fractional scaling with at most half a
  // pixel of rounding per axis. Never fit a cropped or stretched frame.
  const x = frame.width/g.width, y = frame.height/g.height
  return Math.min(x,y)>=1 && Math.max(x,y)<=4 && Math.abs(x-y)<=.5/g.width+.5/g.height &&
    inside(box,{x:rect.x*x,y:rect.y*y,width:rect.width*x,height:rect.height*y})
}

// Keep only the small matched area until dispatch. Any pixel change inside
// it invalidates approval, even if still within the matcher's tolerance.
function patch(frame:VisualTemplate,box:Box) {
  const row = 4*box.width, bytes = new Uint8Array(row*box.height)
  for (let i=0; i<box.height; i++) {
    const start = 4*((box.y+i)*frame.width+box.x)
    bytes.set(frame.pixels.subarray(start,start+row),i*row)
  }
  return bytes
}
function opaque(bytes:Uint8Array) {
  for (let i=3; i<bytes.length; i+=4) if (bytes[i]!==255) return false
  return true
}

export function visualAction(input:VisualKernelOptions) {
  const {session,window,authorize,invalidated,approve,audit,onEffect,timeoutMs,approvalLanguage,
    epoch,capture,clock=()=>performance.now(),label,templateLabel,template,scales} = input
  requireDesktop(!('model' in input || 'planner' in input || 'actions' in input) &&
    plain(epoch,128) && epoch.trim() && typeof capture==='function' && typeof clock==='function' &&
    (approvalLanguage===undefined || approvalLanguage==='en' || approvalLanguage==='zh'),'invalid')
  const [effect] = effects([{action:'press',label,expect:input.expect,requirePress:true}])
  requireDesktop(effect.action==='press' && effect.expect,'invalid')
  const expect = effect.expect
  requireDesktop([label,templateLabel,expect.label].every(s=>plain(s,96) && reusableLabel(s)) &&
    name(label)!==name(expect.label),'invalid')
  const patterns = visualPatterns(template,scales)
  requireDesktop(patterns.length && opaque(template.pixels),'invalid')
  const options:DesktopHostOptions = {session,window,authorize,invalidated,approve,audit,onEffect,
    timeoutMs,approvalLanguage,limit:1}
  let started = false, sent = false, closed = false, checked = false
  let lastNow = -1, lastAt = -1, lastSeq = -1, identity = '', description = ''
  let match:{width:number,height:number,box:Box,bytes:Uint8Array}|undefined

  function now() {
    const at = clock()
    if (!Number.isFinite(at) || at<0 || at<lastNow) return NaN
    return lastNow = at
  }
  function release() {
    match?.bytes.fill(0)
    match = undefined
    for (const p of patterns) p.data.fill(0)
  }
  async function project(snapshot:Snapshot,target:Target,phase:'start'|'check'|'result',
    signal:AbortSignal,live:()=>boolean) {
    const blocked = {...snapshot,controls:[]}
    if (phase==='start') {
      if (started) return blocked
      started = true
    }
    const witness = anchors(snapshot,label,expect.label)
    const active = ()=>!closed && !signal.aborted && live() && !signal.aborted && !closed
    if (!witness || !active() || phase!=='start' && witness.identity!==identity) return blocked
    // From here on only AX can prove an outcome. A moved, lost or replaced
    // indicator never inherits the original evidence, even at the same value.
    if (phase==='result') return sent ? snapshot : blocked
    if (!witness.enabled || witness.checked===expect.checked || checked || sent ||
        phase==='check' && !match) return blocked
    if (phase==='start') identity = witness.identity
    try {
      for (let i=0; i<(phase==='start' ? 2 : 1); i++) {
        const start = now()
        if (!Number.isFinite(start) || !active()) return blocked
        const frame = await capture(target,signal)
        if (!active()) return blocked
        const {pid,window:win,epoch:source,seq,atMs,format,discontinuity,width,height} = frame
        const fresh = ()=>!signal.aborted && !closed && now()-atMs<=120 && lastNow>=atMs
        if (pid!==target.pid || win!==target.window || source!==epoch || format!=='bgra8' ||
            discontinuity!==undefined && discontinuity!==false ||
            !Number.isSafeInteger(seq) || seq<0 || lastSeq>=0 && seq!==lastSeq+1 ||
            !Number.isFinite(atMs) || atMs<start || atMs<=lastAt || !fresh() ||
            match && (match.width!==width || match.height!==height) || !active()) return blocked
        const plane = {width,height,pixels:frame.pixels}
        if (!validPlane(plane,16384) || !active()) return blocked
        const owned = {width,height,pixels:new Uint8Array(plane.pixels)}
        const box = locate(owned,patterns,fresh,true)
        if (!box || !aligned(owned,witness.geometry,witness.rect,box)) return blocked
        const bytes = patch(owned,box)
        if (match) {
          const previous = match
          if (box.x!==previous.box.x || box.y!==previous.box.y || box.width!==previous.box.width ||
            box.height!==previous.box.height || !bytes.every((v,k)=>v===previous.bytes[k])) return blocked
        } else {
          if (!opaque(bytes)) return blocked
          match = {box,width,height,bytes}
        }
        if (!active() || !fresh() || i===1 && lastNow-lastAt>120) return blocked
        lastSeq = seq
        lastAt = atMs
      }
      if (!match) return blocked
      if (phase==='check') checked = true
      else {
        const {box,width,height} = match
        const where = '('+box.x+', '+box.y+') '+box.width+'×'+box.height+' / '+width+'×'+height+' px'
        description = approvalLanguage==='zh'
          ? '\n图样 '+JSON.stringify(templateLabel)+' '+where+'，仅对上述按钮执行 AXPress。'
          : '\nVisual match '+JSON.stringify(templateLabel)+' '+where+'. AXPress on the named button only.'
      }
      return snapshot
    } catch {
      // Do not surface private capture errors or substitute a plain press.
      return blocked
    }
  }
  const hooks:VisualHooks = {
    project,
    // Human approval has no frame deadline. The new postapproval sample
    // has a hard deadline through the transport's last dispatch check.
    current:()=>!closed && (!checked || sent || now()-lastAt<=120),
    detail:()=>description,
    sent() { sent = true; release() },
    close() { closed = true; release() },
  }
  return {options,effect,hooks}
}
