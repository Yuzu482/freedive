/** Observations of an application, independent of goals, preferences and
 * executable targets. Numbers refer only to a bounded, in-memory registry. */
export type BehaviorControl=Readonly<{
  id:number
  group:number
  role:'button'|'check'|'radio'|'tab'|'toggle'|'option'
  enabled:boolean|null
  checked:boolean|null
  selected:boolean|null
  pressable:boolean
  inPanel:boolean
}>
export type BehaviorState=Readonly<{
  id:number
  coverage:'local'|'complete'
  panel:'none'|'unknown'|'sheet'|'dialog'|'menu'|'popover'
  controls:readonly BehaviorControl[]
}>
export type BehaviorChange=Readonly<{
  control:number
  field:'checked'|'selected'|'enabled'
  from:boolean
  to:boolean
}>
export type BehaviorDelta=Readonly<{
  changes:readonly BehaviorChange[]
  panel?:BehaviorState['panel']
  /** An observation at the read deadline, never a claim about later effects. */
  effect:'change'|'unchanged'|'local-change'|'local-unchanged'
}>
export type BehaviorSample=Readonly<{
  before:number
  target:number
  after:number
  delta:BehaviorDelta
  verified:boolean
  receiptMs:number
  readbackMs:number
  settledMs:number
}>
export type BehaviorPrediction=Readonly<{
  support:number
  outcomes:readonly Readonly<{after:number,delta:BehaviorDelta,count:number,verified:number,probability:number}>[]
  /** One unseen-outcome bucket. Abstain on sparse or contradictory evidence. */
  unknown:number
  consistent:boolean
}>

const fields=['enabled','checked','selected'] as const
/** Both frames must be from the same registry. Only compare aligned facts.
 * A missing row, an unknown bit and a disabled control mean different things. */
export function compareBehavior(before:BehaviorState,after:BehaviorState,target:number):BehaviorDelta|undefined{
  const prior=new Map(before.controls.map(c=>[c.id,c]))
  if(!prior.has(target))return
  let complete=before.coverage==='complete'&&after.coverage==='complete'
  const changes:BehaviorChange[]=[]
  const panel=after.panel!=='unknown'&&before.panel!==after.panel?after.panel:undefined
  let additions=0,matched=false
  for(const c of after.controls){
    const old=prior.get(c.id)
    if(!old){
      // Only a positively identified new layer may introduce new controls.
      if(!panel||!c.inPanel)return
      additions++
      continue
    }
    prior.delete(c.id)
    if(old.role!==c.role||old.inPanel!==c.inPanel||old.group!==c.group)return
    if(c.id===target)matched=true
    for(const field of fields){
      const from=old[field],to=c[field]
      if(from===null||to===null){
        if(from!==to)return
        if(field==='enabled'||field==='checked'&&(c.role==='check'||c.role==='toggle')||
          field==='selected'&&(c.role==='radio'||c.role==='tab'))complete=false
        continue
      }
      if(from!==to)changes.push(Object.freeze({control:c.id,field,from,to}))
    }
    if(c.pressable!==old.pressable&&c.enabled===old.enabled)return
  }
  if(!matched||prior.size||before.panel!=='none'&&before.panel!=='unknown'||
     panel==='none'||panel&&!additions||before.panel==='none'&&after.panel==='unknown')return
  const changed=changes.length>0||!!panel
  if(!changed&&before.id!==after.id)return
  // A partial frame can prove a particular target value at this instant.
  // It cannot prove that an ordinary button left the whole window unchanged.
  if(!changed&&!complete&&!after.controls.some(c=>c.id===target&&c.checked!==null))return
  const effect=complete?(changed?'change':'unchanged'):(changed?'local-change':'local-unchanged')
  return Object.freeze({effect,changes:Object.freeze(changes),...(panel?{panel}:{})})
}

// One table per isolated scope, document and build. A command gets at most
// one vote per state/action per independent session, including after eviction.
export function behaviorTable(){
  const rows=new Map<string,{history:BehaviorSample[],disputed:boolean}>()
  let voters=new WeakMap<object,Set<string>>()
  let committed=0
  const key=(state:number,target:number)=>state+'/'+target
  function predict(state:number,target:number):BehaviorPrediction{
    const row=rows.get(key(state,target)),samples=row?.history??[]
    const groups=new Map<number,{after:number,delta:BehaviorDelta,count:number,verified:number}>()
    for(const sample of samples){
      const {after,delta}=sample
      const group=groups.get(after)??{after,delta,count:0,verified:0}
      group.count++
      if(sample.verified)group.verified++
      groups.set(after,group)
    }
    const support=samples.length
    const outcomes=[...groups.values()].map(g=>Object.freeze({...g,probability:g.count/(support+1)}))
    return Object.freeze({support,outcomes:Object.freeze(outcomes),unknown:1/(support+1),
      consistent:support>=3&&groups.size===1&&!row?.disputed})
  }
  function record(session:object,sample:BehaviorSample){
    const id=key(sample.before,sample.target)
    const seen=voters.get(session)??new Set<string>()
    const row=rows.get(id)??{history:[],disputed:false}
    if(seen.has(id)||seen.size>=256){
      if(row.history.some(p=>p.after!==sample.after))row.disputed=true
      return false
    }
    seen.add(id)
    voters.set(session,seen)
    const history=row.history
    history.push(sample)
    if(history.length>32)history.shift()
    if(!rows.has(id)&&rows.size>=256)rows.delete(rows.keys().next().value!)
    rows.set(id,row)
    committed++
    return true
  }
  return {predict,record,count:()=>committed,clear(){rows.clear();voters=new WeakMap();committed=0}}
}
