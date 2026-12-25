import type { TaskState } from '../../src/host/dynamic-task.ts'
import type { filterTask } from '../../src/host/task-filter.ts'

export interface Box { readonly x:number; readonly y:number; readonly w:number; readonly h:number }
export type Shape='text'|'icon'|'panel'|'surface'
interface Subject extends Box { priority:number; shape:Shape; protected:boolean }
export interface Focus {
  readonly scope:string
  readonly revision:number
  readonly width:number
  readonly height:number
  readonly subjects:readonly Readonly<Subject>[]
  readonly omitted:boolean
  readonly text:boolean
  readonly icon:boolean
  readonly panel:boolean
  readonly surface:boolean
  readonly motion:boolean
  readonly collection:boolean
  readonly resize:boolean
}
type Filter=Pick<ReturnType<typeof filterTask>,'candidates'|'local'|'protectedRows'|'baseline'>
export interface Task {
  scope:string
  revision:number
  query:string
  width:number
  height:number
  state?:Pick<TaskState,'revision'|'remaining'|'phase'>
  // Explicitly map top-left window coordinates to the captured image.
  // Never infer this transform from a frame or a display pixel ratio.
  controls?:{scope:string; revision:number; viewport:Box; rows:Filter}
}

export const area=(r:Box)=>r.w*r.h
export const intersection=(a:Box,b:Box)=>Math.max(0,Math.min(a.x+a.w,b.x+b.w)-Math.max(a.x,b.x))*
  Math.max(0,Math.min(a.y+a.h,b.y+b.h)-Math.max(a.y,b.y))
export const iou=(a:Box,b:Box)=>{const n=intersection(a,b);return n/(area(a)+area(b)-n)}
const valid=(r:Box)=>[r.x,r.y,r.w,r.h,r.x+r.w,r.y+r.h].every(Number.isFinite) && r.w>0 && r.h>0

function project(r:Box,v:Box,w:number,h:number):Box|undefined {
  if(!valid(r)||!intersection(r,v)) return
  const x=Math.max(0,Math.floor((r.x-v.x)*w/v.w)),y=Math.max(0,Math.floor((r.y-v.y)*h/v.h))
  const right=Math.min(w,Math.ceil((r.x+r.w-v.x)*w/v.w))
  const bottom=Math.min(h,Math.ceil((r.y+r.h-v.y)*h/v.h))
  const box={x,y,w:right-x,h:bottom-y}
  if(valid(box)) return box
}

// Compile once per observation revision. Never retain query strings, AX
// labels, values, element references, tool arguments or action tokens.
export function focus(task:Task):Focus {
  const {scope,revision,width,height,state,controls}=task
  if(!scope || !Number.isSafeInteger(revision) || revision<0 ||
    !Number.isSafeInteger(width)||width<1||width>1280||!Number.isSafeInteger(height)||height<1||height>960)
    throw RangeError('Invalid observation domain')
  if(state && (state.revision!==revision||state.phase==='changed'||state.phase==='rejected'))
    throw Error('Task state invalidated')
  const q=task.query.normalize('NFKC').toLowerCase()
    .split(/[,。;]|(?=不要|别点|禁止|不得|do not |don't )/u)
    .filter(part=>!/^(不要|别点|禁止|不得|do not |don't )/.test(part.trim())).join(' ')
  const remaining=state?.remaining??[]
  const subjects:Subject[]=[]
  let omitted=false
  if(controls) {
    const {rows,viewport}=controls
    if(controls.scope!==scope || rows.baseline.scope!==scope || controls.revision!==revision || !valid(viewport))
      throw Error('Mismatched control coordinates')
    const seen=new Set()
    for(const list of [rows.protectedRows,rows.candidates,rows.local]) for(const item of list) {
      if(seen.has(item)||item.inactiveMenu) continue
      seen.add(item)
      const e=item.element
      if(!e.frame || /password|secure/i.test(e.role+' '+(e.subrole??''))) continue
      const box=project(e.frame,viewport,width,height)
      if(!box) continue
      if(subjects.length>=24) { omitted=true;break }
      const protect=list===rows.protectedRows
      const priority=protect?4:remaining.some(r=>r.label===e.label)?3:list===rows.candidates?2:1
      const shape:Shape=/CheckBox|Radio|Toggle|Image/.test(e.role)?'icon':
        item.layer||item.overlayHint||/Menu|Popover|Dialog|Sheet/.test(e.role)?'panel':
        /Text|Search|Cell|Row/.test(e.role)?'text':'surface'
      subjects.push(Object.freeze({...box,priority,shape,protected:protect}))
    }
  }
  const has=(op:string)=>remaining.some(r=>r.op===op)
  return Object.freeze({scope,revision,width,height,subjects:Object.freeze(subjects),omitted,
    text:has('type')||/文字|文本|编辑|输入|添加|查找|选中|匹配|搜索|清单|条目|列表|text|type|find|search|list/.test(q),
    icon:has('ensure')||/勾选|图标|开关|设置项|选项|单选|切换|toggle|check|icon|radio/.test(q),
    panel:/弹窗|对话框|弹层|菜单|面板|提示|展开|menu|panel|popup|dialog|tooltip/.test(q),
    surface:has('click')||/按钮|按下|调整|卡片|筛选|列表|添加|点击|button|press|click|resize|filter/.test(q),
    collection:/列表|卡片|网格|清单|瀑布流|图库|相册|图集|cards?|gallery|grid|list/.test(q),
    resize:/调整|大小|缩放|拖动|布局|resize|scale|layout|drag/.test(q),
    motion:/滚动|视图|平移|旋转|scroll|rotate|pan\b/.test(q)})
}

export function affinity(lens:Focus,r:Box,shape:Shape) {
  let weight=0,protect=false
  for(const s of lens.subjects) {
    // A broad panel at a checkbox location is not the glyph itself.
    // New panels can still qualify through the independent alert path.
    if(!s.protected && s.shape==='icon' && shape==='panel') continue
    const n=intersection(r,s)
    if(n<0.25*Math.min(area(r),area(s))) continue
    if(s.protected) protect=true
    weight=Math.max(weight,s.priority*(0.7+1.6*n/Math.max(area(r),area(s)))+(shape===s.shape?2:0))
  }
  return {weight,protect}
}
