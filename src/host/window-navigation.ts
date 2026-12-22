import {buildControlBase,type AxElement} from './control-base.js'
import {filterTask} from './task-filter.js'
import {validObservation,type NextObservation} from './next-observer.js'
import {validFlowReceipt} from './flow-plan.js'

export const wheel='cua_driver_native__scroll',chord='cua_driver_native__hotkey'
export type Move=
  |{kind:'open-menu'|'open-dialog'|'menu-item',label:string,expect:string}
  |{kind:'dismiss',label:string}
  |{kind:'scroll',label:string,direction:'up'|'down',amount:number}
  |{kind:'shortcut',label:string,keys:'Cmd+F'|'Cmd+Shift+F',expect:string,windowOnly?:true}
export const toolFor=(move:Move)=>move.kind==='scroll'?wheel:move.kind==='shortcut'?chord:'cua_driver_native__click'
export function moveReceipt(name:string,value:unknown){
  if(name!==wheel&&name!==chord)return validFlowReceipt(name,value)
  const body=(value as {structuredContent?:{route?:string,delivery?:{mode?:string},path?:string,verified?:boolean,effect?:string}})?.structuredContent
  if(!body||body.effect!=='unverifiable'||body.verified===true)return false
  if(body.route!==undefined||body.delivery!==undefined)
    return body.route==='synthetic_events'&&body.delivery?.mode==='background'&&body.path===undefined
  return body.path===(name===wheel?'cgevent':'key_events')&&body.verified===false
}
export function description(m:Move){
  const label=JSON.stringify(m.label)
  if(m.kind==='scroll')return '在 '+label+' 向'+(m.direction==='down'?'下':'上')+'滚动 '+m.amount+' 格'
  if(m.kind==='dismiss')return '点击弹窗内的 '+label+' 并核验弹窗消失'
  const verb=m.kind==='shortcut'?(m.windowOnly?'在唯一窗口按 '+m.keys+'，核对标记 '+label:'在 '+label+' 按 '+m.keys):
    (m.kind==='open-menu'?'打开菜单 ':m.kind==='menu-item'?'选择菜单项 ':'打开弹窗 ')+label
  return verb+'，核验出现 '+JSON.stringify(m.expect)
}
function view(raw:unknown){
  if(!validObservation(raw)||!raw.elements.length||raw.elements.length>3000)return
  const {ranked}=buildControlBase(raw)
  const {baseline}=filterTask({ranked,scope:'navigation',tree:raw.tree_markdown},'')
  if(baseline.warnings.length)return
  const elements=raw.elements
  const nodes=new Map(elements.map(e=>[e.element_index,e]))
  const layers=raw.elements.filter(e=>['AXMenu','AXSheet','AXDialog','AXPopover'].includes(e.role))
  const one=(label:string)=>{
    const rows=ranked.filter(r=>r.element.label===label)
    if(rows.length===1&&!rows[0].inactiveMenu&&!/Secure|Password/i.test(rows[0].element.subrole??''))return rows[0].element
  }
  function inside(row:AxElement,parent:AxElement){
    let next=row.parent_index
    for(let i=0;i<32&&next!==undefined;i++){
      if(next===parent.element_index)return true
      next=nodes.get(next)?.parent_index
    }
    return false
  }
  function position(row:AxElement){
    const bars=elements.filter(e=>e.role==='AXScrollBar'&&inside(e,row))
    if(bars.length!==1||!bars[0].value?.trim())return
    const n=Number(bars[0].value)
    if(Number.isFinite(n)&&n>=0&&n<=1)return n
  }
  // NEXT 0.28 can omit unnumbered containers from elements. Only a
  // corroborated, uniquely numbered child can use the textual hierarchy.
  const lines=raw.tree_markdown.split('\n')
  const groups=lines.filter(s=>/^ *- (?:\[\d+\] )?AX(?:Menu|Sheet|Dialog|Popover)(?: |$)/u.test(s))
  function member(row:AxElement,menu:boolean){
    if(layers.length)return layers.length===1&&inside(row,layers[0])&&
      (menu?layers[0].role==='AXMenu':layer(layers[0]))&&groups.length<=1
    if(groups.length!==1||!row.label)return false
    const root=groups[0],depth=root.indexOf('-')
    if(menu?!/^ *- AXMenu(?: |$)/u.test(root):!/^ *- AX(?:Sheet|Dialog|Popover)(?: |$)/u.test(root))return false
    const marker='- ['+row.element_index+'] '
    const matches=lines.filter(s=>s.trimStart().startsWith(marker))
    if(matches.length!==1)return false
    const line=matches[0],prefix=marker+row.role+' '+JSON.stringify(row.label)
    if(line.trimStart()!==prefix&&!line.trimStart().startsWith(prefix+' ['))return false
    const a=lines.indexOf(root),b=lines.indexOf(line)
    return b>a&&lines.slice(a+1,b+1).every(s=>s.indexOf('-')>depth)
  }
  return {raw,layers,one,member,position,blocked:!!baseline.overlays.length||groups.length>0}
}
// Planning-only view for blocked previews. No tokens, content, coordinates or values.
export function navigationView(raw:unknown,allowed:(label:string)=>boolean){
  const v=view(raw)
  if(!v)return
  const rows=v.raw.elements.flatMap(row=>{
    if(!row.label||!allowed(row.label)||!['AXButton','AXMenuButton','AXPopUpButton','AXMenuItem','AXTextField','AXCheckBox'].includes(row.role)
      ||row.enabled!==true||v.one(row.label)!==row)return []
    const group=v.member(row,true)?'菜单':v.member(row,false)?'弹窗':'窗口'
    return v.blocked&&group==='窗口'?[]:[[group,row.role,row.label]]
  })
  if(!rows.length||rows.length>48)return
  return JSON.stringify(rows)
}
const layer=(e:AxElement)=>['AXSheet','AXDialog','AXPopover'].includes(e.role)
function anchor(e:AxElement){
  const f=e.frame
  return f&&[f.x,f.y,f.w,f.h].every(Number.isFinite)&&f.w>0&&f.h>0?f:undefined
}
function shifted(a:AxElement,b:AxElement){
  const x=anchor(a),y=anchor(b)
  return x&&y&&a.role===b.role&&x.x===y.x&&x.w===y.w&&x.h===y.h?y.y-x.y:undefined
}
function sameWindow(a:NextObservation,b:NextObservation){
  return a.pid===b.pid&&a.window_id===b.window_id&&a.snapshot_id!==b.snapshot_id
}
// All parameters except the opaque authorized window key come from the local
// request. Native element tokens never enter the model plan or the event summary.
export function prepareMove(m:Move,raw:unknown){
  const v=view(raw)
  if(!v)return
  const row=v.one(m.label)
  if(!row||row.enabled!==true||!('element_token' in row)||typeof row.element_token!=='string'||!row.element_token)return
  if(m.kind==='menu-item'||m.kind==='dismiss'){
    if(!v.member(row,m.kind==='menu-item')||row.role!==(m.kind==='menu-item'?'AXMenuItem':'AXButton'))return
  }else if(v.layers.length||v.blocked)return
  if('expect' in m&&v.raw.elements.some(e=>e.label===m.expect))return
  if(m.kind==='open-dialog'&&row.role!=='AXButton')return
  if(m.kind==='open-menu'&&!['AXMenuButton','AXPopUpButton','AXButton'].includes(row.role))return
  if(m.kind==='shortcut'&&(!['Cmd+F','Cmd+Shift+F'].includes(m.keys)||!(m.windowOnly?row.role==='AXButton':['AXTextField','AXTextArea','AXList','AXTable'].includes(row.role))))return
  const pos=m.kind==='scroll'?v.position(row):undefined
  if(m.kind==='scroll'){
    if((row.role==='AXButton'?!anchor(row):!['AXScrollArea','AXList','AXTable'].includes(row.role)||pos===undefined)||
       !Number.isInteger(m.amount)||m.amount<1||m.amount>5||!['up','down'].includes(m.direction)||
       (pos!==undefined&&(m.direction==='down'?pos>=1:pos<=0)))return
  }else if(m.kind!=='shortcut'&&!row.actions?.includes('AXPress'))return
  const args={pid:v.raw.pid,window_id:v.raw.window_id,...(m.kind==='shortcut'&&m.windowOnly?{}:{element_token:row.element_token}),delivery_mode:'background',
    ...(m.kind==='scroll'?{direction:m.direction,amount:m.amount}:m.kind==='shortcut'?{keys:m.keys.toLowerCase().split('+')}:{})}
  return {role:row.role,request:{name:toolFor(m),args},verify(raw:unknown){
    const after=view(raw)
    if(!after||!sameWindow(v.raw,after.raw))return false
    if(m.kind==='dismiss')return !after.layers.length&&!after.blocked&&!after.raw.elements.some(e=>e.label===m.label)
    if(m.kind==='scroll'){
      const area=after.one(m.label)
      if(!area||area.role!==row.role||after.blocked||after.layers.length)return false
      if(row.role==='AXButton'){
        const dy=shifted(row,area)
        if(!dy||(m.direction==='down'?dy>=0:dy<=0))return false
        // An indexed child can survive when NEXT flattens the scroll area.
        // Require a second moving landmark and a stationary control.
        const deltas=v.raw.elements.flatMap(e=>{
          if(!e.label||e===row||v.one(e.label)!==e)return []
          const next=after.one(e.label)
          return next?[shifted(e,next)]:[]
        })
        return deltas.includes(dy)&&deltas.includes(0)
      }
      if(pos===undefined||
         JSON.stringify(area.frame)!==JSON.stringify(row.frame))return false
      const n=after.position(area)
      return n!==undefined&&(m.direction==='down'?n>pos:n<pos)
    }
    const next=after.one(m.expect)
    if(!next||next.enabled!==true)return false
    const [parent]=after.layers
    if(m.kind==='open-menu'||m.kind==='open-dialog')return after.member(next,m.kind==='open-menu')&&
      next.role===(m.kind==='open-menu'?'AXMenuItem':'AXButton')
    return !after.blocked&&!parent&&(m.kind==='shortcut'?['AXTextField','AXSearchField'].includes(next.role):
      ['AXButton','AXTextField','AXCheckBox'].includes(next.role))
  }}
}
