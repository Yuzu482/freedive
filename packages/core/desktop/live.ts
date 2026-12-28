import {DesktopError, inspectView, requireDesktop, type ControlInfo, type Snapshot} from './protocol.js'

export type DesktopContextControl =
  | Exclude<ControlInfo,{role:'popup'}>
  | Readonly<{role:'popup', label:string, enabled:boolean, optionCount:number}>

export type DesktopContext = Readonly<{
  revision:number
  panel:boolean
  /** True for an initial observation or a change including private state. */
  changed:boolean
  controls:readonly DesktopContextControl[]
}>

export type LiveContextOptions = Readonly<{
  /** Read interval during a provider or human wait, 25–5000 ms. Default 150 ms. */
  intervalMs?:number
  /** Local display only. Includes visible names, no drafts or device handles. */
  onContext?:(context:DesktopContext)=>void
  /** Install a window-specific wakeup for one observation. Notifications
   * carry no evidence. Always read through the existing authorized session. */
  subscribe?:(notify:()=>void)=>()=>void
}>

function ordered<T extends {ref:string}>(rows?:readonly T[]) {
  return rows && [...rows].sort((a,b)=>a.ref<b.ref ? -1 : a.ref>b.ref ? 1 : 0)
}

// The driver decoder constructs each row in a fixed schema. Compare complete
// local values and identities, including the approved proof projections.
// Enumeration order is incidental. Order inside a list or popup is meaningful.
function comparison(view:Snapshot) {
  const {panel,controls,regions,menu,geometry,canvas}=view
  return JSON.stringify([panel,ordered(controls),ordered(regions),menu,canvas,
    geometry && [geometry.width,geometry.height,ordered(geometry.rects)]])
}

function project(view:Snapshot,changed:boolean):DesktopContext {
  const controls=view.panel ? [] : inspectView(view).controls.map((row):DesktopContextControl=>{
    if (row.role!=='popup') return row
    const {role,label,enabled}=row
    return Object.freeze({role,label,enabled,optionCount:row.options.length})
  })
  return Object.freeze({revision:view.revision,panel:view.panel,changed,controls:Object.freeze(controls)})
}

/** One instance per host. No independent transport, permissions or write lease. */
export function createLiveContext(options:LiveContextOptions) {
  requireDesktop(options && typeof options==='object' && !Array.isArray(options),'invalid')
  const {intervalMs=150,onContext,subscribe}=options
  requireDesktop(Number.isInteger(intervalMs) && intervalMs>=25 && intervalMs<=5000 &&
    (onContext===undefined || typeof onContext==='function') &&
    (subscribe===undefined || typeof subscribe==='function'),'invalid')

  let last:string|undefined
  function observe(view:Snapshot) {
    const next=comparison(view)
    const changed=last!==next
    last=next
    if (onContext) {
      try { void Promise.resolve(onContext(project(view,changed))).catch(()=>{}) }
      catch { /* Display only. */ }
    }
  }

  // Both providers and the human share one reader for this observation.
  // A checkpoint joins any notification already admitted. The final one
  // shuts off all reads before independent preflight creates a write lease.
  function watch(signal:AbortSignal, read:()=>Promise<Snapshot>, invalidate:()=>void) {
    const baseline=last
    let watching=true, dirty=false
    let idle:Promise<void>|undefined, wake:()=>void
    let timer:ReturnType<typeof setTimeout>|undefined
    let unsubscribe:(()=>void)|undefined
    function close() {
      if (!watching) return
      watching=false
      clearTimeout(timer)
      signal.removeEventListener('abort',close)
      if (idle) wake()
      idle=undefined
      try { unsubscribe?.() } catch { /* Ignore notifications after retirement. */ }
    }
    function stale() {
      if (!watching) return
      close()
      invalidate()
    }
    function notify() {
      if (!watching) return
      if (idle) { dirty=true; return }
      clearTimeout(timer)
      idle=new Promise<void>(resolve=>{wake=resolve})
      queueMicrotask(refresh)
    }
    async function refresh() {
      if (!watching) return
      dirty=false
      try {
        const next=await read()
        if (!watching) return
        observe(next)
      } catch { stale(); return }
      if (!watching) return
      if (last!==baseline) { stale(); return }
      if (dirty) { timer=setTimeout(refresh,25); return }
      wake()
      idle=undefined
      timer=setTimeout(notify,intervalMs)
    }
    signal.throwIfAborted()
    if (baseline===undefined) stale()
    if (watching && subscribe) {
      try {
        unsubscribe=subscribe(notify)
        requireDesktop(typeof unsubscribe==='function','invalid')
      } catch { stale() }
    }
    if (signal.aborted) close()
    if (watching) {
      signal.addEventListener('abort',close,{once:true})
      if (!idle) timer=setTimeout(notify,intervalMs)
    }
    return async (final=false)=>{
      while (idle) await idle
      if (!watching || signal.aborted) throw new DesktopError('stale')
      if (final) close()
    }
  }

  return {observe,watch,clear(){last=undefined}}
}
