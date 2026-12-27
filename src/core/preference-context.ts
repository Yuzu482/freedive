/** Only the trusted host assigns these opaque categories. Document numbers
 * are local registry entries, never filenames, content hashes or AX IDs. */
export type MemoryOwner=Readonly<{profile:number,workspace:number,agent:number}>
export type MemoryScope=MemoryOwner & Readonly<{app:number,layout:number}>
export type PreferenceContext=Readonly<{document:number,mode:number,purpose:number}>
export type Partition=MemoryScope & Readonly<{context?:PreferenceContext}>
export type MemoryFilter=
  | MemoryOwner & Readonly<{app?:number,layout?:number,context?:never}>
  | MemoryScope & Readonly<{context:PreferenceContext}>
export type Binding=Readonly<{runId:string,scope:string}>
export type ContextState=Readonly<{
  /** null means unknown. Do not read or train a fallback partition. */
  key:PreferenceContext|null
  /** Stable until the situation changes, including a switch away and back.
   * This outlives individual observations and the task's terminal audit. */
  invalidated:AbortSignal
}>
export type ContextReader=(binding:Binding)=>ContextState
export type SessionOptions=Readonly<{readContext:ContextReader}>
export type Selection=(key:Partition)=>boolean

const fields=['profile','workspace','agent','app','layout'] as const
const axes=['document','mode','purpose'] as const
const positive=(n:unknown):n is number=>typeof n==='number'&&Number.isInteger(n)&&n>0&&n<=0x7fffffff
function plain(value:object){
  if(!value||typeof value!=='object')return false
  const proto=Object.getPrototypeOf(value)
  return proto===Object.prototype||proto===null
}
function field(value:object,name:string){
  const d=Object.getOwnPropertyDescriptor(value,name)
  return d?.enumerable&&'value' in d?d.value:undefined
}
function numeric<T extends string>(input:object,names:readonly T[],error:string){
  const out={} as Record<T,number>
  for(const name of names){
    const n=field(input,name)
    if(!positive(n))throw RangeError(error)
    out[name]=n
  }
  return Object.freeze(out)
}
function snapshot(input:PreferenceContext):PreferenceContext{
  if(!plain(input)||Reflect.ownKeys(input).length!==axes.length)throw RangeError('invalid-preference-context')
  return numeric(input,axes,'invalid-preference-context')
}
function sameContext(a?:PreferenceContext|null,b?:PreferenceContext|null){
  return a===b||!!a&&!!b&&a.document===b.document&&a.mode===b.mode&&a.purpose===b.purpose
}

/** Full keys compare exactly, including absence of context. Only an explicit
 * management operation can match a family of partitions. */
export function samePartition(a:Partition,b:Partition){
  return a.profile===b.profile&&a.workspace===b.workspace&&a.agent===b.agent&&
    a.app===b.app&&a.layout===b.layout&&sameContext(a.context,b.context)
}
function parse(input:MemoryFilter,partial:boolean,allowContext:boolean){
  if(!plain(input))throw RangeError('invalid-memory-scope')
  const hasContext=allowContext&&Object.hasOwn(input,'context')
  const size=!partial||hasContext||Object.hasOwn(input,'layout')?5:Object.hasOwn(input,'app')?4:3
  if(Reflect.ownKeys(input).length!==size+Number(hasContext))throw RangeError('invalid-memory-scope')
  const owner=numeric(input,fields.slice(0,size),'invalid-memory-scope')
  return hasContext?Object.freeze({...owner,context:snapshot(field(input,'context'))}):owner
}
export function readScope(input:MemoryScope,allowContext=false):Partition{
  return parse(input,false,allowContext)
}
export function selectPartitions(filter:MemoryFilter):Selection{
  const b:MemoryFilter=parse(filter,true,true)
  if(b.context)return a=>samePartition(a,b)
  return a=>a.profile===b.profile&&a.agent===b.agent&&a.workspace===b.workspace&&
    (b.app===undefined||a.app===b.app)&&(b.layout===undefined||a.layout===b.layout)
}

export function contextReader(options?:SessionOptions):ContextReader|undefined{
  if(options===undefined)return
  const reader=plain(options)&&Reflect.ownKeys(options).length===1&&field(options,'readContext')
  if(typeof reader!=='function')throw RangeError('invalid-context-reader')
  return reader
}

/** One source per independently changing surface. Feed it from local host
 * events. A bad update must not leave the previous document active. */
export function createPreferenceContext(initial:PreferenceContext|null=null){
  let epoch=new AbortController()
  const state=(key:PreferenceContext|null):ContextState=>Object.freeze({key,invalidated:epoch.signal})
  let view=state(initial===null?null:snapshot(initial))
  function replace(key:PreferenceContext|null){
    const old=epoch
    epoch=new AbortController()
    view=state(key)
    old.abort()
  }
  return Object.freeze({
    readContext:()=>view,
    watchContext:()=>epoch.signal,
    update(value:PreferenceContext|null){
      let key:PreferenceContext|null
      try{key=value===null?null:snapshot(value)}
      catch(error){replace(null);throw error}
      if(sameContext(key,view.key))return false
      replace(key)
      return true
    },
    /** Invalidate even if the host is about to reuse the same numeric IDs. */
    invalidate:()=>replace(null)
  })
}

/** Resolve only a cheap, synchronous host snapshot. Compare with the pinned
 * values at each boundary. An observed mismatch permanently retires this run. */
export function bindContext(read:ContextReader,binding:Binding){
  function readState(state:ContextState){
    if(!plain(state)||Reflect.ownKeys(state).length!==2)throw RangeError('invalid-context-state')
    const key=field(state,'key'),signal=field(state,'invalidated')
    if(!(signal instanceof AbortSignal))throw RangeError('invalid-context-signal')
    return {key:key===null?null:snapshot(key),signal}
  }
  const initial=read(binding)
  const {key,signal}=readState(initial)
  const stable=Object.isFrozen(initial)&&Object.isFrozen(field(initial,'key'))
  let valid=true
  function current(){
    if(!valid||signal.aborted)return false
    try{
      const state=read(binding)
      if(stable&&state===initial)return !signal.aborted
      const latest=readState(state)
      valid=signal===latest.signal&&!signal.aborted&&sameContext(key,latest.key)
    }catch{valid=false}
    return valid
  }
  return {key,signal,current}
}
export type ContextBinding=ReturnType<typeof bindContext>
