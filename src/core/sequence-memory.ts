import {retentionMs} from './experience-patterns.js'

/** One continuation per exact task prefix. Values are host-assigned numeric
 * categories, never candidate indexes, operation arguments or UI tokens.
 * next=0 is evidence of completion, not a request to finish the task. */
export type SequenceStat=Readonly<{
  intent:number,prefix:readonly number[],next:number,support:number,lastMs:number,group?:number
}>

const limit=64,steps=10
const category=(n:unknown):n is number=>typeof n==='number'&&Number.isInteger(n)&&n>0&&n<=65535
const timestamp=(n:unknown)=>typeof n==='number'&&Number.isSafeInteger(n)&&n>=0
const key=(intent:number,prefix:readonly number[],group?:number)=>intent+'/'+prefix.join(',')+
  (group===undefined?'':'/'+group)

// Require dense, plain arrays with no extra fields. Check descriptors before
// reading values, including when a host passes in-memory objects directly.
function list<T>(value:unknown,max:number,valid:(v:unknown)=>v is T):value is readonly T[]{
  if(!Array.isArray(value)||Object.getPrototypeOf(value)!==Array.prototype||
     value.length>max||Reflect.ownKeys(value).length!==value.length+1)return false
  for(let i=0;i<value.length;i++){
    const d=Object.getOwnPropertyDescriptor(value,i)
    if(!d?.enumerable||!('value' in d)||!valid(d.value))return false
  }
  return true
}
function row(value:unknown):value is SequenceStat{
  if(!value||typeof value!=='object')return false
  const prototype=Object.getPrototypeOf(value)
  const group=Object.getOwnPropertyDescriptor(value,'group')
  if((prototype!==Object.prototype&&prototype!==null)||Reflect.ownKeys(value).length!==(group?6:5))return false
  if(group&&(!group.enumerable||!('value' in group)||!category(group.value)))return false
  for(const name of ['intent','prefix','next','support','lastMs']){
    const d=Object.getOwnPropertyDescriptor(value,name)
    if(!d?.enumerable||!('value' in d))return false
  }
  const {intent,prefix,next,support,lastMs}=value as SequenceStat
  return (!group||support===2&&next!==0)&&category(intent)&&list(prefix,steps,category)&&
    (next===0?prefix.length>0:category(next)&&prefix.length<steps)&&
    Number.isInteger(support)&&support>=0&&support<=2&&timestamp(lastMs)
}

export function validSequences(value:unknown):value is readonly SequenceStat[]{
  if(!list(value,limit,row))return false
  const keys=new Set(value.map(r=>key(r.intent,r.prefix,r.group)))
  return keys.size===value.length
}

function history(previous:readonly SequenceStat[],now:number){
  if(!timestamp(now)||!validSequences(previous))return
  const table=new Map<string,SequenceStat>()
  for(const r of previous){
    if(r.lastMs>now)return
    if(now-r.lastMs<retentionMs)table.set(key(r.intent,r.prefix,r.group),r)
  }
  return table
}

/** Submit a complete verified task once, following its final audit. Prefix
 * length distinguishes repeated actions. A new rule needs two matching tasks.
 * After a conflict, the first contrary observation cancels support and two
 * further matches are required before a hint can be shown again. An explicit
 * new default starts at one only on the verified, one-based preference step.
 * It still needs an independent second success. */
export function recordSequence(previous:readonly SequenceStat[],intent:number,
  actions:readonly number[],now:number,preferenceStep?:number,pendingAge=retentionMs):SequenceStat[]{
  const table=history(previous,now)
  if(!table||!category(intent)||!list(actions,steps,category)||!actions.length)
    throw RangeError('invalid-sequence')
  if(preferenceStep!==undefined&&(!Number.isInteger(preferenceStep)||preferenceStep<1||preferenceStep>actions.length))
    throw RangeError('invalid-preference-step')
  const result:SequenceStat[]=[]
  for(let i=0;i<=actions.length;i++){
    const prefix=actions.slice(0,i),id=key(intent,prefix),old=table.get(id)
    const next=i===actions.length?0:actions[i]
    const stale=old&&old.next!==0&&old.support<2&&now-old.lastMs>=pendingAge
    const support=old?.next===next&&!stale?Math.min(2,old.support+1):!old||stale||preferenceStep===i+1?1:0
    result.push({intent,prefix,next,support,lastMs:now})
    table.delete(id)
  }
  for(const r of table.values())result.push({...r,prefix:[...r.prefix]})
  return result.sort((a,b)=>b.lastMs-a.lastMs).slice(0,limit)
}

/** Amend only the final decision of an already committed task. Count the
 * human choice against the pre-task rule: otherwise each replay of the old
 * automation would cancel the preceding correction. Preserve the verified
 * earlier steps, but don't infer task completion after a manual choice. */
export function amendSequence(before:readonly SequenceStat[],saved:readonly SequenceStat[],
  intent:number,path:readonly number[],now:number,replacement?:{category:number,explicit:boolean},
  pendingAge=retentionMs){
  const prefix=path.slice(0,-1),decision=key(intent,prefix),stop=key(intent,path)
  const previous=history(before,now)
  if(!previous||!path.length||!list(path,steps,category)||!category(intent)||
     (replacement&&!category(replacement.category)))throw RangeError('invalid-feedback-sequence')
  const old=previous.get(decision),terminal=previous.get(stop)
  const rows=saved.filter(row=>{
    const k=key(row.intent,row.prefix,row.group)
    return k!==decision&&k!==stop
  })
  if(terminal)rows.push(terminal)
  if(replacement){
    const next=replacement.category
    const matching=old?.next===next&&(old.support===2||now-old.lastMs<pendingAge)
    const support=matching?Math.min(2,old.support+1):replacement.explicit?1:0
    rows.unshift({intent,prefix,next,support,lastMs:now})
  }else if(old&&old.next!==path.at(-1)){
    // Undoing B says nothing about an unrelated, previously learned A.
    rows.push(old)
  }
  return rows.sort((a,b)=>b.lastMs-a.lastMs).slice(0,limit)
}

/** Independent sessions corroborated one decision. Never give credit to
 * earlier actions or infer a stop marker from the user's replacement. */
export function confirmDecision(previous:readonly SequenceStat[],intent:number,
  prefix:readonly number[],next:number,group:number,now:number):SequenceStat[]{
  const table=history(previous,now)
  if(!table||!category(intent)||!list(prefix,steps-1,category)||!category(next)||!category(group))
    throw RangeError('invalid-confirmed-decision')
  table.delete(key(intent,prefix))
  table.delete(key(intent,prefix,group))
  return [{intent,prefix:[...prefix],next,group,support:2,lastMs:now},...table.values()].slice(0,limit)
}

/** Validate one immutable generation once. Keep only confirmed continuations
 * and their timestamps. A clock change still takes effect on the next lookup. */
export function sequenceIndex(previous:readonly SequenceStat[]){
  const ready=new Map<string,{next:number,lastMs:number}>()
  const stages=new Map<number,{next:number,paths:number,oldest:number}>()
  const stage=(intent:number,depth:number)=>intent*(steps+1)+depth
  let newest=0
  if(validSequences(previous)){
    for(const {intent,prefix,next,support,lastMs,group} of previous){
      newest=Math.max(newest,lastMs)
      // Group-specific preferences require live group validation in the
      // host adapter. Never fall back to them as generic sequence hints.
      if(group===undefined&&support===2&&next!==0)ready.set(key(intent,prefix),{next,lastMs})
    }
    // Before a named target appears, only a shared intermediate step can
    // still be useful. Every retained path at that depth must agree, and
    // each must also have a confirmed continuation beyond this step.
    for(const {intent,prefix,next,support,lastMs,group} of previous){
      if(group!==undefined||!prefix.length)continue
      const at=stage(intent,prefix.length)
      const entry=stages.get(at)??{next,paths:0,oldest:lastMs}
      const later=next&&ready.get(key(intent,[...prefix,next]))
      if(support!==2||!later||entry.next!==next)entry.next=0
      else entry.oldest=Math.min(entry.oldest,lastMs,later.lastMs)
      entry.paths++
      stages.set(at,entry)
    }
  }
  // Never match a shorter suffix, invent an operation or turn a stop into a choice.
  return (intent:number,prefix:readonly number[],ids:readonly (number|undefined)[],now:number,
    sharedOnly=false):number|undefined=>{
    if(!ready.size||!timestamp(now)||now<newest||!category(intent)||!list(prefix,steps,category)||
       !list(ids,9,(id):id is number|undefined=>id===undefined||category(id)))return
    const rule=ready.get(key(intent,prefix))
    if(!rule||now-rule.lastMs>=retentionMs)return
    if(sharedOnly){
      const common=stages.get(stage(intent,prefix.length))
      if(!common||common.paths<2||common.next!==rule.next||now-common.oldest>=retentionMs)return
    }
    const seen=new Set<number>()
    let choice:number|undefined
    for(let i=0;i<ids.length;i++){
      const id=ids[i]
      if(id===undefined)continue
      if(seen.has(id))return
      seen.add(id)
      if(id===rule.next)choice=i
    }
    return choice
  }
}
