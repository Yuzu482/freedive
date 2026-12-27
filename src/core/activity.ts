/** A host projects its current, complete control tree onto these facts.
 * Labels are control names, never document text, input values or instructions. */
export type ActivityControl=Readonly<{
  kind:'selector'|'button'|'field'|'option'|'editor'
  label?:string
  selected?:boolean
  tab?:boolean
  group?:number
  panel?:boolean
}>
export type ActivityMode='edit'|'preview'|'review'|'present'
export type Navigation='print'|'export'|'render'
export type ActivityPurpose=Navigation|'editing'|'reading'|'commenting'|'presenting'|'find'|'replace'
export type ActivityReason='selected-mode'|'partial-search'|'panel'|'workspace'|'navigation'|'insufficient'|
  'conflict'|'obscured'|'incomplete'|'pending'|'lost'|'expired'
export type Activity=Readonly<{
  mode:ActivityMode|null
  purpose:ActivityPurpose|null
  reason:ActivityReason
}>

// Reserved local categories. Keep them stable across dictionary changes.
export const activityModes=Object.freeze({edit:101,preview:102,review:103,present:104})
export const activityPurposes=Object.freeze({
  editing:201,reading:202,commenting:203,presenting:204,find:205,replace:206,
  print:207,export:208,render:209
})

function name(value?:string){
  if(!value||value.length>80||/[\p{C}\p{Zl}\p{Zp}]/u.test(value))return ''
  return value.normalize('NFKC').trim().toLowerCase().replace(/\s+/gu,' ').replace(/(?:\.{3}|:)$/u,'').trim()
}
const modes=new Map<string,ActivityMode>([
  ['edit','edit'],['editing','edit'],['edit mode','edit'],['编辑','edit'],['编辑模式','edit'],
  ['preview','preview'],['preview mode','preview'],['预览','preview'],['预览模式','preview'],
  ['review','review'],['审阅','review'],['审阅模式','review'],
  ['present','present'],['slideshow','present'],['演示','present'],['放映','present']
])
const navigation=new Map<string,Navigation>([
  ['print','print'],['打印','print'],['export','export'],['导出','export'],['export as','export'],['导出为','export'],
  ['render','render'],['渲染','render'],['render image','render'],['渲染图像','render']
])
export function navigationOf(label?:string){return navigation.get(name(label))}
export function unknownActivity(reason:ActivityReason):Activity{
  return Object.freeze({mode:null,purpose:null,reason})
}

const findFields=['find','查找','search','搜索']
const replaceFields=['replace','replace with','替换','替换为']
const findButtons=['find next','查找下一个','查找下一处','下一处']
const replaceButtons=['replace','replace all','替换','全部替换']

/** The optional navigation must be bound to this panel by the host.
 * A button by itself only describes an available command. Never infer the
 * user's ultimate goal from it. Conflicting evidence vetoes the whole match. */
export function recognizeActivity(controls:readonly ActivityControl[],panel:boolean,prior?:Navigation):Activity{
  const selected=new Set<ActivityMode>(),buttons=new Set<string>(),fields=new Set<string>(),options=new Set<string>()
  const tabGroups=new Map<number,Set<ActivityMode>>()
  const searchGroups=new Map<number|undefined,Set<string>>()
  let selectedTab:number|undefined,tabCount=0
  const commands=new Set<Navigation>()
  let editor=false
  for(const c of controls){
    if(c.kind==='selector'&&!c.panel){
      const mode=modes.get(name(c.label))
      if(mode&&c.tab&&c.group!==undefined){
        const peers=tabGroups.get(c.group)??new Set<ActivityMode>()
        tabGroups.set(c.group,peers.add(mode))
      }
      if(mode&&c.selected){
        selected.add(mode)
        if(c.tab){selectedTab=c.group;tabCount++}
      }
    }
    if(!!c.panel!==panel)continue
    if(c.kind==='editor'){editor=true;continue}
    const label=name(c.label)
    if(!label)continue
    if(c.kind==='button'){
      buttons.add(label)
      const command=navigation.get(label)
      if(command)commands.add(command)
    }
    if(c.kind==='field')fields.add(label)
    const feature=c.kind==='field'?(findFields.includes(label)?'input':replaceFields.includes(label)?'replacement':null):
      c.kind==='button'?(findButtons.includes(label)?'find':replaceButtons.includes(label)?'replace':null):null
    if(feature){
      const group=searchGroups.get(c.group)??new Set<string>()
      searchGroups.set(c.group,group.add(feature))
    }
    if(c.kind==='option')options.add(label)
  }
  const conflict=()=>unknownActivity('conflict')
  if(selected.size>1||tabCount>1)return conflict()
  // A lone tab called "Edit" might be the name of a document.
  if(tabCount&&(selectedTab===undefined||(tabGroups.get(selectedTab)?.size??0)<2))selected.clear()
  const mode=selected.values().next().value??null
  const answer=(purpose:ActivityPurpose|null,reason:ActivityReason):Activity=>Object.freeze({mode,purpose,reason})
  const has=(set:Set<string>,...names:string[])=>names.some(n=>set.has(n))
  const search=has(fields,...findFields)
  const replace=has(fields,...replaceFields)
  let locating:'find'|'replace'|undefined
  for(const group of searchGroups.values()){
    if(!group.has('input'))continue
    const action=group.has('replacement')?'replace':'find'
    if(!group.has(action))continue
    if(locating)return conflict()
    locating=action
  }
  if(!locating&&search&&has(buttons,...findButtons,...replaceButtons))return conflict()
  if(panel){
    const printer=has(options,'printer','打印机')||has(fields,'copies','份数','打印份数')
    const format=has(options,'format','file format','格式','文件格式','输出格式','output format')
    const renderer=has(options,'render engine','渲染引擎')||has(fields,'samples','采样数')
    if(commands.size>1||printer&&(format||renderer)||locating&&(printer||format||renderer||commands.size||prior))
      return conflict()
    if(locating)return answer(locating,'panel')
    const command=commands.values().next().value
    if(command&&prior&&prior!==command)return conflict()
    if(command==='print'&&printer||command==='export'&&format&&!renderer||command==='render'&&renderer)
      return answer(command,'panel')
    // The same generic save panel can follow either Export or Render.
    // Without a verified transition there is no reliable way to choose.
    if(prior&&commands.size===0&&format&&!renderer&&!search&&!replace&&
      has(buttons,'save','保存','ok','确定')&&(prior==='export'||prior==='render'))
      return answer(prior,'navigation')
    return answer(null,'insufficient')
  }
  if(locating)return answer(locating,'workspace')
  if(replace||has(fields,'find','查找'))return answer(null,'partial-search')
  if(mode==='edit'&&editor)return answer('editing','workspace')
  if(mode==='preview'&&has(options,'zoom','缩放','缩放比例'))return answer('reading','workspace')
  if(mode==='review'&&has(buttons,'new comment','添加批注','新建批注'))return answer('commenting','workspace')
  if(mode==='present'&&has(buttons,'end show','end slideshow','结束放映'))return answer('presenting','workspace')
  return answer(null,mode?'selected-mode':'insufficient')
}
