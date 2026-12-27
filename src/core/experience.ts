import {activityBank,decodeActivityRules,validActivityBinding,type ActivityCounts,type ActivityLearning,type ActivityRule} from './activity-patterns.js'
import {recordActions,suggestAction,validActionStat,type ActionStat} from './action-memory.js'
import {amendSequence,confirmDecision,recordSequence,sequenceIndex,validSequences,type SequenceStat} from './sequence-memory.js'
import {preferenceLayers,type Endorsement,type SessionToken} from './preference-layers.js'
import {collectFeedback,feedbackWindowMs,type FeedbackAnchor,type FeedbackEvent,
  type FeedbackPhase,type FeedbackReader,type FeedbackRef} from './feedback-events.js'
import {corroborationMs,type FeedbackAssessment,type FeedbackPolicy} from './feedback-confidence.js'
import {recordLocations,validLocation,validCell,type Location,type VerifiedAction} from './locations.js'
import {collectPatterns,retentionMs,validPattern,type Pattern,type PatternCollector} from './experience-patterns.js'
import {bindContext,contextReader,readScope,samePartition,selectPartitions,
  type Binding,type ContextBinding,type ContextReader,type MemoryFilter,type MemoryScope,
  type Partition,type Selection,type SessionOptions} from './preference-context.js'
export type {MemoryOwner,MemoryScope,MemoryFilter} from './preference-context.js'

export type MemoryCounts=Readonly<{
  groups:number,patterns:number,recurring:number,actions:number,successes:number,locations:number
  /** Includes stop markers and rows awaiting confirmation. */
  sequences:number
}>
export interface ExperienceStorage {
  read():{version:number,data:string}
  revision?():number
  write(version:number,data:string):boolean
  close():void
}
export type ExperienceStatus='open'|'saved'|'empty'|'discarded'|'revoked'|'error'
export type FeedbackStatus='pending'|'ignored'|'unconfirmed'|'withdrawn'|'suppressed'|'temporary'|'corrected'|'error'
export interface ExperienceTask {
  readonly status:ExperienceStatus
  /** Local assessment of the last settled feedback, never permission to act. */
  readonly feedbackAssessment?:FeedbackAssessment
  /** A historical 10x6 observation region, never an actionable reference. */
  region(category:number):number|undefined
  /** Explicitly finish a standalone visual observation. A kernel-bound
   * transaction is finalized by the kernel after its terminal audit. */
  finishObservation():boolean
  /** Host-only evidence about the last verified action of a saved task.
   * Changes future suggestions only. Never grants permission to act. */
  feedback(event:FeedbackEvent):FeedbackStatus
  /** Debounce a user change and request a single independent host check.
   * Use instead of manually submitting a second 'settle' event. */
  followFeedback(event:FeedbackEvent,read:FeedbackReader):Promise<FeedbackStatus>
  discard():void
}
/** Reuse one host-created handle across related tasks. Closing the handle
 * forgets local choices and cancels pending reads, never durable preferences. */
export interface ExperienceSession {
  /** One voting identity per session, even across multiple observers. */
  activityPatterns(scope:MemoryScope):ActivityLearning
  begin(key:MemoryScope,binding:Binding,signal?:AbortSignal):ExperienceTask
  close():void
}
export interface ExperienceMemory {
  /** Optional readContext isolates both layers by document, mode and purpose.
   * It must synchronously read local, host-maintained state only. */
  openSession(options?:SessionOptions):ExperienceSession
  /** Original task-by-task learning for hosts without a session boundary. */
  begin(key:MemoryScope,binding:Binding,signal?:AbortSignal):ExperienceTask
  inspect(filter:MemoryFilter):MemoryCounts
  inspectActivity(filter:MemoryFilter):ActivityCounts
  clear(filter:MemoryFilter):void
  clearAll():void
  prune():void
  close():void
}
type Group={
  key:Partition,patterns:readonly Pattern[],actions:readonly ActionStat[],locations:readonly Location[],
  sequences:readonly SequenceStat[]
}
type FeedbackWindow={
  context?:ContextBinding,detach?:()=>void,
  layer?:SessionToken,detached?:boolean,defaultVote?:boolean,
  saved:Group,prior:readonly SequenceStat[],locations:readonly Location[],
  opened:number,expires:number,verified:readonly VerifiedAction[],
  collect:ReturnType<typeof collectFeedback>,schedule?:{readyAt:number,received:number},
  ref:FeedbackRef,reader?:AbortController,receipt:{value?:FeedbackAssessment}
}
type Session={
  layer?:SessionToken,local?:ReturnType<typeof preferenceLayers>['lookup'],
  key:Partition,binding:Binding,context?:ContextBinding,started:number,controller:AbortController,
  intentAware:boolean,canCollect:boolean,
  owner?:object,collector?:PatternCollector,
  prior:readonly Pattern[],actions:readonly ActionStat[],locations:readonly Location[],
  predict?:ReturnType<typeof sequenceIndex>,preferences?:readonly SequenceStat[],
  clock:()=>number,current:()=>boolean,
  finish:(verified:readonly VerifiedAction[],ordered?:boolean,preferenceStep?:number,
    anchor?:FeedbackAnchor,matchedStep?:number)=>boolean,
  end:(status:ExperienceStatus)=>void
}
const sessions=new WeakMap<ExperienceTask,Session>()
const capacity=32
const timestamp=(n:number)=>Number.isSafeInteger(n)&&n>=0
const usable=(text:string)=>typeof text==='string'&&text.length<=256&&!!text.trim()
function decode(data:string):{groups:Group[],rules:ActivityRule[]}{
  if(data==='')return {groups:[],rules:[]}
  try{
    if(typeof data!=='string'||data.length>1024*1024)throw Error()
    const doc=JSON.parse(data)
    if(!doc||(doc.format!==1&&doc.format!==2&&doc.format!==3&&doc.format!==4&&doc.format!==5)||Object.keys(doc).length!==(doc.format===5?3:2)||
       !Array.isArray(doc.groups)||doc.groups.length>capacity)throw Error()
    const result:Group[]=[]
    for(const group of doc.groups){
      const {key,patterns,actions,locations}=group
      const id=readScope(key,doc.format>=4)
      // The old action counts have no ordering information. Never synthesize
      // a prefix from them, even if only one category has survived pruning.
      const sequences=doc.format===1?[]:group.sequences
      if(Object.keys(group).length!==(doc.format===1?4:5)||!validSequences(sequences)||
         (doc.format<3&&sequences.some(r=>r.group!==undefined))||
         result.some(g=>samePartition(g.key,id))||
         !Array.isArray(locations)||locations.length>48||!locations.every(validLocation)||
         new Set(locations.map((r:Location)=>r.category)).size!==locations.length||
         !Array.isArray(patterns)||patterns.length>60||!patterns.every(validPattern)||
         new Set(patterns.map((p:Pattern)=>p.cell)).size!==patterns.length||
         !Array.isArray(actions)||actions.length>48||!actions.every(validActionStat)||
         new Set(actions.map((a:ActionStat)=>a.intent*65536+a.action)).size!==actions.length)
        throw Error()
      result.push({key:id,patterns,actions,locations,sequences})
    }
    if(doc.format===4&&!result.some(g=>g.key.context))throw Error()
    if(doc.format===3&&!result.some(g=>g.sequences.some(r=>r.group!==undefined)))throw Error()
    return {groups:result,rules:doc.format===5?decodeActivityRules(doc.activity):[]}
  }catch{throw Error('invalid-experience-data')}
}
function encode(groups:Group[],activity:ActivityRule[]){
  if(activity.length)return JSON.stringify({format:5,groups,activity})
  if(!groups.length)return ''
  if(groups.some(g=>g.key.context))return JSON.stringify({format:4,groups})
  if(groups.some(g=>g.sequences.some(r=>r.group!==undefined)))return JSON.stringify({format:3,groups})
  if(groups.some(g=>g.sequences.length))return JSON.stringify({format:2,groups})
  return JSON.stringify({format:1,groups:groups.map(({sequences,...g})=>g)})
}

// A missing optional cell is legitimate. Losing a previously observed cell
// through ambiguity, expiration or eviction must not relax a positional check.
function retainAnchored(rows:readonly SequenceStat[],before:readonly Location[],after:readonly Location[],
  verified:readonly VerifiedAction[]=[]){
  if(!rows.length)return rows
  const lost=new Set(before.map(r=>r.category))
  for(const {action,cell} of verified)if(validCell(cell))lost.add(action)
  for(const {category} of after)lost.delete(category)
  if(!lost.size)return rows
  return rows.filter(r=>!lost.has(r.next)&&!r.prefix.some(id=>lost.has(id)))
}

/** A single memory owner coordinates outstanding tasks. Optional storage
 * is read at task/maintenance boundaries, never once per frame. */
export function createExperienceMemory(options:{
  storage?:ExperienceStorage,clock?:()=>number
  /** Per-owner, temporary control categories from short names. Never persist these. */
  localActivityNames?:boolean
  /** Set false to use only unordered action frequencies, preserving any
   * existing sequence rows until their usual expiration or explicit clear. */
  sequences?:boolean
  /** Compare history against the current instruction. Disable only to
   * reproduce the previous behavior in controlled replays. */
  intentAware?:boolean
  /** For host-marked groups only. The default ('adaptive' or true) requires
   * corroboration of a bare selection. 'standard' replays the older policy. */
  feedback?:boolean|FeedbackPolicy
}={}):ExperienceMemory{
  const {storage,clock=Date.now,sequences:ordered=true,intentAware=true,feedback=true}=options
  if(typeof ordered!=='boolean')throw RangeError('invalid-sequence-option')
  if(typeof intentAware!=='boolean')throw RangeError('invalid-intent-option')
  if(options.localActivityNames!==undefined&&(typeof options.localActivityNames!=='boolean'||
    options.localActivityNames&&storage))throw RangeError('local-activity-requires-memory-only')
  const policy=typeof feedback==='boolean'?'adaptive':feedback
  if(policy!=='adaptive'&&policy!=='standard'&&policy!=='conservative')throw RangeError('invalid-feedback-option')
  const pendingAge=feedback&&policy==='adaptive'?corroborationMs:undefined
  let groups:Group[]=[],version=-1,closed=false,busy=false
  let patterns:ReturnType<typeof activityBank>|undefined,reload=false
  function bank(){
    return patterns??=activityBank(clock,fn=>transact(now=>{sync(now);return fn(now)}),
      rows=>save(groups,rows),()=>!reload&&(!storage||(storage.revision?.()??storage.read().version)===version),options.localActivityNames===true)
  }
  const active=new Set<Session>()
  let layers:ReturnType<typeof preferenceLayers>|undefined
  // At most one handle per retained partition. Keeping a task object does
  // not keep its feedback window usable after invalidation.
  const windows=new Map<symbol,FeedbackWindow>()
  function release(token:symbol){
    const w=windows.get(token)
    if(!w)return false
    windows.delete(token)
    w.detach?.()
    w.receipt.value=undefined
    w.reader?.abort()
    return true
  }
  function validWindow(w:FeedbackWindow){
    if(w.context&&!w.context.current())return false
    return w.detached?!groups.some(g=>samePartition(g.key,w.saved.key)):groups.includes(w.saved)
  }
  // Explicit defaults stay provisional while this exact action can still be
  // undone. No background timer or second device request is needed.
  function seal(token:symbol,w:FeedbackWindow,now:number){
    const eligible=w.defaultVote&&now>=w.opened&&now-w.opened<corroborationMs&&validWindow(w)
    if(release(token)&&eligible)learn(w,w.verified.at(-1)!,'direct',w.opened)
  }
  function retire(filter?:Selection,now?:number){
    for(const [token,w] of windows)if(!filter||filter(w.saved.key)){
      if(now===undefined)release(token)
      else seal(token,w,now)
    }
  }
  // Every commit, decode and prune replaces changed rows. A removed generation
  // never becomes a cache key for a new partition, even with the same IDs.
  const indexes=new WeakMap<readonly SequenceStat[],ReturnType<typeof sequenceIndex>>()
  const empty=sequenceIndex([])
  function predictor(rows?:readonly SequenceStat[]){
    if(!rows?.length)return empty
    let index=indexes.get(rows)
    if(!index)indexes.set(rows,index=sequenceIndex(rows))
    return index
  }
  function revoke(filter?:Selection){
    layers?.clear(filter)
    retire(filter)
    for(const s of [...active])if(!filter||filter(s.key))s.end('revoked')
  }
  function transact<T>(fn:(now:number)=>T){
    if(closed||busy)throw Error('experience-unavailable')
    busy=true
    try{
      const now=clock()
      if(!timestamp(now))throw RangeError('invalid-memory-clock')
      return fn(now)
    }finally{busy=false}
  }
  function save(next:Group[],rules=patterns?.rows()??[]){
    if(storage){
      if(storage.write(version,encode(next,rules))!==true)throw Error('experience-write-conflict')
      version++
    }
    groups=next
  }
  function sync(now:number,forget?:Selection){
    try{
      if(layers?.prune(now))revoke()
      for(const s of active)if(s.started>now||now-s.started>=retentionMs)s.end('revoked')
      if(storage){
        const record=storage.read()
        if(!timestamp(record.version)||record.version<version)throw Error('invalid-experience-version')
        if(reload||record.version!==version){
          revoke()
          const decoded=decode(record.data)
          groups=decoded.groups
          if(patterns||decoded.rules.length)bank().reset(decoded.rules)
          version=record.version
          reload=false
        }
      }
      patterns?.prune(now)
      for(const [token,w] of windows){
        if(now<w.opened||forget?.(w.saved.key))release(token)
        else if(now>w.expires)seal(token,w,now)
      }
      const expired=(row:{lastMs:number})=>row.lastMs>now||now-row.lastMs>=retentionMs
      if(!groups.some(g=>g.actions.some(expired)||g.patterns.some(expired)||
        g.locations.some(expired)||g.sequences.some(expired)))return
      const kept:Group[]=[]
      for(const g of groups){
        const actions=g.actions.filter(a=>!expired(a)),patterns=g.patterns.filter(p=>!expired(p))
        const locations=g.locations.filter(p=>!expired(p))
        const sequences=retainAnchored(g.sequences.filter(p=>!expired(p)),g.locations,locations)
        if(actions.length===g.actions.length&&patterns.length===g.patterns.length&&
           locations.length===g.locations.length&&sequences.length===g.sequences.length){
          kept.push(g)
          continue
        }
        revoke(key=>samePartition(key,g.key))
        if(actions.length||patterns.length||locations.length||sequences.length)
          kept.push({key:g.key,actions,patterns,locations,sequences})
      }
      save(kept)
    }catch(error){
      revoke()
      patterns?.reset(patterns.rows())
      reload=true
      throw error
    }
  }
  function learn(w:FeedbackWindow,target:VerifiedAction,kind:Endorsement,now:number){
    const {saved,verified,ref,layer}=w
    if(!layers||!layer||layer.closed)return
    const prefix=verified.slice(0,-1),path=[...prefix,target]
    // A shifted or ambiguous position cannot be made reliable by repetition
    // in a different window. Keep the old durable generation intact.
    const cells=new Map<number,number|undefined>()
    for(const {action,cell} of path){
      const known=saved.locations.find(l=>l.category===action)
      if(known&&known.cell!==cell||cells.has(action)&&cells.get(action)!==cell)return
      cells.set(action,cell)
    }
    const route={session:layer,key:saved.key,scope:ref.scope,group:ref.group,intent:target.intent,prefix}
    return layers.record(route,target,kind,now,()=>{
      const revised=confirmDecision(saved.sequences,target.intent,prefix.map(p=>p.action),target.action,ref.group,now)
      // Every recorded cell was independently corroborated along this path.
      const locations=recordLocations(saved.locations,path,now).map(row=>
        cells.get(row.category)===row.cell?{...row,support:2}:row)
      const sequences=retainAnchored(revised,saved.locations,locations,path)
      const updated={...saved,locations,sequences}
      const next=[updated,...groups.filter(g=>g!==saved)],evicted=next.splice(capacity)
      save(next)
      w.saved=updated
      w.detached=false
      for(const g of evicted)revoke(key=>samePartition(key,g.key))
    })
  }
  function report(token:symbol,event:FeedbackEvent,phase?:FeedbackPhase):FeedbackStatus{
    if(!windows.has(token)||busy)return 'ignored'
    try{
      return transact(now=>{
        sync(now)
        const w=windows.get(token)
        if(!w)return 'ignored'
        if(w.context&&(!w.context.current()||windows.get(token)!==w)){release(token);return 'withdrawn'}
        const answer=w.collect(event,now,phase)
        if(answer.kind==='ignored')return 'ignored'
        w.defaultVote=false
        // An early, otherwise valid settle must not cancel a scheduled read.
        if(answer.kind==='pending'&&answer.readyAt===undefined)return 'pending'
        w.reader?.abort()
        w.reader=undefined
        w.schedule=undefined
        w.receipt.value=undefined
        // The event snapshot or a reader's abort listener can discard a task.
        if(!validWindow(w)||windows.get(token)!==w){release(token);return 'withdrawn'}
        if(answer.kind==='pending'){
          w.schedule={readyAt:answer.readyAt!,received:now}
          return 'pending'
        }
        if(answer.kind==='unconfirmed'){
          w.receipt.value=Object.freeze({...answer.evidence,support:0,eligible:false})
          return 'unconfirmed'
        }
        if(answer.kind==='withdrawn'){release(token);return 'withdrawn'}
        // An independently verified undo removes the old hint immediately.
        // A slower user may still choose a replacement in this same window.
        const afterUndo=answer.kind==='negative'&&policy==='adaptive'
        if(!afterUndo)release(token)
        const target=answer.kind==='replacement'?answer:undefined
        const {saved,verified}=w,intent=verified[0].intent,path=verified.map(v=>v.action)
        if(w.layer){
          const result=learn(w,target?{intent,action:target.category,cell:target.cell}:verified.at(-1)!,
            !target?'undo':target.explicit?'direct':'supporting',now)
          if(!result){release(token);return 'withdrawn'}
          const {promoted,confirmations}=result
          w.receipt.value=Object.freeze({...answer.evidence,support:promoted?2:target?1:0,
            eligible:!!target,layer:promoted?'long-term':'session',confirmations})
          return !target?'suppressed':promoted?'corrected':'temporary'
        }
        let locations=saved.locations
        if(target){
          const known=locations.find(r=>r.category===target.category)??w.locations.find(r=>r.category===target.category)
          if(known&&known.cell!==target.cell)return 'withdrawn'
          // Repeated categories can name distinct effects. Count a position
          // once, including when only the final human choice had a location.
          const seen=verified.filter(v=>v.action===target.category&&validCell(v.cell))
          if(seen.some(v=>v.cell!==target.cell))return 'withdrawn'
          if(!seen.length)locations=recordLocations(locations,
            [{intent,action:target.category,cell:target.cell}],now)
        }
        const revised=amendSequence(w.prior,saved.sequences,intent,path,now,target,pendingAge)
        const sequences=retainAnchored(revised,[...w.locations,...saved.locations],locations,verified)
        const ready=target&&predictor(sequences)(intent,path.slice(0,-1),[target.category],now)===0&&
          [...verified.slice(0,-1),{action:target.category,cell:target.cell}].every(v=>{
            const pos=locations.find(r=>r.category===v.action)
            return !pos||pos.support===2&&pos.cell===v.cell
          })
        // Preserve the device ledger. A manual choice is not a dispatch.
        const updated={...saved,locations,sequences}
        save(groups.map(g=>g===saved?updated:g))
        if(afterUndo)w.saved=updated
        const votes=target&&sequences.find(r=>r.intent===intent&&r.next===target.category&&
          r.prefix.length===path.length-1&&r.prefix.every((id,i)=>id===path[i]))?.support
        const support=votes===2?2:votes===1?1:0
        w.receipt.value=Object.freeze({...answer.evidence,support,eligible:!!ready})
        return ready?'corrected':'suppressed'
      })
    }catch{
      release(token)
      return 'error'
    }
  }
  async function follow(token:symbol,event:FeedbackEvent,read:FeedbackReader):Promise<FeedbackStatus>{
    const status=report(token,event,'behavior')
    if(status!=='pending')return status
    const w=windows.get(token)
    if(!w?.schedule)return 'withdrawn'
    const {readyAt,received}=w.schedule
    if(readyAt>w.expires){release(token);return 'withdrawn'}
    const reader=w.reader=new AbortController()
    const {signal}=reader
    // No polling. A newer change cancels both a queued read and an in-flight
    // one. A host may ignore abort, so never trust its late resolution.
    return new Promise(resolve=>{
      const deadline=setTimeout(()=>release(token),w.expires-received+1)
      const check=async()=>{
        try{
          const now=transact(at=>{sync(at);return clock()})
          if(signal.aborted)return
          if(!timestamp(now)||now<received||now>w.expires){release(token);return}
          // A timer firing a little early is not an independent read.
          const wait=readyAt-now
          if(wait>0){timer=setTimeout(check,wait);return}
          if(w.context&&!w.context.current()){release(token);return}
          if(signal.aborted)return
          const result=await read(w.ref,signal)
          if(signal.aborted)return
          w.reader=undefined
          const decision=report(token,result,{readStarted:now})
          if(decision==='pending'||decision==='ignored')release(token)
          finish(decision==='pending'?'withdrawn':decision)
        }catch{
          if(signal.aborted)return
          w.reader=undefined
          release(token)
          finish('error')
        }
      }
      let timer=setTimeout(check,Math.max(0,readyAt-received))
      function finish(result:FeedbackStatus){
        clearTimeout(timer)
        clearTimeout(deadline)
        resolve(result)
      }
      signal.addEventListener('abort',()=>finish('withdrawn'),{once:true})
    })
  }
  function start(key:MemoryScope,binding:Binding,signal?:AbortSignal,layer?:SessionToken,read?:ContextReader){
    if(layer?.closed)throw Error('closed-experience-session')
    const base=readScope(key)
    const {runId,scope:surface}=binding
    if(!usable(runId)||!usable(surface))throw RangeError('invalid-experience-binding')
    const ref=Object.freeze({runId,scope:surface})
    return transact(now=>{
      sync(now)
      signal?.throwIfAborted()
      if(layer?.closed)throw Error('closed-experience-session')
      if(active.size>=64||[...active].some(s=>s.binding.runId===runId))
        throw Error('experience-already-active')
      const token=Symbol()
      const receipt:{value?:FeedbackAssessment}={}
      const context=read&&bindContext(read,ref)
      if(context&&!validActivityBinding(context.signal,layer,base))throw Error('activity-scope-mismatch')
      // Undefined selects the old unscoped API. Explicit null suspends
      // memory for this task without borrowing an unscoped preference.
      const known=context?.key!==null
      const id:Partition=context?.key?Object.freeze({...base,context:context.key}):base
      context?.signal.throwIfAborted()
      if(known)retire(k=>samePartition(k,id),now)
      signal?.throwIfAborted()
      context?.signal.throwIfAborted()
      if(layer?.closed)throw Error('closed-experience-session')
      let canCollect=known&&feedback&&intentAware&&ordered
      if(known)for(const peer of active)if(peer.context?.key!==null&&samePartition(peer.key,id))
        peer.canCollect=canCollect=false
      const prior=known?groups.find(g=>samePartition(g.key,id)):undefined
      const evidence=prior?[...prior.actions,...prior.locations,...prior.patterns,...prior.sequences]:[]
      const expires=Math.min(now,...evidence.map(r=>r.lastMs))+retentionMs
      let status:ExperienceStatus='open'
      function current(){
        if(status!=='open')return false
        try{
          const at=clock()
          if(layer?.closed||context&&!context.current()||!timestamp(at)||at<now||at>=expires||
             (storage&&(storage.revision?.()??storage.read().version)!==version)){
            end('revoked')
            return false
          }
          return active.has(session)
        }catch{end('error');return false}
      }
      function discard(){release(token);end('discarded')}
      function invalidate(){release(token);end('revoked')}
      function detach(){context?.signal.removeEventListener('abort',invalidate)}
      function end(next:ExperienceStatus){
        if(!active.delete(session))return
        status=next
        sessions.delete(task)
        signal?.removeEventListener('abort',discard)
        if(!windows.has(token))detach()
        session.prior=[]
        session.actions=[]
        session.locations=[]
        session.predict=undefined
        session.preferences=undefined
        session.collector?.disable()
        session.controller.abort()
      }
      function finish(verified:readonly VerifiedAction[],complete=false,preferenceStep?:number,
        anchor?:FeedbackAnchor,matchedStep?:number):boolean{
        if(status!=='open')return false
        try{
          return transact(at=>{
            sync(at)
            if(!active.has(session))return false
            if(at<now||at-now>=retentionMs||context&&!context.current()){end('revoked');return false}
            // A host callback can synchronously close or discard this task.
            if(!active.has(session))return false
            if(!known){end('empty');return false}
            const old=groups.find(g=>samePartition(g.key,id))
            const past=old?.sequences??[]
            function listen(saved:Group){
              if(!session.canCollect||!complete||!anchor||verified.at(-1)?.action!==anchor.original||
                 !timestamp(anchor.atMs)||anchor.atMs<now||at<anchor.atMs||at-anchor.atMs>feedbackWindowMs)return
              const w:FeedbackWindow={saved,prior:past,locations:old?.locations??[],verified,receipt,context,
                detach:context?detach:undefined,
                layer,detached:!!layer&&!old,opened:at,expires:Math.min(expires-1,anchor.atMs+feedbackWindowMs),
                ref:Object.freeze({runId,scope:surface,id:anchor.id,group:anchor.group}),
                collect:collectFeedback(anchor,at,policy,layer?
                  ()=>layers?.retract(layer,id,surface,anchor.group,verified):undefined)}
              windows.set(token,w)
              // An untrained partition need not yet have a durable row.
              if(windows.size>64)release(windows.keys().next().value!)
              return w
            }
            if(layer&&verified.length){
              // A model following a temporary suggestion is never an
              // independent vote, even if a later view hides the hint or
              // another step follows. Do not train any part of this batch.
              const w=listen(old??{key:id,actions:[],patterns:[],locations:[],sequences:[]})
              if(w&&matchedStep===verified.length&&learn(w,verified.at(-1)!,'named',at))
                w.defaultVote=preferenceStep===matchedStep
              end('saved')
              return true
            }
            const before=old?.patterns??[]
            const patterns=session.collector?.merge(before,at)??before
            if(!verified.length&&patterns.length===before.length&&patterns.every((p,i)=>p===before[i])){
              end('empty')
              return false
            }
            const actions=recordActions(old?.actions??[],verified.map(({intent,action})=>({intent,action})),at)
            const locations=recordLocations(old?.locations??[],verified,at)
            const updated=ordered&&complete&&verified.length?
              recordSequence(past,verified[0].intent,verified.map(v=>v.action),at,preferenceStep,pendingAge):past
            const sequences=retainAnchored(updated,old?.locations??[],locations,verified)
            const retained=groups.filter(g=>g!==old)
            const saved={key:id,actions,patterns,locations,sequences}
            if(actions.length||patterns.length||locations.length||sequences.length)
              retained.unshift(saved)
            const evicted=retained.splice(capacity)
            save(retained)
            // A concurrent window can just have contradicted this task's
            // snapshot. Retire old advice without cancelling authorized work
            // or letting a different workflow seed this run halfway through.
            if(verified.length)for(const peer of active){
              if(peer===session||!samePartition(peer.key,id))continue
              peer.predict=empty
              peer.preferences=undefined
              peer.actions=[]
              peer.locations=[]
            }
            for(const g of evicted)revoke(key=>samePartition(key,g.key))
            listen(saved)
            end('saved')
            return true
          })
        }catch{
          // Remembering is optional. A failed write must not turn a verified
          // device operation into a failure that the host might retry.
          release(token)
          end('error')
          return false
        }
      }
      const task:ExperienceTask=Object.freeze({
        get status(){return status},
        get feedbackAssessment(){return receipt.value},
        region:(id:number)=>current()?session.locations.find(r=>r.category===id&&r.support===2)?.cell:undefined,
        finishObservation:()=>!signal&&!session.owner&&finish([]),
        feedback:(event:FeedbackEvent)=>report(token,event),
        followFeedback:(event:FeedbackEvent,read:FeedbackReader)=>follow(token,event,read),
        discard
      })
      const session:Session={key:id,binding:ref,context,started:now,controller:new AbortController(),
        intentAware,canCollect,predict:ordered?predictor(prior?.sequences):undefined,layer,
        local:layer&&known?layers?.lookup:undefined,
        preferences:prior?.sequences.filter(r=>r.group!==undefined),
        prior:prior?.patterns??[],actions:prior?.actions??[],locations:prior?.locations??[],end,finish,clock,current}
      sessions.set(task,session)
      active.add(session)
      signal?.addEventListener('abort',discard,{once:true})
      context?.signal.addEventListener('abort',invalidate,{once:true})
      return task
    })
  }
  function begin(key:MemoryScope,binding:Binding,signal?:AbortSignal){return start(key,binding,signal)}
  function openSession(options?:SessionOptions):ExperienceSession{
    if(closed||busy)throw Error('experience-unavailable')
    if(!ordered||!intentAware||!feedback||policy!=='adaptive')throw RangeError('session-requires-adaptive-feedback')
    const read=contextReader(options)
    const layer={id:Symbol(),closed:false}
    const store=layers??=preferenceLayers()
    return Object.freeze({
      activityPatterns(scope:MemoryScope){
        const key=readScope(scope)
        if(layer.closed)throw Error('closed-experience-session')
        return transact(now=>{sync(now);return bank().connect(layer,key)})
      },
      begin:(key:MemoryScope,binding:Binding,signal?:AbortSignal)=>start(key,binding,signal,layer,read),
      close(){
        if(layer.closed)return
        try{
          if(!closed&&!busy)patterns?.settle(layer)
          if(!closed&&!busy&&[...windows.values()].some(w=>w.layer===layer&&w.defaultVote))
            transact(now=>{
              sync(now)
              for(const [token,w] of windows)if(w.layer===layer&&w.defaultVote)seal(token,w,now)
            })
        }finally{
          store.close(layer)
          patterns?.close(layer)
          for(const [token,w] of windows)if(w.layer===layer)release(token)
          for(const s of active)if(s.layer===layer)s.end('revoked')
        }
      }
    })
  }
  function inspect(filter:MemoryFilter){
    const selected=selectPartitions(filter)
    return transact(now=>{
      sync(now)
      const result={groups:0,patterns:0,recurring:0,actions:0,successes:0,locations:0,sequences:0}
      for(const g of groups)if(selected(g.key)){
        result.groups++
        result.actions+=g.actions.length
        result.sequences+=g.sequences.length
        result.patterns+=g.patterns.length
        for(const row of g.actions)result.successes+=row.successes
        for(const p of g.patterns)if(p.support>=2)result.recurring++
        for(const r of g.locations)if(r.support>=2)result.locations++
      }
      return Object.freeze(result)
    })
  }
  function inspectActivity(filter:MemoryFilter){
    const selected=selectPartitions(filter)
    return transact(now=>{sync(now);return bank().inspect(selected)})
  }
  function clear(filter:MemoryFilter){
    const selected=selectPartitions(filter)
    const {context,...scope}=filter
    const base=context?selectPartitions(scope):selected
    transact(now=>{
      sync(now,selected)
      revoke(selected)
      // Advance the storage version even if this scope is still empty.
      save(groups.filter(g=>!selected(g.key)),patterns?.rows().filter(r=>!selected(r.key)))
      patterns?.forget(selected,base,context)
    })
  }
  function clearAll(){
    transact(()=>{
      revoke()
      if(storage){
        const revision=storage.read().version
        if(!timestamp(revision)||storage.write(revision,'')!==true)throw Error('experience-write-conflict')
        version=revision+1
      }
      groups=[]
      patterns?.reset()
    })
  }
  function close(){
    if(closed)return
    if(busy)throw Error('experience-busy')
    closed=true
    revoke()
    groups=[]
    patterns?.dispose()
    storage?.close()
  }
  return Object.freeze({begin,openSession,inspect,inspectActivity,clear,clearAll,prune:()=>transact(sync),close})
}

function lookup(task:ExperienceTask,binding:Binding){
  const s=sessions.get(task)
  if(s&&s.binding.runId===binding.runId&&s.binding.scope===binding.scope)return s
}

/** Internal adapters. Only the kernel can supply the verified action batch. */
export function attachPatterns(task:ExperienceTask,binding:Binding,reset:()=>void){
  const s=lookup(task,binding)
  if(!s||s.collector)throw Error('invalid-experience-stream')
  s.controller.signal.addEventListener('abort',reset,{once:true})
  return s.collector=collectPatterns(s.prior)
}
export function claimExperience(task:ExperienceTask,binding:Binding,owner:object){
  const s=lookup(task,binding)
  if(!s||(s.owner&&s.owner!==owner))return
  s.owner=owner
  const aligned=(id:number|undefined,cell:number|undefined)=>{
    const known=s.locations.find(r=>r.category===id)
    return !known||(known.support===2&&validCell(cell)&&known.cell===cell)
  }
  return {
    task,signal:s.controller.signal,current:s.current,intentAware:s.intentAware,
    contextCurrent:s.context?.current,contextSignal:s.context?.signal,
    feedbackClock:s.canCollect?s.clock:undefined,
    suggest(intent:number,ids:readonly (number|undefined)[],cells:readonly (number|undefined)[],
      prefix:readonly VerifiedAction[]|undefined,sharedOnly=false,groups:readonly (number|undefined)[]=[],
      groupAt?:(index:number)=>number|undefined){
      // An unknown or broken path and a terminal marker all mean abstain.
      // Falling back to frequency here can recommend an earlier step again.
      let i:number|undefined
      if(s.predict){
        if(!prefix||!prefix.every(v=>v.intent===intent))return
        const now=s.clock()
        if(!timestamp(now)||now<s.started)return
        const local=s.layer&&!sharedOnly?s.local?.(s.layer,s.key,s.binding.scope,intent,prefix,now,
          group=>groups.includes(group)):undefined
        if(local===null)return
        const confirmed=!sharedOnly&&s.preferences?.length?s.preferences.filter(r=>
          r.intent===intent&&r.prefix.length===prefix.length&&r.prefix.every((id,j)=>id===prefix[j].action)&&
          groups.includes(r.group)):[]
        if(confirmed.length>1||local&&confirmed.length&&local.group!==confirmed[0].group)return
        if(local){
          const index=ids.indexOf(local.action)
          if(!local.aligned||index<0||groupAt?.(index)!==local.group||
             local.cell!==undefined&&local.cell!==cells[index])return
          if(!local.blocked)return index
        }
        if(!prefix.every(v=>aligned(v.action,v.cell)))return
        if(confirmed.length){
          const rule=confirmed[0]
          i=ids.indexOf(rule.next)
          if(i<0||groupAt?.(i)!==rule.group||now<rule.lastMs||now-rule.lastMs>=retentionMs)return
        }else i=s.predict(intent,prefix.map(v=>v.action),ids,now,sharedOnly)
        if(i!==undefined&&local?.blocked&&ids[i]===local.action)return
      }else if(!sharedOnly)i=suggestAction(s.actions,intent,ids,s.clock())
      if(i!==undefined&&aligned(ids[i],cells[i]))return i
    },
    finish:s.finish
  }
}
