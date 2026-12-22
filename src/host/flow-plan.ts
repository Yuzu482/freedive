import type {Destination} from './desktop-task.js'
import type {EarlyCheckboxPolicy} from './early-checkbox.js'
import type {NextObservation} from './next-observer.js'

// A button needs an independently observable postcondition. Only the host
// can specify that contract. Text is always an exact user literal.
type Flag=Readonly<{marker:string,checked:boolean}>
export type FlowRule=Readonly<{label:string} & (
  {kind:'button'} & Flag | {kind:'open',sheet:string} |
  {kind:'close',sheet:string} & Flag | {kind:'draft'}
)>
export type FlowIntent=Exclude<FlowRule,{kind:'draft'}>|Readonly<{kind:'draft',label:string,text:string}>
export type FlowFrame=Readonly<{label:string,x:number,y:number,w:number,h:number}>
export type FlowQuery=Readonly<{
  flowKey:string
  steps:readonly FlowIntent[]
  completed:number
  phase:'before'|'after'|'confirm'|'sample'|'apply'
  frames?:readonly FlowFrame[]
  ref?:string
}>
export type FlowPolicy=Pick<EarlyCheckboxPolicy,'registry'> & {
  /** An application-specific allowlist for reversible local changes only. */
  rules:readonly FlowRule[]
  /** 0 checks disclosure, 1..3 check the actual step. */
  allow:(window:Destination,step:FlowIntent,position:number)=>boolean
  /** Opt in per instruction to a reversible first effect that may remain
   * even if the planner later refuses or fails. Does not grant a write. */
  allowFirst?:(window:Destination,step:FlowIntent,instruction:string)=>boolean
  /** false retains the same validation and sends each action through NEXT. */
  accelerate:boolean
  /** This transport must also authenticate the exact window and recheck
   * native identity immediately before a one-shot apply. */
  check:(window:Destination,q:FlowQuery,signal:AbortSignal)=>Promise<boolean>
  forget:(key:string)=>void
}
type Candidate=Readonly<{role:string,label:string}>
export type FlowPlan=Readonly<{
  choices:readonly FlowIntent[],order:string,steps:readonly FlowIntent[],goal:string
}>

const name=(s:string)=>typeof s==='string' && /^[\p{L}\p{N}][\p{L}\p{N} ._-]{0,63}$/u.test(s) && s===s.trim()
export const roleOf=(step:FlowIntent)=>step.kind==='draft'?'AXTextField':'AXButton'
export const setValue='cua_driver_native__set_value'
export const nativeTool=(step:FlowIntent)=>step.kind==='draft'?setValue:'cua_driver_native__click'
export function validFlowReceipt(tool:string,result:unknown):boolean{
  const body=(result as {structuredContent?:{route?:string,effect?:string,delivery?:{mode?:string}}})?.structuredContent
  return body?.route==='accessibility' && body.delivery?.mode==='background' &&
    (tool===setValue ? body.effect==='confirmed' :
      tool==='cua_driver_native__click' && (body.effect==='confirmed'||body.effect==='unverifiable'))
}

export function flowCandidates(view:NextObservation):Candidate[]{
  // The native NEXT projection can omit an empty AXValue. Keep only a
  // non-executable candidate here. A native pin must later prove exact "".
  return view.elements.flatMap(e=>e.enabled===true && e.label && name(e.label) &&
    (e.role==='AXButton' && e.actions?.includes('AXPress') ||
     e.role==='AXTextField' && !e.subrole && (e.value===undefined || e.value===''))?
      [Object.freeze({role:e.role,label:e.label})]:[])
}
export function planFlow(policy:FlowPolicy,window:Destination,instruction:string,
                         candidates:readonly Candidate[],allowSheet=false):FlowPlan|undefined{
  if(!name(window.title)||instruction.length>900 || !policy.rules.length || policy.rules.length>32)return
  const goal=instruction.trim().replace(/^(?:请帮我|请|帮我)\s*/u,'').replace(/。$/u,'')
  const prefix='在 '+window.title+' 中先'
  if(!goal.startsWith(prefix))return
  const literal=goal.match(/“([^“”"\p{Cc}\p{Cf}\p{Cs}\p{Zl}\p{Zp}]{1,128})”/u)?.[1]
  // NEXT can interpret a scalar literal as a numeric AXValue. Do not
  // authorize a lossy conversion or retry for this exact-text workflow.
  if(literal!==undefined && (!literal.trim() || literal!==literal.normalize('NFC') ||
    /^[+-]?(?:nan|inf(?:inity)?|(?:[0-9]+\.?[0-9]*|\.[0-9]+)(?:e[+-]?[0-9]+)?)$/iu.test(literal.trim())))return
  const choices:FlowIntent[]=[]
  const known=new Set<string>()
  for(const rule of policy.rules){
    if(!rule || !name(rule.label)||known.has(rule.label))return
    const flag=rule.kind==='button'||rule.kind==='close'
    const layer=rule.kind==='open'||rule.kind==='close'
    if(flag!==('marker' in rule) || flag!==('checked' in rule) || layer!==('sheet' in rule) ||
       Object.keys(rule).some(k=>!['kind','label','marker','checked','sheet'].includes(k)))return
    known.add(rule.label)
    if('marker' in rule && (!name(rule.marker)||typeof rule.checked!=='boolean'))return
    if('sheet' in rule && !name(rule.sheet))return
    if(rule.kind==='draft' && !literal)continue
    if(!['button','open','close','draft'].includes(rule.kind))return
    const step:FlowIntent=Object.freeze(rule.kind==='draft'?{...rule,text:literal!}:{...rule})
    const matches=candidates.filter(e=>e.label===step.label)
    if(step.kind==='close'){
      // Conditional vocabulary only. Never mint an ID for a live base-window
      // namesake. The actual sheet and its new child must be proved together.
      if(!allowSheet || matches.length)continue
    }else if(matches.length!==1 || matches[0].role!==roleOf(step))continue
    if(policy.allow(window,step,0)===true)choices.push(step)
  }
  if(choices.length<2||choices.length>9)return
  const command=(t:FlowIntent)=>t.kind==='draft'?'在 '+t.label+' 中输入“'+t.text+'”':
    t.kind==='close'?'点击 '+t.sheet+' 弹层中的 '+t.label:'点击 '+t.label
  // Compare complete phrases, so a literal containing punctuation, a
  // similarly named control, or trailing prose cannot authorize extra steps.
  const suffix=goal.slice(prefix.length)
  const matches:string[]=[]
  function walk(line:string,code:string){
    if(code.length>=2 && line===suffix){matches.push(code);return}
    if(code.length===3||!suffix.startsWith(line))return
    for(const [i,step] of choices.entries()){
      if(!code.includes(String(i+1)))walk(line+(line?'，再':'')+command(step),code+(i+1))
    }
  }
  walk('','')
  if(matches.length!==1)return
  const order=matches[0],steps=Array.from(order,i=>choices[Number(i)-1])
  const drafts=steps.filter(t=>t.kind==='draft')
  if(drafts.length!==(literal===undefined?0:1))return
  const markers=steps.flatMap(t=>'marker' in t?[t.marker]:[])
  if(new Set(markers).size!==markers.length||markers.some(m=>known.has(m)))return
  for(const [i,s] of steps.entries()){
    if(s.kind==='open'){
      const next=steps[i+1]
      if(next?.kind!=='close'||next.sheet!==s.sheet)return
    }
    if(s.kind==='close' && (steps[i-1]?.kind!=='open'||i!==steps.length-1))return
    if(policy.allow(window,s,i+1)!==true)return
  }
  return Object.freeze({choices:Object.freeze(choices),order,steps:Object.freeze(steps),
    goal:literal===undefined?goal:goal.replace('“'+literal+'”','“[本地草稿]”')})
}
