export type WindowInfo = Readonly<{window: string, title: string}>
export type Target = WindowInfo & Readonly<{pid: number}>
export type Authorize = (target: Target) => boolean
export type ResultGoal = Readonly<{
  role: 'list' | 'table' | 'text'
  /** An empty label binds only a single anonymous region of this role. */
  label: string
  /** 'appears' requires a nonempty label and an empty value. */
  test: 'filter' | 'contains' | 'equals' | 'selected' | 'appears'
  value: string
}>
export type ButtonIndicator = Readonly<{label: string, checked: boolean}>
export type MenuTarget = Readonly<{scope:'window'|'bar', path:readonly string[]}>
export type MenuItem = MenuTarget & Readonly<{ref:string,label:string,enabled:boolean}>
export type Geometry = Readonly<{width:number,height:number,rects:readonly Readonly<{
  ref:string,x:number,y:number,width:number,height:number
}>[]}>
type Press = Readonly<{
  /** Explicit, closed menu hierarchy. Only the named leaf may be invoked. */
  menu?: MenuTarget
  action: 'press'
  label: string
  /** Require a verified press in this run. Never bypass an already satisfied result. */
  requirePress?: boolean
}>
export type Effect =
  | Readonly<{action:'select', kind:'radio'|'tab', label:string, value?:never, result?:never}>
  | Readonly<{action:'select', kind:'popup', label:string, value:string, result?:never}>
  | Readonly<{action: 'check', label: string, checked: boolean, result?: ResultGoal}>
  | Readonly<{action:'fill', label:string, value:string, mode?:never, result?:ResultGoal}>
  | Readonly<{action:'fill', label:string, value:string, mode:'insert', result:ResultGoal}>
  | Press & Readonly<{expect: ButtonIndicator, expectAll?: never, result?: never}>
  | Press & Readonly<{expectAll: readonly [ButtonIndicator, ButtonIndicator] |
      readonly [ButtonIndicator, ButtonIndicator, ButtonIndicator], expect?: never, result?: never}>
  | Press & Readonly<{result: ResultGoal, expect?: never, expectAll?: never}>

type PixelBox = Readonly<{x:number,y:number,width:number,height:number}>
type CanvasWindow = Readonly<{ref:string,width:number,height:number,foreground:boolean}>

export type Command = Readonly<{id: number, pid: number} & (
  | {op: 'list'}
  | {op:'read', window:string, observeRegions?:true, observeGeometry?:true, observeCanvas?:true,
     menuPath?:readonly string[], menuScope?:MenuTarget['scope']}
  | {op:'validateCanvas', window:string, revision:number, ref:string, frameWidth:number,
     frameHeight:number, box:PixelBox, resultBox:PixelBox, nextCanvas?:true}
  | ({op: 'write', window: string, revision: number, ref: string, regionRefs?: readonly string[]} & (
    | {action: 'check', checked: boolean}
    | {action:'press'|'menu'|'visualPress'}
    | {action:'insert', value:string}
    | {action: 'fill', value: string}
    | {action: 'select', value?: string}
  ))
)>
export interface DesktopTransport {
  /** Privileged, in-order channel. One owner per process instance. */
  request(command: Command, signal: AbortSignal): Promise<unknown>
  close(): void | Promise<void>
}

type Base = Readonly<{label: string, enabled: boolean}>
export type ControlInfo = Base & (
  | Readonly<{role: 'check', checked: boolean}>
  | Readonly<{role: 'button'}>
  | Readonly<{role: 'text', empty: boolean, multiline?: true, canInsert?:true}>
  | Readonly<{role: 'radio' | 'tab', selected: boolean}>
  | Readonly<{role: 'popup', value: string, options: readonly string[]}>
)
export type Inspection = Readonly<{revision: number, panel: boolean, controls: readonly ControlInfo[]}>
export type Control = Base & {ref: string} & (
  | {role: 'check', checked: boolean}
  | {role: 'button'}
  | {role: 'text', value: string, multiline?: true, occupied?: true, canInsert?:true}
  | {role: 'radio' | 'tab', selected: boolean}
  | {role: 'popup', value: string, options: readonly string[]}
)
export type Region = Readonly<{
  ref: string, role: ResultGoal['role'], label: string, items: readonly string[],
  selected: readonly number[], selectionKnown: boolean, complete: boolean
}>
export type RegionInfo = Readonly<Pick<Region,'role'|'label'|'complete'> & {count:number,selectedCount?:number}>
export type RegionInspection = Readonly<{revision:number,panel:boolean,regions:readonly RegionInfo[]}>
export type Projection = {menu?:MenuTarget, geometry?:true, canvas?:true}
export type Snapshot = {revision:number,panel:boolean,controls:Control[],regions?:readonly Region[],
  menu?:MenuItem,geometry?:Geometry,canvas?:CanvasWindow}

const errors = ['stale','permission','invalid','unavailable','inactive','ambiguous','limit','blocked','unknown',
  'busy','closed','timeout','protocol','unverified'] as const
export class DesktopError extends Error {
  readonly code: typeof errors[number]
  constructor(code: typeof errors[number]) {
    super('desktop-' + code)
    this.name = 'DesktopError'
    this.code = code
  }
}
export function requireDesktop(ok: unknown, code: DesktopError['code'] = 'protocol'): asserts ok {
  if (!ok) throw new DesktopError(code)
}
export function plain(value: unknown, max: number): value is string {
  return typeof value === 'string' && value.length <= max && !/[\ud800-\udfff]/u.test(value) &&
    !/[\x00-\x1f\x7f-\x9f\u202a-\u202e\u2066-\u2069]/u.test(value)
}
export function draft(value: unknown): value is string {
  return typeof value === 'string' && value.length <= 1024 && plain(value.replaceAll('\n',''),1024)
}
function record(row: unknown): row is Record<string, unknown> {
  return typeof row === 'object' && row !== null && !Array.isArray(row)
}
export function reply(response: unknown, command: Command) {
  requireDesktop(record(response) && response.id === command.id)
  if (response.ok === false && errors.some(code => code === response.error)) {
    throw new DesktopError(response.error as DesktopError['code'])
  }
  requireDesktop(response.ok === true && !('error' in response))
  return response
}
export function windows(rows: unknown): readonly WindowInfo[] {
  requireDesktop(Array.isArray(rows) && rows.length <= 64)
  const seen = new Set<string>()
  return Object.freeze(rows.map(row => {
    requireDesktop(record(row))
    const {window, title} = row
    requireDesktop(typeof window === 'string' && /^[1-9]\d{0,19}$/.test(window) &&
      !seen.has(window) && plain(title, 512) && title.trim())
    seen.add(window)
    return Object.freeze({window, title})
  }))
}
function parseRegions(raw: unknown, seen: Set<string>): Region[] {
  requireDesktop(Array.isArray(raw) && raw.length <= 64)
  let units = 0
  return Array.from(raw, row => {
    requireDesktop(record(row))
    const {ref,role,label,items,selected,complete,selectionKnown} = row
    requireDesktop(typeof ref === 'string' && /^[\w-]{1,64}$/u.test(ref) && !seen.has(ref) &&
      (role === 'list' || role === 'table' || role === 'text') &&
      plain(label,256) && (label === '' || label.trim()) && typeof complete === 'boolean' &&
      Array.isArray(items) && items.length <= 128 && Array.isArray(selected) && selected.length <= items.length &&
      (selectionKnown === undefined || typeof selectionKnown === 'boolean'))
    requireDesktop((units += label.length) <= 65536)
    seen.add(ref)
    requireDesktop(role !== 'text' || (items.length <= 1 && (!complete || items.length === 1) && !selected.length))
    const values = Array.from(items, item => {
      requireDesktop(plain(item,512) && (units += item.length) <= 65536)
      return item
    })
    const indexes = new Set<number>()
    for (const index of selected) {
      requireDesktop(selectionKnown !== false && Number.isSafeInteger(index) &&
        index >= 0 && index < values.length && !indexes.has(index))
      indexes.add(index)
    }
    return {ref,role,label,complete,items:values,selected:[...indexes].sort((a,b)=>a-b),
      selectionKnown:selectionKnown ?? (indexes.size > 0)}
  })
}
function geometryOf(raw:unknown, controls:Control[]):Geometry {
  requireDesktop(record(raw))
  const {width,height,rects}=raw
  const finite=(v:unknown):v is number=>typeof v==='number' && Number.isFinite(v) && Math.abs(v)<=1_000_000
  requireDesktop(finite(width) && width>0 && finite(height) && height>0 &&
    Array.isArray(rects) && rects.length===controls.length)
  const remaining=new Set(controls.map(row=>row.ref))
  return {width,height,rects:Array.from(rects,r=>{
    requireDesktop(record(r))
    const {ref,x,y,width:w,height:h}=r
    requireDesktop(typeof ref==='string' && remaining.delete(ref) && finite(x) && finite(y) &&
      finite(w) && w>0 && finite(h) && h>0 && x<width && y<height && x+w>0 && y+h>0)
    return {ref,x,y,width:w,height:h}
  })}
}

// The guard belongs to a single empty window projection. It carries no
// authority to click, and is never published by session.inspect().
function canvasOf(raw:unknown):CanvasWindow {
  requireDesktop(record(raw))
  const {ref,width,height,foreground}=raw
  const dimension=(n:unknown):n is number=>typeof n==='number' && Number.isFinite(n) && n>0 && n<=16384
  requireDesktop(typeof ref==='string' && /^[\w-]{1,64}$/u.test(ref) &&
    dimension(width) && dimension(height) && typeof foreground==='boolean')
  return {ref,width,height,foreground}
}

function menuOf(raw:unknown, request:MenuTarget, seen:Set<string>):MenuItem {
  requireDesktop(record(raw))
  const {ref,label,enabled,path,scope}=raw
  requireDesktop(typeof ref==='string' && /^[\w-]{1,64}$/u.test(ref) && !seen.has(ref) &&
    typeof enabled==='boolean' && label===request.path.at(-1) && typeof label==='string' &&
    scope===request.scope && Array.isArray(path) && path.length===request.path.length &&
    request.path.every((v,i)=>v===path[i]))
  return {...request,ref,label,enabled}
}

export function snapshot(data: Record<string, unknown>, last: number, request:Projection={}): Snapshot {
  const {revision, panel, controls} = data
  requireDesktop(typeof revision === 'number' && Number.isSafeInteger(revision) && revision > last &&
    typeof panel === 'boolean' && Array.isArray(controls) && controls.length <= 128)
  const seen = new Set<string>()
  let units = 0
  const rows = Array.from(controls,(row): Control => {
    requireDesktop(record(row))
    const {ref, role, label, enabled, checked, value} = row
    requireDesktop(typeof ref === 'string' && /^[\w-]{1,64}$/.test(ref) && !seen.has(ref) &&
      plain(label, 256) && label.trim() && typeof enabled === 'boolean')
    seen.add(ref)
    if (role === 'check' && typeof checked === 'boolean') return {ref, role, label, enabled, checked}
    if (role === 'button') return {ref, role, label, enabled}
    if (role === 'radio' || role === 'tab') {
      requireDesktop(typeof row.selected === 'boolean')
      return {ref, role, label, enabled, selected:row.selected}
    }
    if (role === 'popup') {
      requireDesktop(plain(value,256) && Array.isArray(row.options) && row.options.length <= 64)
      const options = Array.from(row.options, item => {
        requireDesktop(plain(item,256) && item.trim() && (units += item.length) <= 65536)
        return item
      })
      requireDesktop(new Set(options).size === options.length && (!enabled || options.includes(value)))
      return {ref, role, label, enabled, value, options:Object.freeze(options)}
    }
    requireDesktop(role === 'text' && typeof value === 'string' && value.length <= 1024 &&
      (row.multiline === undefined || row.multiline === true && draft(value)) &&
      (row.occupied === undefined || row.occupied === true && row.multiline === true && value === ''))
    requireDesktop(row.canInsert===undefined || row.canInsert===true && enabled && !row.multiline && value==='')
    return {ref, role, label, enabled, value, ...(row.canInsert ? {canInsert:true} : {}), ...(row.multiline ? {multiline:true} : {}),
      ...(row.occupied ? {occupied:true} : {})}
  })
  const regions = data.regions === undefined ? undefined : parseRegions(data.regions,seen)
  requireDesktop(!panel || !regions?.length)
  const menu = request.menu && !panel && data.menu!=null ? menuOf(data.menu,request.menu,seen) : undefined
  const geometry = request.geometry && !panel && data.geometry!=null ? geometryOf(data.geometry,rows) : undefined
  const canvas = request.canvas && !panel && !rows.length && data.canvas!=null && data.regions==null &&
    data.menu==null && data.geometry==null ? canvasOf(data.canvas) : undefined
  return {revision,panel,controls:rows,regions,menu,geometry,canvas}
}
// Only a successful, fresh post-capture scan can also open the next
// observation. The nested snapshot has no envelope or optional projections.
export function nextCanvas(result:Record<string,unknown>,last:number):Snapshot {
  const exact=(row:Record<string,unknown>,keys:string[])=>Object.keys(row).length===keys.length &&
    keys.every(key=>Object.hasOwn(row,key))
  const {next}=result
  requireDesktop(exact(result,['id','ok','valid','next']) && result.valid===true &&
    record(next) && exact(next,['revision','panel','controls','canvas']) &&
    next.revision===last+1 && record(next.canvas) && exact(next.canvas,['ref','width','height','foreground']))
  const view=snapshot(next,last,{canvas:true})
  requireDesktop(view.canvas)
  return view
}

export function inspectView({revision, panel, controls}: Snapshot): Inspection {
  return Object.freeze({revision, panel, controls: Object.freeze(controls.map((c): ControlInfo => {
    const {role, label, enabled} = c
    if (role === 'text') return Object.freeze({role, label, enabled, empty: c.value === '' && !c.occupied,
      ...(c.multiline ? {multiline:true as const} : {}),...(c.canInsert ? {canInsert:true as const} : {})})
    if (role === 'popup') return Object.freeze({role, label, enabled, value:c.value, options:c.options})
    if (role === 'radio' || role === 'tab') return Object.freeze({role, label, enabled, selected:c.selected})
    if (role === 'check') return Object.freeze({role, label, enabled, checked: c.checked})
    return Object.freeze({role, label, enabled})
  }))})
}
