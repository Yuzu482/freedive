import {contextTag} from './contrast.js'
import {advance, decayConfig, decayPolicy, strength, type DecayOptions, type DecayPolicy,
  type ObservationTime, type Stability} from './decay.js'
import {localTag} from './learning.js'
import {plain, requireDesktop, type Effect, type Snapshot} from './protocol.js'

/** Process-local ordering evidence. Only the desktop host can add observations. */
export interface DesktopExperience {
  clear():void
  clear(application:string):void
}

/** The trusted host supplies a stable application/profile namespace. */
export type OrderScope = Readonly<{memory:DesktopExperience, application:string}>
export type OrderPreference = Readonly<{
  index:number, support:number, confidence:number, signal:AbortSignal
  current(view?:Snapshot):boolean
}>
export type OrderSession = Readonly<{
  prefer():OrderPreference|undefined
  observed():void
  commit(current?:()=>boolean):void
  reject(current?:()=>boolean):void
}>

type Scene = {
  life:AbortController
  first?:string
  hits:ObservationTime[]
  trend?:Stability
}
type Application = {
  clock:DecayPolicy
  reading:boolean
  scenes:Map<string,Scene>
}
type Memory = {
  secret:Uint8Array<ArrayBuffer>
  decay:DecayOptions
  applications:Map<string,Application>
}
const owners=new WeakMap<DesktopExperience,Memory>()

function applicationKey(state:Memory,application:string) {
  requireDesktop(plain(application,160) && application.trim() && !/[\p{C}\p{Zl}\p{Zp}]/u.test(application),'invalid')
  return localTag(state.secret,['application',application])
}

function scopeOf(scope:OrderScope) {
  const state=scope && !Array.isArray(scope) && owners.get(scope.memory)
  requireDesktop(state,'invalid')
  return {state,key:applicationKey(state,scope.application)}
}

export function validateOrderScope(scope:OrderScope):void { scopeOf(scope) }

// Remove all old entries before invoking any cancellation listener. A late
// completion cannot repopulate an emptied or evicted application.
function retire(app:Application) {
  const previous=app.scenes
  app.scenes=new Map()
  for (const scene of previous.values()) scene.life.abort()
}

export function createDesktopExperience(options:DecayOptions={}):DesktopExperience {
  const state:Memory={secret:crypto.getRandomValues(new Uint8Array(32)),decay:decayConfig(options),applications:new Map()}
  const memory=Object.freeze({
    clear(...args:[]|[string]) {
      if (args.length) {
        requireDesktop(args.length===1,'invalid')
        const key=applicationKey(state,args[0])
        const app=state.applications.get(key)
        state.applications.delete(key)
        if (app) retire(app)
      } else {
        const previous=state.applications
        state.applications=new Map()
        crypto.getRandomValues(state.secret)
        for (const app of previous.values()) retire(app)
      }
    },
  })
  owners.set(memory,state)
  return memory
}

// Evict a whole scope or scene, including any corrections. Consultations
// never refresh the timestamps or the position of an existing entry.
function admit<T>(table:Map<string,T>,key:string,max:number,create:()=>T,evict:(value:T)=>void) {
  const known=table.get(key)
  if (known) return known
  const value=create()
  table.set(key,value)
  if (table.size>max) {
    const [old,item]=table.entries().next().value!
    table.delete(old)
    evict(item)
  }
  return value
}

// One short-lived identity witness for this proposal. Never kept in the
// cross-session table: each later visit must resolve its own control refs.
function identities(secret:Uint8Array,view:Snapshot) {
  return localTag(secret,['identity',view.controls.map(row=>[row.label,row.ref]).sort(([a],[b])=>a<b?-1:a>b?1:0)])
}

/** The caller chooses between learning from an explicit, fully verified
 * script and consulting the table for otherwise interchangeable goals. */
export function beginOrder(scope:OrderScope,view:Snapshot,goals:readonly Effect[]):OrderSession|undefined {
  const {state,key}=scopeOf(scope)
  if (goals.length<2 || goals.length>6 || view.menu || view.canvas) return
  const context=contextTag(state.secret,view)
  if (!context) return
  const actions:string[]=[]
  for (const effect of goals) {
    if (effect.action!=='check' || effect.result || typeof effect.checked!=='boolean') return
    const row=view.controls.find(c=>c.label===effect.label)
    if (row?.role!=='check' || !row.enabled || row.checked===effect.checked) return
    actions.push(localTag(state.secret,['check',effect.label,effect.checked]))
  }
  if (new Set(actions).size!==actions.length) return
  const scene=localTag(state.secret,['order',context,[...actions].sort()])
  const app=admit<Application>(state.applications,key,32,
    ()=>({clock:decayPolicy(state.decay),reading:false,scenes:new Map()}),retire)
  const row=admit<Scene>(app.scenes,scene,64,()=>({life:new AbortController(),hits:[]}),item=>item.life.abort())
  return session(state,key,app,scene,row,actions,context,identities(state.secret,view))
}

function session(state:Memory,key:string,app:Application,scene:string,row:Scene,
                 actions:string[],context:string,identity:string):OrderSession {
  const {signal}=row.life
  const initialHits=row.hits
  const live=()=>!signal.aborted && state.applications.get(key)===app && app.scenes.get(scene)===row
  function time() {
    // An injected clock may clear memory, re-enter the host or rewind.
    if (!live() || app.reading) return
    app.reading=true
    let at
    try { at=app.clock.now() } finally { app.reading=false }
    if (!live()) return
    if (at===undefined) retire(app)
    return at
  }
  let queried=false, closed=false
  let firstVerified:number|undefined
  // Collect time at the first clean readback. The terminal audit gates
  // admission, but waiting for it must not make an old observation fresh.
  function observed() {
    if (closed || queried || firstVerified!==undefined) return
    firstVerified=time()
    if (firstVerified===undefined) closed=true
  }
  let offered:((at:number)=>boolean)|undefined
  function prefer():OrderPreference|undefined {
    if (closed || queried) return
    queried=true
    const at=time()
    if (at===undefined || !row.first) return
    const index=actions.indexOf(row.first)
    const hits=row.hits
    // The last explicit vote must itself be fresh. A later demonstration
    // cannot prolong the lifetime of a question already on screen.
    const score=(t:number)=>strength(hits,hits.at(-1),t,app.clock.halfLifeMs)
    const evidence=score(at)
    if (index<0 || !evidence) return
    offered=t=>!!score(t)
    return Object.freeze({...evidence,index,signal,current(view?:Snapshot) {
      const now=time()
      return now!==undefined && !!score(now) && (!view ||
        !view.menu && !view.canvas && contextTag(state.secret,view)===context &&
        identities(state.secret,view)===identity)
    }})
  }
  function finish(reject:boolean,current?:()=>boolean) {
    if (closed) return
    closed=true
    // Feedback can retract only the proposal this ticket actually issued.
    // Asking for advice can never count as demonstrating that preference.
    if (reject ? !offered : queried) return
    const now=time()
    const at=reject ? now : firstVerified
    if (now===undefined || at===undefined || reject && !offered?.(now)) return
    try { if (current!==undefined && current()!==true) return } catch { return }
    if (!live() || row.trend && row.trend.at>at) return
    // A demonstration begun before a competing preference was learned
    // cannot erase it by finishing late, including at an equal clock tick.
    if (!reject && row.hits!==initialHits && row.first!==actions[0]) return
    const conflict=reject || !!row.first && row.first!==actions[0]
    const trend=advance(app.clock,row.trend,at,conflict?'conflict':'match')
    if (now-at>=trend.halfLifeMs) return
    row.trend=trend
    row.first=reject ? undefined : actions[0]
    row.hits=reject ? [] : [...(conflict ? [] : row.hits.slice(-7)),{at,halfLifeMs:trend.halfLifeMs}]
    if (conflict) {
      const old=row.life
      row.life=new AbortController()
      old.abort()
    }
  }
  return Object.freeze({prefer,observed,commit:(current?:()=>boolean)=>finish(false,current),
    reject:(current?:()=>boolean)=>finish(true,current)})
}
