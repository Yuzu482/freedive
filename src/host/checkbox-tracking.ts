import {createHash,randomUUID} from 'node:crypto'
import {validObservation,type NextObservation} from './next-observer.js'
import type {AxElement} from './control-base.js'
import type {CheckboxObservation, FocusSource, FocusTarget} from './focus.js'
import type {CheckboxIntent, StreamExecution} from './stream-execution.js'

type Box=CheckboxObservation['boxes'][number]
type Scope={pid:number,window_id:number,title:string}
type Proof={snapshot:WeakRef<object>,request:CheckboxObservation,revision:number}
type Layout=Map<string,{slot:string,signature:string}>

// No fuzzy matching. Require a permutation of all distinct checkbox slots
// with unchanged control names, actions and unrelated checkbox values.
function layoutOf(raw:NextObservation,targets:readonly CheckboxIntent[]):Layout|undefined{
  const layout:Layout=new Map()
  const slots=new Set<string>()
  for(const e of raw.elements){
    if(e.role!=='AXCheckBox')continue
    if(!e.frame || !e.label || layout.has(e.label) || !e.enabled || !e.actions?.includes('AXPress') ||
       !['0','1'].includes(e.value??''))return
    const {x,y,w,h}=e.frame
    if(![x,y,w,h].every(Number.isFinite) || w<=0 || h<=0)return
    const slot=JSON.stringify([x,y,w,h])
    if(slots.has(slot))return
    slots.add(slot)
    const signature=JSON.stringify([e.subrole,e.actions,targets.some(t=>t.label===e.label)?null:e.value])
    layout.set(e.label,{slot,signature})
  }
  return layout
}

function permutation(previous:Layout|undefined,next:Layout|undefined,remaining:readonly CheckboxIntent[]){
  if(!previous || !next || next.size!==previous.size)return []
  const slots=new Set([...previous.values()].map(v=>v.slot))
  for(const [name,{slot,signature}] of next){
    if(previous.get(name)?.signature!==signature || !slots.delete(slot))return []
  }
  return remaining.map(t=>t.label).filter(name=>previous.get(name)?.slot!==next.get(name)?.slot)
}

function requireMatch(ok:unknown):asserts ok {
  if(!ok)throw Error('stream-continuity-lost')
}

// Keep non-executable fingerprints. Neither a preview nor a previous read
// may supply the token used by a new preflight.
const fingerprint=(id:string)=>createHash('sha256').update(id).digest('base64url')
export function fingerprints(value:NextObservation) {
  return {snapshot:fingerprint(value.snapshot_id),tokens:value.elements.flatMap(e=>
    'element_token' in e && typeof e.element_token==='string' && e.element_token?[fingerprint(e.element_token)]:[])}
}

/**
 * Per-stream continuity proof for a bounded, explicitly ordered checkbox task.
 * A native handle never leaves the focus helper. The only identity translated
 * here is the layout identity, and only for the particular AX read it verified.
 */
export class CheckboxTracking {
  private readonly key=randomUUID()
  private readonly seen=new Set<string>()
  private readonly tokens=new Set<string>()
  private proof?:Proof
  private closed=false
  private readonly initial=new Map<string,string>()
  private readonly signatures=new Map<string,string>()
  private readonly layout=new Map<string,string>()
  private count=0
  private readonly advanced=new Map<number,number>()
  get localCount(){return this.advanced.size}
  // These are consumed planner choices, never AX tokens. They become progress
  // only after a full NEXT read has independently verified their final states.
  localChoice(position:number){return this.advanced.get(position)}
  get pendingRevision(){return this.count%2===1 && this.current()?this.proof?.revision:undefined}
  expected(completed:number){
    const p=this.proof
    if(!p || this.pendingRevision===undefined || !p.request.coverage ||
       completed<1 || completed>this.boxes.length || !Number.isInteger(completed))return
    const boxes=Object.freeze(p.request.boxes.map((b,i)=>Object.freeze({
      ...b,checked:i<completed?this.boxes[i].checked:b.checked
    })))
    return Object.freeze({...p.request,boxes,completed})
  }
  recordLocal(position:number,choice:number){
    requireMatch(this.pendingRevision!==undefined && position===Math.ceil(this.count/2)+this.localCount+1 &&
      position<=this.boxes.length && Number.isInteger(choice) && choice>0 && ![...this.advanced.values()].includes(choice))
    this.advanced.set(position,choice)
  }
  private previous?:Layout
  private rebound=false
  get didRebind(){return this.rebound}

  static create(stream?:StreamExecution,source?:FocusSource){
    const boxes=stream?.trackedCheckboxes
    if(!stream || !boxes || !source?.trackCheckboxes || !source.forgetCheckboxes ||
       !source.probe || !source.revision)return
    const ticket=source.current()
    if(!ticket)return
    return new CheckboxTracking(stream.target,boxes,source,ticket)
  }
  private readonly target:Scope
  private readonly boxes:readonly CheckboxIntent[]
  private readonly focus:FocusSource
  private readonly ticket:FocusTarget
  private constructor(target:Scope,boxes:readonly CheckboxIntent[],focus:FocusSource,ticket:FocusTarget){
    this.target=target
    this.boxes=boxes
    this.focus=focus
    this.ticket=ticket
  }

  private current(){
    const {pid,window_id,title}=this.target
    return !this.closed && this.focus.current()===this.ticket && this.ticket.pid===pid &&
      this.ticket.window_id===window_id && this.ticket.title===title
  }
  private async match(request:CheckboxObservation,revision:number){
    const {pid,window_id}=this.target
    const valid=()=>this.current() && this.focus.revision?.(pid,window_id)===revision
    return valid() && await this.focus.trackCheckboxes?.(pid,window_id,request)===true && valid()
  }
  excludePreview(ids:ReturnType<typeof fingerprints>){
    requireMatch(!this.closed && !this.seen.size)
    this.seen.add(ids.snapshot)
    for(const token of ids.tokens)this.tokens.add(token)
  }
  async confirm(){
    const p=this.proof
    return !!p && await this.match(p.request,p.revision) && p===this.proof
  }

  // Observe the first real preflight, then each readback and next preflight.
  // The speculative preview is never enough evidence to mint an identity.
  async observe(raw:unknown,done:number){
    this.proof=undefined
    this.rebound=false
    const {pid,window_id,title}=this.target
    const revision=this.focus.revision?.(pid,window_id)
    requireMatch(this.current() && revision!==undefined && validObservation(raw) &&
      raw.pid===pid && raw.window_id===window_id && 'window_title' in raw && raw.window_title===title &&
      done===Math.ceil(this.count/2)+this.localCount && this.count+2*this.localCount<2*this.boxes.length)
    const ids=fingerprints(raw)
    requireMatch(!this.seen.has(ids.snapshot) && new Set(ids.tokens).size===ids.tokens.length)
    this.seen.add(ids.snapshot)
    const start=this.count===0
    const next=new Map<string,string>()
    let moved=0
    const boxes=this.boxes.map(({label,checked},i):Box=>{
      const matches=raw.elements.filter(e=>e.label===label && e.role==='AXCheckBox')
      const e=matches[0]
      const value=i<done?checked:!checked
      requireMatch(matches.length===1 && e.enabled===true && e.value===(value?'1':'0') &&
        e.actions?.includes('AXPress') && !/Secure|Password/i.test(e.subrole??'') &&
        'element_token' in e && typeof e.element_token==='string' && e.element_token &&
        !this.tokens.has(fingerprint(e.element_token)) && e.frame)
      const signature=JSON.stringify([e.subrole,e.actions])
      if(start)this.signatures.set(label,signature)
      requireMatch(this.signatures.get(label)===signature)
      const {x,y,w,h}=e.frame
      requireMatch([x,y,w,h].every(Number.isFinite) && w>0 && h>0)
      const geometry=JSON.stringify([e.parent_index,x,y,w,h])
      if(!start && geometry!==this.layout.get(label))moved++
      next.set(label,geometry)
      return Object.freeze({label,checked:value,x,y,w,h})
    })
    for(const token of ids.tokens)this.tokens.add(token)
    const layout=layoutOf(raw,this.boxes)
    const request=Object.freeze({key:this.key,start,boxes:Object.freeze(boxes),coverage:layout?.size})
    if(!await this.match(request,revision)){
      // The AX server may retire a view's handle when it crosses groups.
      // Never replace a completed control, a live object, or an approval pin.
      const rebind=Object.freeze(permutation(this.previous,layout,this.boxes.slice(done)))
      requireMatch(!start && done>0 && moved && rebind.length &&
        await this.match(Object.freeze({...request,rebind}),revision))
      this.rebound=true
    }
    this.previous=layout
    for(const [label,layout] of next)this.layout.set(label,layout)
    this.count++
    this.proof={snapshot:new WeakRef(raw),revision,request:Object.freeze({...request,start:false})}
    return moved
  }

  identity(snapshot:object,e:AxElement,strict:string){
    if(e.role!=='AXCheckBox' || !e.label || !this.boxes.some(b=>b.label===e.label))return strict
    requireMatch(this.proof?.snapshot.deref()===snapshot && !this.closed)
    if(this.count===1)this.initial.set(e.label,strict)
    const original=this.initial.get(e.label)
    requireMatch(original)
    return original
  }
  close(){
    if(this.closed)return
    this.closed=true
    this.proof=undefined
    this.initial.clear()
    this.signatures.clear()
    this.previous=undefined
    this.layout.clear()
    this.tokens.clear()
    this.seen.clear()
    this.advanced.clear()
    try{this.focus.forgetCheckboxes?.(this.key)}catch{/* local proof is already unusable */}
  }
}
