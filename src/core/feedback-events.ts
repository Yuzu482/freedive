import {weighFeedback,type FeedbackPolicy} from './feedback-confidence.js'

/** Only the trusted host may attribute an action to the user. The selection
 * must come from an independent readback, never a requested value. */
export type FeedbackEvent=Readonly<{
  runId:string,scope:string,id:string,group:number
  kind:'correct'|'undo'|'redo'|'reselect'|'settle'|'apply'|'cancel'
  source:'user'|'host'|'agent'|'unknown'
  revision:number,atMs:number,selected:number,cell?:number,verified:boolean
}>
export type FeedbackRef=Pick<FeedbackEvent,'runId'|'scope'|'id'|'group'>
export type FeedbackReader=(ref:FeedbackRef,signal:AbortSignal)=>
  Promise<FeedbackEvent & {kind:'settle',source:'host'}>
export type FeedbackAnchor=Readonly<{
  runId:string,scope:string,id:string,group:number
  revision:number,atMs:number,original:number
  choices:readonly {category:number,cell?:number}[]
}>
type Evidence=ReturnType<typeof weighFeedback>
type Result={kind:'pending',readyAt?:number}|{kind:'ignored'}|{kind:'withdrawn'}|
  {kind:'negative'|'unconfirmed',evidence:Evidence}|
  {kind:'replacement',category:number,cell?:number,explicit:boolean,evidence:Evidence}
export type FeedbackPhase='behavior'|{readStarted:number}

export const feedbackWindowMs=5000
export const feedbackStableMs=250

const binding=['runId','scope','id','group'] as const
const common=[...binding,'revision','atMs'] as const
const eventFields=[...common,'kind','source','selected','verified'] as const
const anchorFields=[...common,'original','choices'] as const
const validId=(s:string)=>typeof s==='string'&&s.length<=256&&!!s.trim()
const integer=(n:number)=>Number.isSafeInteger(n)&&n>=0
const category=(n:number)=>integer(n)&&n>0&&n<=65535
const validCell=(n?:number)=>n===undefined||(integer(n)&&n<60)

// Snapshot data properties. A mutable host object or a getter must not be
// able to change either side of the later confirmation.
function snapshot<T extends object>(value:T,fields:readonly string[],allowCell=false):T|undefined{
  if(!value||typeof value!=='object')return
  const prototype=Object.getPrototypeOf(value)
  if(prototype!==Object.prototype&&prototype!==null)return
  const keys=allowCell&&Object.hasOwn(value,'cell')?[...fields,'cell']:fields
  if(Reflect.ownKeys(value).length!==keys.length)return
  const result=Object.create(null)
  for(const key of keys){
    const field=Object.getOwnPropertyDescriptor(value,key)
    if(!field?.enumerable||!('value' in field))return
    result[key]=field.value
  }
  return result
}

function prepare(input:FeedbackAnchor){
  const a=snapshot(input,anchorFields)
  if(!a||!validId(a.runId)||!validId(a.scope)||!validId(a.id)||!category(a.group)||
     !integer(a.revision)||!integer(a.atMs)||!Array.isArray(a.choices))return
  const count=a.choices.length
  if(!count||count>9||Reflect.ownKeys(a.choices).length!==count+1)return
  const choices=new Map<number,number|undefined>()
  for(let i=0;i<count;i++){
    const choice=snapshot<FeedbackAnchor['choices'][number]>(
      Object.getOwnPropertyDescriptor(a.choices,i)?.value,['category'],true)
    if(!choice||!category(choice.category)||!validCell(choice.cell)||choices.has(choice.category))return
    choices.set(choice.category,choice.cell)
  }
  if(choices.has(a.original))return {...a,choices}
}

/** One feedback window per audited action. No timer can confirm a choice:
 * the host must re-read it after 250 ms of stability, within 5 s of the
 * original readback. Only a single independent correction is explicit. */
export function collectFeedback(anchor:FeedbackAnchor,opened?:number,policy:FeedbackPolicy='adaptive',
  onRejection?:()=>void){
  let base:ReturnType<typeof prepare>
  try{base=prepare(anchor)}catch{base=undefined}
  if(opened!==undefined&&(!integer(opened)||!base||opened<base.atMs))base=undefined
  let last:(FeedbackEvent & {kind:'correct'|'undo'|'reselect'|'apply'})|undefined
  let startedWithUndo=false,undoSettled=false
  // Never replay edits made during terminal approval. That wait still
  // consumes the original five seconds from the device readback.
  let observed=opened??base?.atMs??0,clock=observed,closed=false,reading=false
  function withdraw():Result{
    closed=true
    return {kind:'withdrawn'}
  }
  return (input:FeedbackEvent,now:number,phase?:FeedbackPhase):Result=>{
    if(closed||reading)return {kind:'ignored'}
    let e:FeedbackEvent|undefined
    reading=true
    try{e=snapshot(input,eventFields,true)}catch{return withdraw()}finally{reading=false}
    if(!base||!e)return withdraw()
    if(e.runId!==base.runId||e.scope!==base.scope||e.id!==base.id||e.group!==base.group)
      return {kind:'ignored'}
    if(e.verified!==true||!integer(now)||now<clock||now-base.atMs>feedbackWindowMs||
       !integer(e.atMs)||e.atMs>now||!integer(e.revision)||!validCell(e.cell))return withdraw()
    if(phase==='behavior'&&e.kind==='settle')return withdraw()
    if(typeof phase==='object'&&(e.kind!=='settle'||e.atMs<phase.readStarted))return withdraw()
    clock=now
    const expectedCell=base.choices.get(e.selected)
    if(e.selected===0){
      if(e.cell!==undefined)return withdraw()
    }else if(!base.choices.has(e.selected)||
      (expectedCell!==undefined&&expectedCell!==e.cell))return withdraw()
    // An initially unlocated choice may acquire a position. Once observed,
    // keep that constraint across the entire interaction, including detours.
    if(expectedCell===undefined&&e.cell!==undefined)base.choices.set(e.selected,e.cell)

    if(e.kind==='settle'){
      if(e.source!=='host'||e.atMs<observed)return withdraw()
      observed=e.atMs
      if(!last)return e.revision===base.revision&&e.selected===base.original?{kind:'ignored'}:withdraw()
      if(e.revision!==last.revision||e.selected!==last.selected||e.cell!==last.cell)return withdraw()
      if(undoSettled&&last.kind==='undo')return {kind:'ignored'}
      if(e.atMs-last.atMs<feedbackStableMs)return {kind:'pending'}
      const evidence=weighFeedback(policy,last.kind,last.revision-base.revision,startedWithUndo)
      // Keep the original deadline open for a later Apply. A stable preview
      // has no effect on the stored rule or the location index.
      if(evidence.strength==='unconfirmed')return {kind:'unconfirmed',evidence}
      if(evidence.strength==='negative'){
        undoSettled=true
        closed=policy!=='adaptive'
        return {kind:'negative',evidence}
      }
      closed=true
      return {kind:'replacement',category:last.selected,cell:last.cell,
        explicit:evidence.strength==='direct',evidence}
    }
    if(e.source!=='user'||(e.kind!=='correct'&&e.kind!=='undo'&&e.kind!=='reselect'&&e.kind!=='apply'))return withdraw()
    if(last&&e.revision===last.revision&&e.kind===last.kind&&e.atMs===last.atMs&&
       e.selected===last.selected&&e.cell===last.cell)return {kind:'ignored'}
    if(e.atMs<observed||e.revision!==(last??base).revision+1||last?.kind==='apply'||
       e.selected===base.original||(e.kind!=='undo'&&e.selected===0))return withdraw()
    if(e.kind==='apply'){
      // A second user action consuming the same choice, never a timer, an
      // unrelated Save elsewhere or a second copy of a selection event.
      if(policy!=='adaptive'||last?.kind!=='reselect'||e.atMs<=last.atMs||
         e.selected!==last.selected||e.cell!==last.cell)return withdraw()
    }else if(e.selected===last?.selected)return withdraw()
    observed=e.atMs
    if(!last)startedWithUndo=e.kind==='undo'
    // A repeated trial can look identical to a new preference. On
    // preview-heavy surfaces require independent evidence of rejection.
    if(policy==='conservative'&&!startedWithUndo&&(last||e.kind!=='correct'))return withdraw()
    // A valid rejection can retire provisional advice immediately. Only a
    // subsequent stable host read can supply new evidence or change a vote.
    if(e.kind==='undo'||e.kind==='correct')onRejection?.()
    last={...e,kind:e.kind}
    return {kind:'pending',readyAt:e.atMs+feedbackStableMs}
  }
}
