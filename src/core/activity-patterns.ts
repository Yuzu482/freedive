import {corroborationMs} from './feedback-confidence.js'
import {retentionMs} from './experience-patterns.js'
import {readScope,samePartition,type MemoryScope,type PreferenceContext,type Selection} from './preference-context.js'
import type {SessionToken} from './preference-layers.js'

/** A handle belongs to one real experience session and one five-part scope.
 * Its identity (including the vote) stays in this process. */
declare const brand:unique symbol
export type ActivityLearning=Readonly<{[brand]:true}>
export type ActivityCorrection=Readonly<{source:'user',verified:true,snapshot:string}&(
  {kind:'correct',purpose:number,mode?:number}|{kind:'undo'}
)>
export type CorrectionResult='ignored'|'pending'|'confirmed'|'withdrawn'|'error'
export type Discovery='unseen'|'observed'|'recurring'|'pending'|'disputed'|'confirmed'
export type ActivityCounts=Readonly<{candidates:number,recurring:number,confirmed:number}>
export type PatternInput=Readonly<{
  document:number,mode:number,shape:readonly number[],steps:readonly number[]
}>
type Label=Readonly<{mode:number,purpose:number}>
type Key=MemoryScope&{readonly context:PreferenceContext}
export type ActivityRule=Readonly<{key:Key,shape:readonly number[],steps:readonly number[],lastMs:number}>
type Candidate={
  scope:MemoryScope,input:PatternInput,at:number,visits:Set<symbol>,votes:Set<symbol>,label?:Label,disputed:boolean
}
type Review={label?:Label,defer:boolean,status:Discovery,current:()=>boolean,
  correct:(event:ActivityCorrection,live:()=>boolean)=>CorrectionResult}
type Channel={
  local?:()=>object
  pin:(signal:AbortSignal)=>void
  observe:(input:PatternInput,snapshot:string,live:()=>boolean)=>Review|undefined
  subscribe:(fn:(document?:number)=>void)=>()=>void
}
const channels=new WeakMap<ActivityLearning,Channel>()
// Bind the learned context to the same session that supplied its evidence.
// Numeric context IDs alone may coincide across unrelated memory owners.
const bindings=new WeakMap<AbortSignal,{owner:SessionToken,scope:MemoryScope}>()
export function validActivityBinding(signal:AbortSignal,owner:SessionToken|undefined,scope:MemoryScope){
  const pin=bindings.get(signal)
  return !pin||pin.owner===owner&&samePartition(pin.scope,scope)
}
export function activityChannel(handle:ActivityLearning){
  const channel=channels.get(handle)
  if(!channel)throw RangeError('invalid-activity-learning')
  return channel
}
const capacity=64
// Do not evaluate accessors supplied on a purported user correction.
function correction(raw:ActivityCorrection,snapshot:string){
  if(!raw||typeof raw!=='object'||![null,Object.prototype].includes(Object.getPrototypeOf(raw)))return
  const fields=Object.getOwnPropertyDescriptors(raw)
  const value=(k:string)=>fields[k]?.enumerable&&'value' in fields[k]?fields[k].value:undefined
  if(value('kind')!=='correct'&&value('kind')!=='undo'||value('source')!=='user'||
    value('verified')!==true||value('snapshot')!==snapshot)return
  const count=Reflect.ownKeys(raw).length
  if(value('kind')==='undo')return count===4?{undo:true as const}:undefined
  const mode=value('mode'),purpose=value('purpose')
  if(!custom(purpose)||count!==(mode===undefined?5:6)||mode!==undefined&&!custom(mode)&&!builtin(mode))return
  return {undo:false as const,mode,purpose}
}
const number=(v:number,min:number,max:number)=>Number.isSafeInteger(v)&&v>=min&&v<=max
const custom=(v:number)=>number(v,1000,65535)
const builtin=(v:number)=>number(v,101,104)
const equal=(a:readonly number[],b:readonly number[])=>a.length===b.length&&a.every((v,i)=>v===b[i])
const same=(a:PatternInput,b:PatternInput)=>a.document===b.document&&a.mode===b.mode&&
  equal(a.shape,b.shape)&&equal(a.steps,b.steps)
const labelOf=(key:Key)=>({mode:key.context.mode,purpose:key.context.purpose})
const scopeOf=({profile,workspace,agent,app,layout}:MemoryScope)=>({profile,workspace,agent,app,layout})
const inputOf=(r:ActivityRule):PatternInput=>({document:r.key.context.document,
  mode:builtin(r.key.context.mode)?r.key.context.mode:0,shape:r.shape,steps:r.steps})
const matches=(r:ActivityRule,scope:MemoryScope,input:PatternInput)=>
  samePartition(scopeOf(r.key),scope)&&same(inputOf(r),input)
const projected=(scope:MemoryScope,input:PatternInput,label:Label):Key=>
  ({...scope,context:{document:input.document,mode:label.mode,purpose:label.purpose}})

// Shape is a canonical multiset of sorted sibling groups separated by zero.
// Each step is an independently verified action kind and optional local category.
function distinctControls(shape:readonly number[]){
  const units=shape.filter(v=>v>0&&![5,6].includes(Math.floor(v/65536)))
  return units.every(v=>v%65536!==0)&&new Set(units.map(v=>v%65536)).size>=2
}
function valid(input:PatternInput){
  const {shape,steps}=input
  return number(input.document,1,0x7fffffff)&&(input.mode===0||builtin(input.mode))&&
    Array.isArray(shape)&&shape.length>=2&&shape.length<=80&&shape[0]!==0&&shape.at(-1)!==0&&
    shape.every((v,i)=>v===0?shape[i-1]!==0:number(v,65536,9*65536-1))&&
    shape.filter(v=>v>0&&![5,6].includes(Math.floor(v/65536))).length>=2&&
    Array.isArray(steps)&&steps.length<=6&&steps.every(v=>number(v,65536,9*65536-1)&&v%65536!==0)&&
    (steps.length>0||distinctControls(shape))
}

/** Called only on parsed local JSON, never on a model response. */
export function decodeActivityRules(value:unknown):ActivityRule[]{
  if(!Array.isArray(value)||!value.length||value.length>capacity)throw Error('invalid-activity-rules')
  const rows:ActivityRule[]=[]
  for(const row of value){
    const key=readScope(row.key,true) as Key
    if(!key.context||Object.keys(row).length!==4||!custom(key.context.purpose)||
      !(builtin(key.context.mode)||custom(key.context.mode))||!number(row.lastMs,0,Number.MAX_SAFE_INTEGER)||
      !valid(inputOf(row))||rows.some(r=>matches(r,scopeOf(key),inputOf(row))))throw Error('invalid-activity-rule')
    rows.push({key,shape:row.shape,steps:row.steps,lastMs:row.lastMs})
  }
  return rows
}

export function activityBank(clock:()=>number,transaction:<T>(fn:(now:number)=>T)=>T,
  save:(rows:ActivityRule[])=>void,inSync:()=>boolean,local:boolean){
  let registry={}
  let rows:ActivityRule[]=[],pending:Candidate[]=[],last=0,disposed=false
  // A failed withdrawal is not permission to resume the old suggestion.
  // Keep the persisted row available for a retry, but silence this revision.
  const muted=new WeakSet<ActivityRule>()
  const listeners=new Set<{owner:SessionToken,scope:MemoryScope,fn:(doc?:number)=>void}>()
  // Snapshot IDs are transient deduplication witnesses, never stored on disk.
  const used=new Map<string,number>()
  const staged=new Map<SessionToken,{scope:MemoryScope,input:PatternInput,live:()=>boolean,snapshot:string}>()
  function claim(scope:MemoryScope,snapshot:string,now:number){
    const id=JSON.stringify([scopeOf(scope),snapshot])
    if(used.has(id))return false
    used.set(id,now)
    if(used.size>512)used.delete(used.keys().next().value!)
    return true
  }
  function notify(scope?:MemoryScope,doc?:number,owner?:SessionToken){
    for(const l of [...listeners])if((!owner||owner===l.owner)&&(!scope||samePartition(scope,l.scope)))l.fn(doc)
  }
  function reset(next:ActivityRule[]=[]){
    for(const old of rows)if(muted.has(old)){
      const retained=next.find(r=>r.lastMs===old.lastMs&&samePartition(r.key,old.key)&&
        equal(r.steps,old.steps)&&equal(r.shape,old.shape))
      if(retained)muted.add(retained)
    }
    rows=next
    if(!next.length)registry={}
    staged.clear()
    pending=[]
    notify()
  }
  function expire(now:number){
    if(!Number.isSafeInteger(now)||now<0)throw RangeError('invalid-activity-clock')
    if(now<last){pending=[];staged.clear();notify()}
    last=now
    pending=pending.filter(r=>now>=r.at&&now-r.at<corroborationMs)
  }
  function prune(now:number){
    expire(now)
    const stale=rows.filter(r=>now<r.lastMs||now-r.lastMs>=retentionMs)
    if(!stale.length)return
    const next=rows.filter(r=>!stale.includes(r))
    save(next)
    rows=next
    for(const r of stale)notify(scopeOf(r.key),r.key.context.document)
  }
  function candidate(scope:MemoryScope,input:PatternInput,now:number){
    const found=pending.find(p=>samePartition(p.scope,scope)&&same(p.input,input))
    if(found)return found
    const c:Candidate={scope,input,at:now,visits:new Set(),votes:new Set(),disputed:false}
    pending=[c,...pending].slice(0,capacity)
    return c
  }
  function publish(c:Candidate,now:number){
    const {scope,input,label}=c
    if(!label)return false
    const distinct=new Set([...c.votes,...c.visits])
    if(c.votes.size<2&&(c.disputed||!c.votes.size||distinct.size<3||input.steps.length<2))return false
    const rule={key:projected(scope,input,label),shape:input.shape,steps:input.steps,lastMs:now}
    const next=[rule,...rows.filter(r=>!matches(r,scope,input))]
    const evicted=next.splice(capacity)
    save(next)
    rows=next
    pending=pending.filter(p=>p!==c)
    notify(scope,input.document)
    for(const r of evicted)notify(scopeOf(r.key),r.key.context.document)
    return true
  }
  function review(owner:SessionToken,scope:MemoryScope,data:PatternInput,snapshot:string,
    active:()=>boolean):Review|undefined{
    if(disposed||owner.closed||!valid(data))return
    const now=clock()
    expire(now)
    const input={...data,shape:[...data.shape],steps:[...data.steps]}
    const existing=rows.find(r=>matches(r,scope,input))
    const blocked=!!existing&&muted.has(existing)
    const live=()=>{
      const at=clock()
      return !disposed&&!owner.closed&&at>=now&&(!existing||rows.includes(existing)&&muted.has(existing)===blocked&&at>=existing.lastMs&&
        at-existing.lastMs<retentionMs&&inSync())
    }
    if(!live())return
    const draft=pending.find(c=>samePartition(c.scope,scope)&&same(c.input,input))
    // A longer route replaces its own prefixes. Only the last, still-current
    // observation can become an independent visit at session close.
    // A distinctive stationary workspace can recur, too. Its visits never
    // count toward publication (publish requires two direct corrections).
    if(!existing&&(input.steps.length===0||input.steps.length>=2)){
      staged.set(owner,{scope,input,live:active,snapshot})
      if(staged.size>capacity)staged.delete(staged.keys().next().value!)
    }
    const status=blocked?'disputed':existing?'confirmed':draft?.disputed?'disputed':draft?.label?'pending':
      !draft?'unseen':draft.visits.size>=2?'recurring':'observed'
    const defer=!!existing&&!blocked&&rows.some(r=>r.steps.length>input.steps.length&&
      input.steps.every((step,i)=>step===r.steps[i])&&matches(r,scope,{...input,steps:r.steps}))
    return {label:existing&&!blocked?labelOf(existing.key):undefined,defer,status,current:live,correct(event,current){
      try{
        const evidence=correction(event,snapshot)
        if(!evidence||!live()||!current())return 'ignored'
        const label=evidence.undo?undefined:{mode:evidence.mode??input.mode,purpose:evidence.purpose}
        if(label&&(input.mode?label.mode!==input.mode:!custom(label.mode)))return 'ignored'
        return transaction(now=>{
          if(!live()||!current()||!claim(scope,snapshot,now))return 'ignored'
          if(existing){
            const old=labelOf(existing.key)
            if(!blocked&&label&&old.purpose===label.purpose&&old.mode===label.mode)return 'confirmed'
            const next=rows.filter(r=>r!==existing)
            try{save(next)}catch(error){muted.add(existing);throw error}
            rows=next
          }
          const c=candidate(scope,input,now)
          if(existing||!label||c.label&&(c.label.mode!==label.mode||c.label.purpose!==label.purpose)){
            c.disputed=true
            c.visits.clear()
            c.votes.clear()
            c.at=now
          }
          c.label=label
          if(label)c.votes.add(owner.id)
          if(publish(c,now))return 'confirmed'
          if(existing||!label)notify(scope,input.document)
          return label?'pending':'withdrawn'
        })
      }catch{failed(scope,input);return 'error'}
    }}
  }
  function failed(scope:MemoryScope,input:PatternInput){
    pending=pending.filter(c=>!samePartition(scope,c.scope)||!same(c.input,input))
    notify(scope,input.document)
  }
  function connect(owner:SessionToken,scope:MemoryScope):ActivityLearning{
    const token=Object.freeze({}) as ActivityLearning
    channels.set(token,{
      local:local?()=>registry:undefined,
      pin:signal=>{bindings.set(signal,{owner,scope})},
      observe:(input,snapshot,live)=>review(owner,scope,input,snapshot,live),
      subscribe(fn){
        if(disposed||owner.closed)throw Error('closed-experience-session')
        const entry={owner,scope,fn}
        listeners.add(entry)
        return ()=>{listeners.delete(entry)}
      }
    })
    return token
  }
  function settle(owner:SessionToken){
    const last=staged.get(owner)
    if(!last||!last.live())return
    const {scope,input,snapshot}=last
    try{
      transaction(now=>{
        if(last!==staged.get(owner)||!last.live()||rows.some(r=>matches(r,scope,input))||
          !claim(scope,snapshot,now))return
        const c=candidate(scope,input,now)
        if(c.visits.size<3)c.visits.add(owner.id)
        publish(c,now)
      })
    }catch{failed(scope,input)}
  }
  function close(owner:SessionToken){
    staged.delete(owner)
    notify(undefined,undefined,owner)
    for(const l of listeners)if(l.owner===owner)listeners.delete(l)
  }
  function forget(selected:Selection,base:Selection,context?:PreferenceContext){
    rows=rows.filter(r=>!selected(r.key))
    pending=pending.filter(c=>!base(c.scope)||!!context&&(c.input.document!==context.document||
      !!c.label&&!selected(projected(c.scope,c.input,c.label))))
    for(const l of [...listeners])if(base(l.scope))l.fn(context?.document)
  }
  function inspect(select:Selection):ActivityCounts{
    const candidates=pending.filter(c=>select(c.label?projected(c.scope,c.input,c.label):c.scope))
    return Object.freeze({candidates:candidates.length,recurring:candidates.filter(c=>c.visits.size>=2).length,
      confirmed:rows.filter(r=>!muted.has(r)&&select(r.key)).length})
  }
  function dispose(){disposed=true;used.clear();reset();listeners.clear()}
  return {connect,close,settle,prune,inspect,reset,forget,dispose,rows:()=>rows}
}
