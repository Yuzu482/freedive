import type { DesktopPolicy } from '../host/desktop-task.js'
import { intent } from './intent.js'
import { current, sameTarget, type Lease } from './target.js'

export type Mode='read'|'act'
export type Input={goal:string,mode:Mode}
export const safeText=(value:unknown,limit=800):value is string=>typeof value==='string' &&
  value.length<=limit && !!value.trim() && !/[\p{Cc}\p{Cf}\p{Cs}\p{Zl}\p{Zp}]/u.test(value)

export function input(goal:unknown,mode:unknown):Input|undefined{
  if((mode!=='read'&&mode!=='act')||!safeText(goal))return
  goal=goal.trim()
  if(typeof goal!=='string'||/^(?:\/|(?:stop|replace|status)(?:\s|$))/iu.test(goal))return
  return {goal,mode}
}

// Only the canonical short form is eligible for ordered streaming. Unsupported
// actions may still yield a read-only explanation, but get no write capability.
export function instruction({goal,mode}:Input,title:string){
  if(mode==='read')return '仅观察当前授权窗口，不允许操作。用户问题为「'+goal+'」'
  const request=intent(goal,title)
  const short=(v:string)=>/^[\p{L}\p{N}][\p{L}\p{N}_. -]{0,63}$/u.test(v)
  if(!request)return '本轮仅作只读观察，不要操作或声称完成操作。如需修改，请向用户确认完整的控件名称。用户请求为「'+goal+'」'
  if(request.op==='ensure' && short(title) && request.labels.every(short))
    return (request.checked?'勾选 ':'取消勾选 ')+title+' 的 '+request.labels.join('、')
  return goal
}

type Progress=(message:string)=>void
export function desktopPolicy(lease:Lease,request:Input,signal:AbortSignal,progress:Progress):DesktopPolicy{
  const {target,focus,ticket}=lease
  const live=()=>!signal.aborted && current(lease)
  const allowed=()=>live() && request.mode==='act'
  const action=request.mode==='act'?intent(request.goal,target.title):undefined
  const checkbox=(label:string,checked:boolean)=>action?.op==='pair'?
    action.next.label===label && action.next.checked===checked:action?.op==='ensure' &&
    action.labels.includes(label) && action.checked===checked
  const button=(label:string)=>(action?.op==='click'||action?.op==='pair') && action.label===label
  const draft=(label:string,text:string)=>action?.op==='type' &&
    action.label===label && action.text===text
  return {
    navigation:action?.op==='navigate'?{move:Object.freeze(action.move),verified:()=>{}}:undefined,
    focus,pinned:{window:target,ticket,directField:true,...(action?.op==='pair'?{button:action.label,next:Object.freeze(action.next)}:
      action?.op==='click'?{button:action.label}:{})},
    allowApp:a=>live() && a.pid===target.pid && a.bundle===target.bundle,
    allowWindow:(w,stage)=>sameTarget(target,w) && (stage==='write'?allowed():live()),
    allowPreview:w=>live() && sameTarget(target,w),
    allowSheetButtons:false,
    allow(command,row,w){
      if(!allowed()||!sameTarget(target,w)||!focus.probe)return false
      if(command.op==='ensure')return row.role==='AXCheckBox' && checkbox(row.label,command.checked)
      if(command.op==='click')return row.role==='AXButton' && button(row.label)
      return command.op==='type' && row.role==='AXTextField'
        && draft(row.label,command.text)
    },
    observePendingCheckbox:true,
    streamPlanning:action?.op==='ensure'?{
      mode:'independent',requireExactOrder:true,adaptive:true,waitMs:4500,
      firstRequest:{compactCommand:true,compactContext:true},
      fixedContext:{system:true,tools:true,runtime:true},
      allow:(_,w,t)=>allowed() && sameTarget(target,w) && checkbox(t.label,t.checked),
      allowDraft:(_,w,t)=>allowed() && sameTarget(target,w) && draft(t.label,t.text),
      onEvent:e=>{
        if(e.phase==='launch')progress('双引擎正在核对操作顺序')
        if(e.phase==='ready')progress('计划已生成，正在核对控件')
      }
    }:undefined,
    onReceipt:e=>{
      if(e.phase==='waiting')progress('第 '+e.index+' 步已派发，等待 NEXT 回执')
      if(e.phase==='received')progress('已收到回执，正在重新读取窗口')
    },
    onState:s=>{
      if(s.phase==='observed')progress('已读取窗口，正在分析控件')
      if(action?.op!=='click' && action?.op!=='pair' && s.phase==='progress' && s.progress.at(-1)?.status==='verified')
        progress('已核验 '+s.progress.length+' 步')
    },
  }
}
