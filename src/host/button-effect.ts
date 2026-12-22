import type {AxElement} from './control-base.js'
import type {FilterBaseline} from './task-filter.js'
import {validObservation} from './next-observer.js'
import {fingerprints} from './checkbox-tracking.js'

export type ButtonNext=Readonly<{label:string,checked:boolean}>
export type ButtonTarget=Readonly<{label:string,title:string,followup?:boolean,next?:ButtonNext}>
export type ButtonChange='button-state'|'linked-state'|'overlay'|'content'
export type ButtonEffect=ButtonChange|
  'unchanged'|'unrelated'|'ambiguous'|'warning'|'incomplete'|'receipt'|'unstable'

export function confirmedButton(effect?:ButtonEffect):effect is ButtonChange{
  return effect==='button-state'||effect==='linked-state'||effect==='overlay'||effect==='content'
}

const modal=/^AX(?:Sheet|Popover|Dialog)$/
const stateRole=/^AX(?:CheckBox|Switch|RadioButton|ToggleButton)$/
const contentRole=/^AX(?:StaticText|Heading|Group)$/
const warning=/失败|出错|错误|无法|未能|警告|需要确认|是否继续|权限不足|拒绝访问|重试|确认操作|\b(?:failed|error|denied|warning|unable to|retry|are you sure|confirmation required)\b/iu
const clean=(s:string)=>!!s && s.length<=120 && !/[\p{C}\p{Zl}\p{Zp}]/u.test(s)
const frame=(e:AxElement)=>{
  const f=e.frame
  if(f&&[f.x,f.y,f.w,f.h].every(Number.isFinite)&&f.w>0&&f.h>0)return [f.x,f.y,f.w,f.h]
}
const key=(e:AxElement)=>JSON.stringify([e.role,e.label])
const bit=(s?:string)=>s==='0'||s==='false'?false:s==='1'||s==='true'?true:undefined
function state(e:AxElement){
  const value=bit(e.value)
  if(e.value!==undefined && value===undefined || value!==undefined && e.selected!==undefined && e.selected!==value)return
  return value??e.selected
}

// Exact bilingual relations only. No substring similarity, model inference or
// re-use of an element index across reads. A relation confers no write access.
function names(label:string){
  const stem=label.replace(/^(?:(?:show|open|expand|view) +|(?:显示|展开|打开|查看) *)/iu,'')
  const titles=new Set([label,stem].filter(clean))
  const marker=(s:string)=>[...titles].some(t=>s.startsWith(t)&&
    /^(?: (?:active|enabled|selected|visible|expanded|open)| ?(?:已启用|已激活|已选中|已展开|已显示|已开启))$/iu.test(s.slice(t.length)))
  const detail=(s:string)=>[...titles].some(t=>s.startsWith(t)&&
    /^(?: (?:options|settings|details|properties|tools)| ?(?:选项|设置|详情|属性|工具))$/iu.test(s.slice(t.length)))
  return {titles,marker,detail}
}

type Signal={shape:string,parent:string,name:string,role:string,state?:boolean,source:'selected'|'value'|'both',value:string}
type Sample={
  scope:string,ids:ReturnType<typeof fingerprints>,button:Signal,markers:Signal[],
  box?:{key:string,shape:string,checked:boolean,parent:string}
  controls:Map<string,string>,layer:boolean,children:Set<string>,heading:boolean,details:Set<string>,
  warning:boolean,ambiguous:boolean
}

// Real NEXT 0.28.0 may flatten an unnumbered AXSheet into the window and
// omit static text from elements. Require exact depth, number, role and name
// of an actual pressable child as corroboration. Text alone is never proof.
function projection(tree:string,rows:Map<number,AxElement>,titles:Set<string>){
  const overlays:string[]=[],children=new Set<number>(),numbered=new Set<number>(),matched=new Set<number>()
  let depth:number|undefined,heading=false,ambiguous=false
  for(const line of tree.split('\n')){
    const match=/^( *)- (?:\[(\d+)\] )?(AX\w+)(.*)$/u.exec(line)
    if(!match||match[1].length%2){depth=undefined;continue}
    const d=match[1].length/2,role=match[3],text=match[4].trim()
    if(depth!==undefined && d<=depth)depth=undefined
    if(modal.test(role)){
      overlays.push([...titles].some(t=>text==='('+t+')'||text===JSON.stringify(t))?role:'other')
      depth=d
    }
    if(/^AX(?:StaticText|Heading)$/.test(role)&&[...titles].some(t=>
      text==='= '+JSON.stringify(t)||text===JSON.stringify(t)))heading=true
    if(!match[2])continue
    const i=Number(match[2]),e=rows.get(i)
    if(numbered.has(i))ambiguous=true
    numbered.add(i)
    if(!e||role!==e.role||!('depth' in e)||e.depth!==d||!e.label)continue
    const title=JSON.stringify(e.label)
    if(text===title||text.startsWith(title+' [')){
      matched.add(i)
      if(depth!==undefined)children.add(i)
    }
  }
  return {overlays,children,matched,heading,ambiguous}
}

// Keep only a bounded, local semantic summary between preflight and readback.
// The SDK can set elements_complete=false even with all numbered rows present.
export function buttonSample(raw:unknown,target:ButtonTarget,baseline?:FilterBaseline):Sample|undefined{
  if(!validObservation(raw)||!('window_title' in raw)||raw.window_title!==target.title||
     !clean(target.label)||raw.elements.length>512||raw.tree_markdown.length>262144)return
  const counts=raw as {element_count?:number,returned_element_count?:number,total_element_count?:number,
    elements_complete?:boolean,truncated?:boolean}
  const size=raw.elements.length
  if(counts.truncated||[counts.element_count,counts.returned_element_count,counts.total_element_count]
    .some(n=>n!==undefined&&n!==size)||counts.elements_complete===false&&
    (counts.total_element_count!==size||counts.returned_element_count!==size))return
  const byId=new Map(raw.elements.map(e=>[e.element_index,e]))
  const {titles,marker,detail}=names(target.label)
  const tree=projection(raw.tree_markdown,byId,titles)
  const layers=raw.elements.filter(e=>modal.test(e.role))
  const panel=layers.length===1?layers[0]:undefined
  let ambiguous=tree.ambiguous||layers.length>1||tree.overlays.length>1
  const controls=new Map<string,string>(),markers:Signal[]=[]
  let button:Signal|undefined,box:Sample['box']
  const children=new Set<string>(),details=new Set<string>()
  const structuredHeading=raw.elements.some(e=>contentRole.test(e.role)&&titles.has(e.label??e.value??''))
  const heading=tree.heading||structuredHeading
  const layer=!!(layers.length||tree.overlays.length||baseline?.overlays.length)
  const danger=!!baseline?.warnings.length||warning.test(raw.tree_markdown)||
    raw.elements.some(e=>e.role==='AXAlert'||warning.test(e.label??'')||warning.test(e.value??''))
  for(const e of raw.elements){
    const name=e.label??''
    const anchor=e.role==='AXButton'&&name===target.label
    const indicator=stateRole.test(e.role)&&marker(name)
    if(!anchor&&!indicator&&!e.actions?.includes('AXPress')&&
       !stateRole.test(e.role)&&!/^AX(?:Button|TextField|TextArea|ComboBox|Link|Tab)$/.test(e.role))continue
    const path:string[]=[]
    let p=e.parent_index,inside=false
    while(p!==undefined){
      const parent=byId.get(p)
      if(!parent||path.length>=32)return
      if(parent===panel)inside=true
      path.push(key(parent))
      p=parent.parent_index
    }
    const parent=JSON.stringify(path),rect=frame(e)
    const shape=JSON.stringify([key(e),e.subrole,parent,rect,e.enabled,e.actions])
    const value=JSON.stringify([e.selected,e.value])
    const pressable=e.enabled===true&&e.actions?.includes('AXPress')&&rect&&
      'element_token' in e&&typeof e.element_token==='string'&&!!e.element_token
    if(target.next && name===target.next.label){
      if(box||anchor||indicator||e.role!=='AXCheckBox'||!pressable||
         (e.value!=='1'&&e.value!=='0')||state(e)===undefined)return
      box={key:key(e),shape:JSON.stringify([shape,e.selected!==undefined]),checked:e.value==='1',parent}
    }
    if(anchor||indicator){
      const signal:Signal={shape,parent,name,role:e.role,state:state(e),value,
        source:e.value===undefined?'selected':e.selected===undefined?'value':'both'}
      if(!rect||e.enabled!==true||anchor&&!pressable)ambiguous=true
      if(anchor){if(button)ambiguous=true;button=signal}
      else markers.push(signal)
      continue
    }
    if(controls.has(key(e)))ambiguous=true
    const interactive=pressable&&e.role==='AXButton'&&clean(name)
    if(interactive&&detail(name)&&(structuredHeading||tree.matched.has(e.element_index)))details.add(key(e))
    if(interactive&&(inside||!layers.length&&tree.children.has(e.element_index)))children.add(key(e))
    controls.set(key(e),JSON.stringify([shape,value]))
  }
  if(!button)return
  if(panel&&(!titles.has(panel.label??'')||tree.overlays.some(role=>role!==panel.role)))children.clear()
  if(!panel&&(tree.overlays.length!==1||tree.overlays[0]==='other'))children.clear()
  return {scope:JSON.stringify([raw.pid,raw.window_id,raw.window_title]),ids:fingerprints(raw),
    button,markers,controls,box,layer,children,heading,details,warning:danger,ambiguous}
}

// No references, tokens or free-form data from unrelated elements enter the
// optional native probe. Its precondition is derived from the same NEXT sample
// as the final verdict. A missing/unsupported state cannot arm a state change.
export type ButtonPlan=Readonly<{
  titles:readonly string[]
  content:boolean
  direct?:boolean
  next?:ButtonNext
  marker?:{label:string,checked:boolean}
}>
export type PendingButton={plan:ButtonPlan,observed?:ButtonChange,invalidated?:boolean,
  // Any admission consumes the slot, even if the user refuses or the channel fails.
  local?:'claimed'|'sent'|'confirmed'|'stopped'}
export function prepareButtonPair(sample:Sample|undefined,next:ButtonNext):PendingButton|undefined{
  const early=pendingButton(sample)
  if(!early||!sample?.box||sample.box.parent!==sample.button.parent||
     sample.box.checked===next.checked||sample.box.key!==JSON.stringify(['AXCheckBox',next.label]))return
  return {plan:{...early.plan,next:Object.freeze({...next})}}
}

// Permit exactly one known checkbox delta after a proven second write.
// All original peers, button anchors, snapshot freshness and warnings still
// go through the ordinary comparison. Never mask an unsolicited update.
export function pairEffect(a:Sample|undefined,b:Sample|undefined,second:boolean):ButtonEffect{
  const old=a?.box,now=b?.box
  if(!a||!b||!old||!now||old.key!==now.key||old.shape!==now.shape||
     (old.checked!==now.checked)!==second)return 'unstable'
  if(a.button.state!==b.button.state&&a.markers[0]?.state!==b.markers[0]?.state)return 'ambiguous'
  const controls=new Map(b.controls)
  if(second)controls.set(old.key,a.controls.get(old.key)!)
  const effect=buttonEffect(a,{...b,controls})
  return effect==='overlay'||effect==='content'?'ambiguous':effect
}

export function pendingButton(sample:Sample|undefined):PendingButton|undefined{
  if(!sample||sample.warning||sample.ambiguous||sample.layer||sample.markers.length>1)return
  const {button,markers:[mark]}=sample
  if(mark&&(mark.role!=='AXCheckBox'||mark.parent!==button.parent||
    mark.state===undefined||!clean(mark.name)))return
  const {titles}=names(button.name)
  return {plan:{titles:[...titles],content:!sample.heading&&!sample.details.size,
    ...(button.state!==undefined?{direct:button.state}:{}),
    ...(mark&&mark.state!==undefined?{marker:{label:mark.name,checked:mark.state}}:{})}}
}

export function reconcileButton(early:PendingButton|undefined,effect:ButtonEffect):ButtonEffect{
  // A contradictory positive must not release verified progress. Preserve
  // precise failures such as warnings or invalid receipt metadata.
  return early?.observed && confirmedButton(effect) && (early.invalidated||early.observed!==effect)?
    'unstable':effect
}

export function buttonEffect(a:Sample|undefined,b:Sample|undefined):ButtonEffect{
  if(!a||!b||a.scope!==b.scope)return 'incomplete'
  const seen=new Set(a.ids.tokens)
  if(a.ids.snapshot===b.ids.snapshot||b.ids.tokens.some(t=>seen.has(t)))return 'unstable'
  if(a.warning||b.warning)return 'warning'
  if(a.layer||a.ambiguous||b.ambiguous||a.button.shape!==b.button.shape||
     a.markers.length!==b.markers.length||a.markers.length>1)return 'ambiguous'
  const old=a.markers[0],next=b.markers[0]
  if(old&&old.shape!==next.shape)return 'ambiguous'
  for(const [key,value] of a.controls)if(b.controls.get(key)!==value)return 'unrelated'
  const changed=(x:Signal,y:Signal)=>x.source===y.source&&x.state!==undefined&&
    y.state!==undefined&&x.state!==y.state
  const added=[...b.controls.keys()].filter(key=>!a.controls.has(key))
  const direct=changed(a.button,b.button),paired=old&&changed(old,next)
  // An already present control moving into the subtree, or a newly reported
  // child elsewhere in the window, cannot stand in for the expected delta.
  if(b.layer)return added.length&&added.every(key=>b.children.has(key))&&!direct&&!paired?'overlay':'ambiguous'
  if(added.length)return !a.heading&&!a.details.size&&b.heading&&added.every(key=>b.details.has(key))&&
    !direct&&!paired?'content':'unrelated'
  if((!direct&&a.button.value!==b.button.value)||(!paired&&old?.value!==next?.value))return 'ambiguous'
  if(direct&&paired&&b.button.state!==next.state)return 'ambiguous'
  if(direct)return 'button-state'
  if(paired&&next.parent===b.button.parent)return 'linked-state'
  return a.heading===b.heading?'unchanged':'unrelated'
}

// No polling and no second write. Only a change of this pinned window's
// revision may release one additional NEXT read. A notification is not proof.
export async function waitForButtonChange(source:import('./focus.js').FocusSource,
  current:()=>boolean,signal:AbortSignal){
  if(!source.subscribe||signal.aborted)return false
  let stop:(()=>void)|undefined,timeout:ReturnType<typeof setTimeout>|undefined
  let cancel=()=>{}
  try{
    return await new Promise<boolean>(resolve=>{
      cancel=()=>resolve(false)
      const check=()=>{
        try{if(!current())resolve(true)}catch{resolve(false)}
      }
      signal.addEventListener('abort',cancel,{once:true})
      timeout=setTimeout(cancel,200)
      stop=source.subscribe!(check)
      check()
    })
  }catch{return false}
  finally{
    clearTimeout(timeout)
    signal.removeEventListener('abort',cancel)
    stop?.()
  }
}
