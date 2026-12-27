/** Numeric, host-defined semantic categories. The host partitions the history
 * by owner and surface and submits one batch per successfully audited task. */
export type ActionKey=Readonly<{intent:number,action:number}>
export type ActionStat=Readonly<{intent:number,action:number,successes:number,lastMs:number}>

const limit=48,retentionMs=14*24*60*60*1000
const category=(n:unknown)=>typeof n==='number'&&Number.isInteger(n)&&n>=1&&n<=65535
const timestamp=(n:unknown)=>typeof n==='number'&&Number.isSafeInteger(n)&&n>=0
const pair=(intent:number,action:number)=>intent*65536+action

// Only accept the exact data fields, including when called on values that
// have not gone through JSON serialization. Do not evaluate getters.
function field(value:object,name:string):unknown{
  const d=Object.getOwnPropertyDescriptor(value,name)
  return d?.enumerable&&'value' in d?d.value:undefined
}

function valid(value:unknown,stat:boolean){
  if(!value||typeof value!=='object')return false
  const prototype=Object.getPrototypeOf(value)
  if((prototype!==Object.prototype&&prototype!==null)||Reflect.ownKeys(value).length!==(stat?4:2)||
     !category(field(value,'intent'))||!category(field(value,'action')))return false
  if(!stat)return true
  const count=field(value,'successes')
  return typeof count==='number'&&Number.isInteger(count)&&count>=1&&count<=255&&
    timestamp(field(value,'lastMs'))
}

export function validActionKey(value:unknown):value is ActionKey{return valid(value,false)}
export function validActionStat(value:unknown):value is ActionStat{return valid(value,true)}

function history(previous:readonly ActionStat[],nowMs:number){
  if(!timestamp(nowMs)||!Array.isArray(previous)||previous.length>limit)return
  const table=new Map<number,ActionStat>()
  for(const row of previous){
    if(!validActionStat(row)||row.lastMs>nowMs)return
    const id=pair(row.intent,row.action)
    if(table.has(id))return
    table.set(id,row)
  }
  for(const [id,row] of table)if(nowMs-row.lastMs>=retentionMs)table.delete(id)
  return table
}

/** Count a pair once per batch. Most recently verified pairs take priority
 * under capacity pressure. Never carry a caller-owned object into storage. */
export function recordActions(previous:readonly ActionStat[],verified:readonly ActionKey[],nowMs:number):ActionStat[]{
  const table=history(previous,nowMs)
  if(!table||!Array.isArray(verified))throw RangeError('invalid-action-history')
  const updated=new Map<number,ActionStat>()
  for(let i=verified.length-1;i>=0;i--){
    const key=verified[i]
    if(!validActionKey(key))throw RangeError('invalid-action-key')
    if(updated.size>=limit)continue
    const {intent,action}=key,id=pair(intent,action)
    if(updated.has(id))continue
    const successes=Math.min(255,1+(table.get(id)?.successes??0))
    updated.set(id,{intent,action,successes,lastMs:nowMs})
    table.delete(id)
  }
  const result=Array.from(updated.values())
  for(const {intent,action,successes,lastMs} of table.values())result.push({intent,action,successes,lastMs})
  return result.sort((a,b)=>b.lastMs-a.lastMs).slice(0,limit)
}

/** A hint indexes the current observation only. Require a unique winner
 * across distinct candidate categories and at least two verified tasks. */
export function suggestAction(previous:readonly ActionStat[],intent:number,
  candidates:readonly (number|undefined)[],nowMs:number):number|undefined{
  if(!category(intent)||!Array.isArray(candidates)||!candidates.length||candidates.length>9)return
  const table=history(previous,nowMs)
  if(!table)return
  const seen=new Set<number>()
  let best=1,winner:number|undefined
  for(let i=0;i<candidates.length;i++){
    const id=candidates[i]
    if(id===undefined)continue
    if(!category(id)||seen.has(id))return
    seen.add(id)
    const count=table.get(pair(intent,id))?.successes??0
    if(count>best){best=count;winner=i}
    else if(count===best)winner=undefined
  }
  return winner
}
