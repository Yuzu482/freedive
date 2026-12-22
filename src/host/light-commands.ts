import {prepareButtonPair,pairEffect,buttonSample,buttonEffect,confirmedButton,pendingButton,reconcileButton,type PendingButton,type ButtonTarget,type ButtonEffect} from './button-effect.js'
import type {Navigation} from './desktop-task.js'
import {fingerprints,type CheckboxTracking} from './checkbox-tracking.js'
import {flowCandidates,setValue} from './flow-plan.js'
import { batch, operation, type Batch, type Progress, type TaskState, type DynamicPolicy } from './dynamic-task.js'
import type { Action, Choice, Planning } from './lookahead.js'
import { randomBytes } from 'node:crypto'
import { buildControlBase, type AxElement } from './control-base.js'
import { filterTask, type FilterBaseline } from './task-filter.js'
import { validObservation, type Anchor } from './next-observer.js'
import type { WindowTarget } from './window-stream.js'
import type { ReceiptStep } from './receipt.js'
import { PlanGate, type StreamExecution, type StreamSeed } from './stream-execution.js'

type Ref = { ref: string; rev: number }
export type Command =
  | { op: 'observe' | 'stop' }
  | { op: 'find'; label: string }
  | { op: 'wait'; label: string; checked?: boolean }
  | ({ op: 'click' | 'focus' } & Ref)
  | ({ op: 'ensure' | 'assert'; checked: boolean } & Ref)
  | ({ op: 'type'; text: string } & Ref)
  | ({ op: 'key'; key: string } & Ref)
  | ({ op: 'scroll'; direction: 'up' | 'down'; amount: number } & Ref)

function check(ok: unknown, reason: string): asserts ok {
  if (!ok) throw Error(reason)
}

// Accept one literal only. Reject duplicate keys and JS expressions, including
// anything after the call. Never evaluate input here.
export function parseCommand(code: unknown): Command {
  const command = parseInstruction(code)
  if (command.op==='stream'||command.op==='plan'||command.op==='select'||command.op==='discover'||command.op==='navigate') throw Error('invalid-command')
  return command
}
export function parseInstruction(code: unknown,buttonPair=false): Command | Batch | Navigation | StreamSeed {
  check(typeof code === 'string' && code.length < 4096, 'invalid-command')
  const raw = /^\s*await\s+fd\(\s*(\{[\s\S]*\})\s*\)\s*;?\s*$/.exec(code)?.[1]
  check(raw, 'invalid-command')
  let v
  try { v = JSON.parse(raw) } catch { throw Error('invalid-command') }
  const compact = raw.replace(/"(?:[^"\\]|\\.)*"|\s+/g, part => part.startsWith('"') ? part : '')
  check(JSON.stringify(v) === compact, 'noncanonical-command')
  const fields = (...keys: string[]) => Object.keys(v).every(k => k === 'op' || keys.includes(k))
  const ref = typeof v.ref === 'string' && /^c[0-9a-f]{16}$/.test(v.ref) && Number.isSafeInteger(v.rev) && v.rev > 0
  const text = (x: unknown, n: number) => typeof x === 'string' && x.length > 0 && x.length <= n && !/[\x00-\x1f\x7f]/.test(x)
  switch (v.op) {
    case 'stream': if(fields('first','rev') && Number.isSafeInteger(v.rev) && v.rev>0 &&
        Number.isInteger(v.first) && v.first>=1 && v.first<=9)return v; break
    case 'navigate': case 'select': if (fields('window') && typeof v.window==='string' && /^w[a-f0-9]{10}$/.test(v.window)) return v; break
    case 'discover': if (fields()) return v; break
    case 'plan': return batch(v,buttonPair)
    case 'stop': case 'observe': if (fields()) return v; break
    case 'find': if (fields('label') && text(v.label, 96)) return v; break
    case 'wait': if (fields('label','checked') && text(v.label, 96)
      && (v.checked === undefined || typeof v.checked === 'boolean')) return v; break
    case 'click': case 'focus': if (ref && fields('ref','rev')) return v; break
    case 'ensure': case 'assert':
      if (ref && fields('ref','rev','checked') && typeof v.checked === 'boolean') return v
      break
    case 'type': if (ref && fields('ref','rev','text') && text(v.text, 512)) return v; break
    case 'key': if (ref && fields('ref','rev','key') && ['tab','escape','return','up','down','left','right'].includes(v.key)) return v; break
    case 'scroll': if (ref && fields('ref','rev','direction','amount') && ['up','down'].includes(v.direction)
      && Number.isInteger(v.amount) && v.amount >= 1 && v.amount <= 5) return v
  }
  throw Error('invalid-command')
}

export interface Grant {
  readonly stream?: StreamExecution
  /** Pinned windows with a separate, exact, before/after native AX probe only. */
  readonly directField?:boolean
  /** An exact single-button instruction in an already pinned window. */
  readonly button?:ButtonTarget
  readonly dynamic?: Omit<DynamicPolicy, 'allow'>
  readonly task: string
  readonly planning?: Planning
  readonly visual?: import('./ptc-visual.js').VisualOptions
  readonly sheetButtons?: readonly string[]
  readonly allowTitle?:(text:string,field:string)=>boolean
  readonly allow: (command: Command, target: Anchor) => boolean
}
type Element = AxElement & { element_token?: string }
type Target = Anchor & { op?: TaskState["candidates"][number]["op"]; token: string; identity: string; checked?: boolean; sheet: boolean; enabled:boolean; textMatches: boolean }
export interface Request { name: string; args: Record<string, unknown>; afterButtonChange?:true; serialAfter?:ButtonEffect }
export interface Finish { status: string; view?: unknown; effect?:ButtonEffect }
const identity = (e: AxElement) => JSON.stringify([e.role, e.label, e.parent_index, e.frame])
const targetIdentity = (e: AxElement, sheet?: AxElement) => JSON.stringify([identity(e), sheet ? identity(sheet) : false])
const editable = (role: string) => ['AXTextField','AXTextArea','AXSearchField'].includes(role)
const checked = (e: AxElement) => e.role === 'AXCheckBox' && (e.value === '0' || e.value === '1') ? e.value === '1' : undefined
const prefix = 'cua_driver_native__'
export const readName = prefix + 'get_window_state'
export const actions = ['click','type_text','press_key','scroll'].map(x => prefix + x)

// One object per exact Agent, session and window grant. Only host code owns it.
export class ControlTask {
  get dynamic() { return !!this.grant.dynamic }
  // One write per semantic target in a dynamic turn, even after a modal closes.
  private attempted = new Set<string>()
  private progress: Progress[] = []
  private remaining: TaskState['remaining'] = []
  private report(phase: TaskState['phase']) {
    const send = this.grant.dynamic?.onState
    if (!send) return
    const candidates = phase==='rejected' ? [] : [...this.refs.values()].flatMap(t=>t.op && !this.attempted.has(JSON.stringify([t.role,t.label])) ? [{op:t.op,label:t.label}] : [])
    const snapshot = {phase,revision:this.captured,candidates,
      remaining:this.remaining.map(r=>({...r})), progress:this.progress.map(r=>({...r}))}
    // Observer failure must not change execution or expose a mutable reference.
    try { void Promise.resolve(send(snapshot)).catch(()=>{}) } catch {}
  }
  rejected() { this.remaining=[]; this.report('rejected') }
  private buttonWatch?:PendingButton
  get pendingButton(){return this.buttonWatch}
  private pending?: Action & {checked?:boolean}
  get pendingAction() { return this.pending }
  private checks?:{step:ReceiptStep,identity:string}[]

  // A completion shortcut is possible only for a whole plan, on its last real write.
  // Retain semantic identities, never the element tokens that authorized earlier steps.
  receiptSteps(){
    if(!this.checks || this.remaining.length!==1 || this.progress.length!==this.checks.length-1)return
    return Object.freeze(this.checks.map(c=>c.step))
  }
  private satisfied(identity:string,checked:boolean){
    return [...this.refs.values()].some(row=>row.identity===identity && row.enabled &&
      !row.sheet && row.op==='ensure' && row.checked===checked)
  }
  verifiedPlan(){
    const checks=this.checks
    const only=this.progress[0]
    if(this.grant.button?.next)return !this.stopped && !this.remaining.length && this.progress.length===2 &&
      this.progress.every(p=>p.revision===this.rev && p.status==='verified')
    if(this.grant.button && !this.stopped && !this.remaining.length && this.progress.length===1 &&
       only.op==='click' && only.label===this.grant.button.label && only.revision===this.rev &&
       only.status==='verified' && confirmedButton(only.effect))return true
    if(!checks || this.stopped || this.remaining.length || this.progress.length!==checks.length)return false
    return checks.every(({step,identity},i)=>{
      const progress=this.progress[i]
      if(progress.status!=='verified'||progress.label!==step.label||progress.op!==step.op)return false
      // A typed value is checked exactly by capture(). Never infer it from a prior view.
      if(step.op==='type')return i===checks.length-1 && progress.revision===this.captured
      return this.satisfied(identity,step.checked)
    })
  }

  resolveChoice(choice:Choice): Command | undefined {
    const match = [...this.refs].filter(([,t])=>t.label===choice.label && t.role===choice.role && t.sheet===choice.sheet)
    if (match.length!==1 || this.stopped) return
    const [ref,target]=match[0]
    if (!target.enabled || (target.sheet && choice.op!=='click')) return
    if (choice.op==='ensure' && (target.checked===undefined || target.checked===choice.checked)) return
    if (choice.op==='type' && !editable(target.role)) return
    const args = choice.op==='type' ? {text:choice.text} : choice.op==='ensure' ? {checked:choice.checked} : {}
    try { return parseCommand('await fd('+JSON.stringify({op:choice.op,ref,rev:this.rev,...args})+')') }
    catch { return }
  }

  private rev = 0
  private captured = 0
  get observationRevision() { return this.captured }
  private refs = new Map<string, Target>()
  private previous?: FilterBaseline
  private stopped = false
  private intent?: Anchor
  private readonly window: WindowTarget
  private readonly grant: Grant

  private readonly tracking?:CheckboxTracking
  constructor(window: WindowTarget, grant: Grant, tracking?:CheckboxTracking) {
    this.tracking=tracking
    check([window.pid, window.window_id].every(n => Number.isSafeInteger(n) && n > 0), 'invalid-window')
    this.window = { pid: window.pid, window_id: window.window_id }
    check(!grant.dynamic || !grant.planning, 'conflicting-planners')
    this.grant = { directField:grant.directField, button:grant.button, dynamic: grant.dynamic && {...grant.dynamic}, task: grant.task, allow: grant.allow, allowTitle:grant.allowTitle, sheetButtons: [...(grant.sheetButtons ?? [])] }
  }


  stop() { this.stopped = true; this.expire(); this.previous = undefined; this.intent = undefined; this.checks=undefined }
  expire() { this.refs.clear(); this.rev++; this.buttonWatch=undefined }

  private capture(value: unknown, label?: string, expectedText?: string, prior?: Target) {
    check(!this.stopped && validObservation(value) && value.pid === this.window.pid
      && value.window_id === this.window.window_id, 'invalid-observation')
    this.captured = this.rev
    const scope = JSON.stringify(this.window)
    const { ranked } = buildControlBase(value)
    const result = filterTask({ ranked, scope, tree: value.tree_markdown, intent: this.intent },
      this.grant.task, this.previous)
    this.previous = result.baseline
    this.intent = undefined
    const blocked = result.baseline.overlays.length > 0 || result.baseline.warnings.length > 0
    // Only a structured, unambiguous sheet can authorize a direct child.
    // Markdown and layer hints remain protection signals, never authority.
    const sheets = ranked.filter(r => r.element.role === 'AXSheet')
    const sheet = sheets.length === 1 && !result.baseline.warnings.length
      && ranked.every(r => !r.overlayHint && (!r.layer || r.layer === 'sheet'))
      ? sheets[0].element : undefined
    const names = new Map<string, number>()
    for (const {element} of ranked) {
      const key = JSON.stringify([element.role, element.label])
      names.set(key, (names.get(key) ?? 0) + 1)
    }
    const candidates = new Set(result.candidates)
    const protectedRows = new Set(result.protectedRows)
    // Include role-based alternatives for translated or indirect user requests.
    // Keep protected rows outside the alternative budget.
    const dynamic = this.grant.dynamic
    const candidate=(e:AxElement)=>{
      // NEXT can omit the value of an empty field. This permits a candidate
      // only, never the dispatch. A pair of independent AX checks must match.
      if(this.grant.directField && editable(e.role))
        return e.role==='AXTextField' && !e.subrole ? operation(e,true) : undefined
      return operation(e,dynamic?.allowUnknownTextValue)
    }
    const alternatives = dynamic ? ranked.filter(r => !r.inactiveMenu && r.kind==='control' &&
      candidate(r.element) && !candidates.has(r)).slice(0,24) : []
    const rows = [...new Set([...result.combined,...alternatives])].flatMap(item => {
      const e: Element = item.element
      const safe = !/Secure|Password/i.test(e.role + ' ' + (e.subrole ?? ''))
      const name = safe && item.kind !== 'content' ? e.label?.slice(0,96) : undefined
      const relevant = candidates.has(item)
      const protect = protectedRows.has(item)
      if (label && name !== label && !protect) return []
      let ref: string | undefined
      const op = dynamic && candidate(e)
      const repeatedButton = op==='click' && this.attempted.has(JSON.stringify([e.role,name]))
      const sheetClick = blocked && !!sheet && item.layer === 'sheet' && e.role === 'AXButton'
        && e.parent_index === sheet.element_index && e.enabled === true
        && !!name && (dynamic ? dynamic.allowSheetButtons===true : this.grant.sheetButtons?.includes(name) === true)
      if (!repeatedButton && (!blocked || sheetClick) && (dynamic ? !!op : relevant) && name && name === e.label && name.trim() && item.kind === 'control'
        && !item.inactiveMenu && typeof e.element_token === 'string' && e.element_token
        && names.get(JSON.stringify([e.role, name])) === 1) {
        ref = 'c' + randomBytes(8).toString('hex')
        const strict=targetIdentity(e,sheetClick?sheet:undefined)
        const identity=this.tracking?.identity(value,e,strict)??strict
        this.refs.set(ref, { op, role: e.role, label: name, token: e.element_token, identity,
          sheet: sheetClick, enabled:e.enabled===true, checked: checked(e),
          textMatches: expectedText !== undefined && editable(e.role) && e.value === expectedText })
      }
      return [{ ...(ref && op ? {op} : {}), ref, label: name, role: e.role, kind: item.kind, layer: item.layer, hint: item.overlayHint,
        enabled: e.enabled ?? null, checked: checked(e), relevant, protected: protect, local: result.local.includes(item) }]
    })
    const typed = !!(dynamic && prior && expectedText && !blocked &&
      names.get(JSON.stringify([prior.role,prior.label]))===1 && ranked.some(({element:e}) =>
        targetIdentity(e)===prior.identity && e.value===expectedText &&
        !/Secure|Password/i.test(e.role+' '+(e.subrole??''))))
    return { ...(dynamic && expectedText ? {typed} : {}), rev: this.rev, rows, blocked, sheetClickOnly: blocked && this.refs.size > 0, changes: result.changes }
  }

  // Only retain semantic matches. run() must reacquire the real AX token before dispatch.
  static preview(window:WindowTarget, raw:unknown, directField=false) {
    const t=new ControlTask(window,{task:'',dynamic:{},directField,allow:()=>false})
    t.expire()
    const view=t.capture(raw)
    if(view.blocked || !t.refs.size || t.refs.size>32 || !validObservation(raw))return
    const ids=fingerprints(raw)
    const rows=view.rows.filter(row=>row.ref).map(({ref,op,role,label,checked})=>({ref,op,role,label,checked}))
    const refs=new Map([...t.refs].map(([key,value])=>[key,{...value,token:''}]))
    const {pid,window_id}=window
    return {view:{rev:view.rev,rows},candidates:flowCandidates(raw),exclude:ids, install(task:ControlTask){
      check(task.rev===0 && task.window.pid===pid && task.window.window_id===window_id,'invalid-preview')
      task.tracking?.excludePreview(ids)
      task.expire()
      task.captured=task.rev
      task.refs=refs
    }}
  }

  /** Freeze the original semantics, not its AX tokens. After every readback resolve
   * exactly one new local reference from the same control with the same prior state. */
  *executeStream(stream:StreamExecution):Generator<Request|PlanGate,Finish,unknown>{
    check(!stream.flow,'separate-control-flow')
    check(this.dynamic && !this.progress.length && this.rev===stream.rev,'invalid-stream-view')
    const identities=stream.items.map(({ref,target})=>{
      const row=this.refs.get(ref)
      check(row && row.label===target.label && !row.sheet && row.enabled &&
        ('checked' in target ? row.op==='ensure' && row.checked===!target.checked :
         row.op==='type' && (row.role==='AXTextField'||row.role==='AXTextArea')),'invalid-stream-target')
      return row.identity
    })
    let result:(Finish & {progress?:Progress[]})|undefined
    for(let position=1;position<=4;position++){
      const advanced=this.tracking?.localChoice(position)
      const choice=advanced??(yield new PlanGate(position))
      if(choice===undefined && result && stream.complete && this.verifiedPlan())return result
      check(typeof choice==='number' && Number.isInteger(choice) && choice>0 &&
        choice<=identities.length && position<=3 && !this.stopped,'invalid-stream-release')
      const {target}=stream.items[choice-1]
      check(!('kind' in target),'unexpected-flow-target')
      if(advanced!==undefined){
        // The local confirmation only released this step. Reconcile against
        // the fresh, authoritative NEXT snapshot after the native call drains.
        const identity=identities[choice-1]
        check(result && this.checks && this.progress.length===position-1 && stream.current() &&
          'checked' in target && this.satisfied(identity,target.checked) &&
          !this.checks.some(c=>c.identity===identity),'local-ax-not-confirmed')
        const step=Object.freeze({op:'ensure' as const,label:target.label,checked:target.checked})
        this.attempted.add(JSON.stringify(['AXCheckBox',target.label]))
        this.checks.push({step,identity})
        this.progress.push({...step,status:'verified',revision:this.captured})
        check(this.verifiedPlan(),'local-ax-unverified')
        result.progress=[...this.progress]
        this.report('progress')
        continue
      }
      const match=[...this.refs].find(([,row])=>row.identity===identities[choice-1] &&
        row.enabled && !row.sheet && ('checked' in target ?
          row.op==='ensure' && row.checked===!target.checked : row.op==='type' && stream.complete))
      check(match,'stream-target-changed')
      result=yield* this.execute({op:'plan',rev:this.rev,steps:[
        'checked' in target ? {op:'ensure',ref:match[0],checked:target.checked}
          : {op:'type',ref:match[0],text:target.text}
      ]},true)
      if(result.status!=='verified'||!this.verifiedPlan())throw Error('stream-unverified')
    }
    throw Error('stream-overflow')
  }

  *execute(command: Command | Batch,continuation=false): Generator<Request, Finish & {progress?:Progress[]}, unknown> {
    const previous=continuation?this.checks:undefined
    this.checks=undefined
    if (!this.grant.dynamic) {
      check(command.op!=='plan','dynamic-mode-required')
      return yield* this.run(command)
    }
    if (command.op!=='plan') {
      check(command.op==='observe' || command.op==='stop','dynamic-plan-required')
      const result = yield* this.run(command)
      if (command.op==='observe') this.report('observed')
      return {...result,progress:[...this.progress]}
    }
    const sequence=this.grant.button?.next
    batch(command,!!sequence)
    if(sequence)check(!this.progress.length && command.steps.length===2 && command.steps[0].op==='click' &&
      command.steps[1].op==='ensure' && command.steps[1].checked===sequence.checked,'ordered-button-checkbox-required')
    else if(this.grant.button)check(!this.progress.length && command.steps.length===1 &&
      command.steps[0].op==='click','single-click-required')
    check(command.rev===this.rev && this.progress.length+command.steps.length<=12,'expired-or-oversize-plan')
    const targets=command.steps.map(step=>{
      const t=this.refs.get(step.ref)
      check(t && t.op===step.op,'invalid-candidate')
      check(!this.attempted.has(JSON.stringify([t.role,t.label])),'repeated-target')
      if (step.op==='type') check(this.grant.task.includes(step.text)||this.grant.allowTitle?.(step.text,t.label)===true,'text-outside-task')
      return t
    })
    if(sequence && this.grant.button)return yield* this.executePair(this.grant.button,sequence,targets,command)
    if((!this.progress.length||previous) && command.steps.every(s=>s.op==='ensure'||(s.op==='type'&&command.steps.length===1))){
      this.checks=[...(previous??[]),...command.steps.map((s,i)=>{
        const {identity,label}=targets[i]
        if(s.op==='click')throw Error('invalid-receipt')
        const step:ReceiptStep=s.op==='ensure'?{op:s.op,label,checked:s.checked}:{op:s.op,label,text:s.text}
        return {identity,step:Object.freeze(step)}
      })]
    }
    this.remaining=targets.map((t,i)=>({op:command.steps[i].op,label:t.label}))
    this.report('planned')
    let result: Finish | undefined
    for (const [i,step] of command.steps.entries()) {
      const prior=targets[i]
      const live=[...this.refs].find(([,t])=>t.identity===prior.identity &&
        t.op===step.op && t.checked===prior.checked)
      if (!live) {
        this.remaining=[]
        this.report('changed')
        return {status:'target-changed',view:result?.view,progress:[...this.progress]}
      }
      result=yield* this.run({...step,ref:live[0],rev:this.rev})
      this.progress.push({op:step.op,label:prior.label,status:result.status,revision:this.captured,
        ...(result.effect?{effect:result.effect}:{}),
        ...(step.op==='ensure' && result.status==='verified' ? {checked:step.checked} : {})})
      this.remaining=result.status==='verified' ? this.remaining.slice(1) : []
      // One checkbox may reset another. Earlier successful reads are historical facts,
      // not proof that the entire requested set still holds in the final AX view.
      if(result.status==='verified' && !this.remaining.length && this.checks && this.checks.length>1 && !this.verifiedPlan()){
        this.report('changed')
        return {status:'prior-target-changed',view:result.view,progress:[...this.progress]}
      }
      this.report(result.status==='target-changed'?'changed':'progress')
      if (result.status!=='verified') break
    }
    return {...result!,progress:[...this.progress]}
  }

  // Both references come from one model plan. Only identities survive the
  // fresh read. No branch may repeat a write or run another plan on a miss.
  private *executePair(button:ButtonTarget,next:NonNullable<ButtonTarget['next']>,targets:Target[],command:Batch):
      Generator<Request,Finish & {progress:Progress[]},unknown>{
    const [first,box]=targets
    const match=(a:Target,b:Target)=>a.identity===b.identity && a.checked===b.checked &&
      a.enabled && !a.sheet && a.op===b.op && !!a.token
    check(first.label===button.label&&first.role==='AXButton'&&box.label===next.label&&
      box.role==='AXCheckBox'&&box.checked===!next.checked,'button-pair-target-mismatch')
    this.remaining=[{op:'click',label:first.label},{op:'ensure',label:box.label}]
    this.report('planned')
    const read={name:readName,args:{...this.window,include_screenshot:false}}
    this.expire()
    const raw=yield read
    this.capture(raw)
    const resolve=(target:Target)=>[...this.refs].find(([,t])=>match(t,target))
    const [buttonRow,boxRow]=[resolve(first),resolve(box)]
    const before=buttonSample(raw,button,this.previous)
    const pending=prepareButtonPair(before,next)
    check(buttonRow&&boxRow&&pending,'invalid-pair-precondition')
    const allowed=(row:Target,ref:string,i:number)=>this.grant.allow(
      Object.freeze({...command.steps[i],ref,rev:this.rev}),Object.freeze({label:row.label,role:row.role}))===true
    check(allowed(buttonRow[1],buttonRow[0],0)&&allowed(boxRow[1],boxRow[0],1),'outside-grant')
    const click=(t:Target)=>({name:actions[0],args:{...this.window,element_token:t.token}})
    this.expire()
    this.attempted.add(JSON.stringify([first.role,first.label]))
    this.pending={op:'click',role:first.role,label:first.label}
    this.buttonWatch=pending
    const delivered=yield click(buttonRow[1])
    this.buttonWatch=undefined
    const snapshot=yield read
    let view=this.capture(snapshot)
    const local=pending.local==='confirmed' &&
      (pending.observed==='linked-state'||pending.observed==='button-state')
    const after=buttonSample(snapshot,button,this.previous)
    let effect:ButtonEffect=delivered===true?reconcileButton(pending,pairEffect(before,after,local)):'receipt'
    let ok=confirmedButton(effect) && (!pending.local || local) && !pending.invalidated
    if(ok && !pending.local){
      // Serial path. The first NEXT readback is the fresh preflight for
      // step two. It must still prove both the first effect and an idle box.
      const fresh=resolve(box)
      if(fresh && allowed(fresh[1],fresh[0],1)){
        this.pending={op:'ensure',role:box.role,label:box.label,checked:!next.checked}
        this.expire()
        const sent=yield {...click(fresh[1]),serialAfter:effect}
        const last=yield read
        view=this.capture(last)
        const final=buttonSample(last,button,this.previous)
        ok=sent===true && pairEffect(before,final,true)===effect &&
          !!after && !!final && after.ids.snapshot!==final.ids.snapshot &&
          !final.ids.tokens.some(t=>after.ids.tokens.includes(t))
        if(!ok)effect=sent===true?'unstable':'receipt'
      }else ok=false
    }
    if(!ok&&confirmedButton(effect))effect='unstable'
    this.remaining=[]
    if(ok){
      this.progress.push({op:'click',label:first.label,status:'verified',revision:this.rev,effect})
      this.report('progress')
      this.progress.push({op:'ensure',label:box.label,checked:next.checked,status:'verified',revision:this.rev})
      this.report('progress')
    }else this.report('changed')
    return {status:ok?'verified':'delivered-unverified',effect,view,progress:[...this.progress]}
  }

  *run(command: Command): Generator<Request, Finish, unknown> {
    check(!this.stopped, 'stopped')
    if (command.op === 'stop') { this.stop(); return { status: 'stopped' } }
    this.pending = undefined
    let old: Target | undefined
    if ('ref' in command) {
      old = this.refs.get(command.ref)
      check(old && this.rev === command.rev, 'stale-or-foreign-ref')
    }
    const read = { name: readName, args: { ...this.window, include_screenshot: false } }
    for (let attempt = 0; attempt < 3; attempt++) {
      this.expire()
      const before=yield read
      const view = this.capture(before, 'label' in command ? command.label : undefined)
      if (command.op === 'observe' || command.op === 'find') return { status: 'observed', view }
      if (command.op === 'wait') {
        const rows = view.rows.filter(r => r.label === command.label)
        if (rows.length === 1 && (command.checked === undefined || command.checked === rows[0].checked))
          return { status: 'matched', view }
        if (view.blocked || attempt === 2) return { status: 'not-matched', view }
        continue
      }
      check(old && 'ref' in command, 'invalid-target')
      const prior = old
      // A fresh pre-read may reveal a reset that happened after the preceding
      // readback, including while the executor was waiting for the next line.
      if(this.checks?.slice(0,this.progress.length).some(({step,identity})=>
        step.op==='ensure' && !this.satisfied(identity,step.checked)))return {status:'target-changed',view}
      const current = [...this.refs.values()].find(x => x.identity === prior.identity)
      if (!current || current.checked !== old.checked || current.op !== old.op) return { status: 'target-changed', view }
      const { label, role, token } = current
      if (command.op === 'assert' || command.op === 'ensure') {
        check(current.checked !== undefined, 'unknown-check-state')
        if (current.checked === command.checked) return { status: 'verified', view }
        if (command.op === 'assert') return { status: 'mismatch', view }
      }
      check(!current.sheet || command.op === 'click', 'sheet-click-only')
      const anchor = { role, label }
      check(this.grant.allow(Object.freeze({...command}), Object.freeze(anchor)) === true, 'outside-grant')
      if (command.op === 'focus' || command.op === 'type') check(editable(role), 'not-editable')
      const args = { ...this.window, element_token: token }
      const write = command.op==='type' && this.grant.directField ? {name:setValue,args:{...args,value:command.text}}
        : command.op === 'type' ? { name: prefix+'type_text', args: { ...args, text: command.text } }
        : command.op === 'key' ? { name: prefix+'press_key', args: { ...args, key: command.key } }
        : command.op === 'scroll' ? { name: prefix+'scroll', args: { ...args, direction: command.direction, amount: command.amount } }
        : { name: prefix+'click', args }
      this.expire()
      if (this.dynamic) this.attempted.add(JSON.stringify([role,label]))
      this.pending = {op:command.op,role,label,...(current.checked===undefined?{}:{checked:current.checked})}
      const button=this.grant.button
      if(button)check(command.op==='click'&&role==='AXButton'&&button.label===label&&!current.sheet,'unexpected-button')
      const sample=button&&buttonSample(before,button,this.previous)
      const early=this.buttonWatch=button&&pendingButton(sample)
      const receipt=yield write
      this.buttonWatch=undefined
      check(!this.stopped, 'stopped')
      this.intent = anchor
      const readback=yield read
      const after = this.capture(readback, undefined, command.op === 'type' ? command.text : undefined, current)
      if(button){
        const first=buttonSample(readback,button,this.previous)
        let effect:ButtonEffect=receipt===true?buttonEffect(sample,first):'receipt'
        let latest=after
        if(effect==='unchanged' && button.followup && !early?.observed){
          // The host either resumes with no data on timeout or authorizes
          // exactly this same-window read when a later AX event arrives.
          const followup=yield {...read,afterButtonChange:true}
          if(followup!==undefined){
            this.expire()
            latest=this.capture(followup)
            const last=buttonSample(followup,button,this.previous)
            effect=buttonEffect(sample,last)
            if(effect!==buttonEffect(first,last))effect='unstable'
          }
        }
        effect=reconcileButton(early,effect)
        return {status:confirmedButton(effect)?'verified':'delivered-unverified',effect,view:latest}
      }
      const found = [...this.refs.values()].find(x => x.identity === current.identity)
      const typed = command.op==='type' && (this.grant.dynamic ? after.typed : found?.textMatches)
      const status = typed ? 'verified'
        : command.op !== 'ensure' ? 'delivered-unverified'
        : found?.checked === command.checked ? 'verified' : 'unconfirmed'
      return { status, view: after }
    }
    throw Error('observation-limit')
  }
}
