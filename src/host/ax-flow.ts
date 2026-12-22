import {randomUUID} from 'node:crypto'
import type {DesktopPolicy,DesktopTask} from './desktop-task.js'
import type {Command,Request} from './light-commands.js'
import type {Progress,TaskState} from './dynamic-task.js'
import {fingerprints} from './checkbox-tracking.js'
import {validObservation} from './next-observer.js'
import {PlanGate,type StreamExecution} from './stream-execution.js'
import {nativeTool,roleOf,type FlowIntent,type FlowPlan,type FlowPolicy,type FlowQuery,type FlowFrame} from './flow-plan.js'
import {advanceWhilePending,type FlowAction,type Hooks} from './early-checkbox.js'

function requireProof(ok:unknown):asserts ok{
  if(!ok)throw Error('unconfirmed-control-flow')
}
const op=(step:FlowIntent)=>step.kind==='draft'?'type' as const:'click' as const
const read='cua_driver_native__get_window_state'

/** One approved reversible workflow in an exact window. Transient native
 * evidence can release a step, never publish verified progress. */
export class AxFlow {
  private readonly key=randomUUID()
  private readonly abort=new AbortController()
  private readonly seen=new Set<string>()
  private proof?:{completed:number,revision:number,frames:readonly FlowFrame[],token?:string}
  private readonly progress:Progress[]=[]
  private readonly plan:FlowPlan
  private readonly channel:FlowPolicy
  private readonly policy:DesktopPolicy
  private readonly stream:StreamExecution
  private readonly publish:(state:TaskState)=>void
  private revision=1
  private pins=0
  private original?:{step:FlowIntent,position:number,ref:string,rev:number}
  private local=0
  private complete=false
  get localCount(){return this.local}
  get verified(){return this.complete && this.progress.length===this.plan.steps.length && !this.abort.signal.aborted}
  get length(){return this.plan.steps.length}
  get pendingAction(){
    const step=this.original?.step
    return step && {label:step.label,role:roleOf(step),op:op(step)}
  }
  constructor(stream:StreamExecution,policy:DesktopPolicy,preview:ReturnType<typeof fingerprints>,publish:(state:TaskState)=>void){
    requireProof(stream.flow && policy.axFlow && policy.focus?.revision && policy.focus.subscribe)
    this.plan=stream.flow
    this.stream=stream
    this.policy=policy
    this.channel=policy.axFlow
    this.publish=publish
    for(const id of [preview.snapshot,...preview.tokens])this.seen.add(id)
  }
  private report(phase:TaskState['phase']){
    const remaining=this.plan.steps.slice(this.progress.length).map(s=>({op:op(s),label:s.label}))
    this.publish({phase,revision:this.revision,remaining:phase==='rejected'?[]:remaining,
      candidates:[],progress:this.progress.map(p=>({...p}))})
  }
  rejected(){this.report('rejected')}
  close(){
    this.abort.abort()
    this.proof=this.original=undefined
    this.seen.clear()
    try{this.channel.forget(this.key)}catch{/* No more requests can be made. */}
  }
  private permit(position:number,ref:string,rev:number){
    const step=this.plan.steps[position-1],w=this.stream.target
    const command:Command=step.kind==='draft'?{op:'type',text:step.text,ref,rev}:{op:'click',ref,rev}
    return !this.abort.signal.aborted && (step.kind!=='close'||this.policy.allowSheetButtons===true) &&
      this.policy.allowApp(w)===true && this.policy.allowWindow(w,'read')===true &&
      this.policy.allowWindow(w,'write')===true && this.policy.allowPreview?.(w)===true &&
      this.channel.allow(w,step,position)===true &&
      this.policy.allow(Object.freeze(command),Object.freeze({role:roleOf(step),label:step.label}),w)===true
  }
  authorized(){
    const a=this.original
    return !!a && this.permit(a.position,a.ref,a.rev)
  }
  private query(phase:FlowQuery['phase'],completed:number,signal:AbortSignal,frames?:readonly FlowFrame[],ref?:string){
    const combined=AbortSignal.any([this.abort.signal,signal])
    if(combined.aborted)return Promise.resolve(false)
    return this.channel.check(this.stream.target,Object.freeze({flowKey:this.key,steps:this.plan.steps,
      completed,phase,frames,ref}),combined)
  }
  private version(){
    const w=this.stream.target
    return this.policy.focus?.revision?.(w.pid,w.window_id)
  }
  async confirm(){
    const p=this.proof
    return !!p?.token && this.version()===p.revision && this.authorized() &&
      await this.query('confirm',p.completed,this.abort.signal,p.frames)===true &&
      this.version()===p.revision && this.proof===p && this.authorized()
  }
  // NEXT can flatten a sheet or omit an empty AXValue. Native proof is
  // mandatory for both, even in the serial control. Never use text in the
  // Markdown tree to grant authority.
  async observe(raw:unknown,completed:number){
    this.proof=undefined
    const revision=this.version(),w=this.stream.target
    const after=!!this.original
    requireProof(revision!==undefined && !this.abort.signal.aborted && validObservation(raw) &&
      'window_title' in raw && raw.window_title===w.title && raw.pid===w.pid && raw.window_id===w.window_id &&
      completed===this.pins+this.local+(after?1:0) && completed<=this.length && (after||completed<this.length))
    const ids=fingerprints(raw)
    for(const id of [ids.snapshot,...ids.tokens]){
      requireProof(!this.seen.has(id))
      this.seen.add(id)
    }
    const frames:FlowFrame[]=[]
    function find(label:string,role:string){
      if(!validObservation(raw))throw Error('invalid-control-frame')
      const matches=raw.elements.filter(e=>e.label===label)
      const e=matches[0]
      requireProof(matches.length===1 && e.role===role && e.enabled===true && !/Secure|Password/i.test(e.subrole??'') &&
        'element_token' in e && typeof e.element_token==='string' && !!e.element_token && e.frame)
      const {x,y,w,h}=e.frame
      requireProof([x,y,w,h].every(Number.isFinite) && w>0 && h>0)
      frames.push(Object.freeze({label,x,y,w,h}))
      return e
    }
    const open=this.plan.steps[completed-1]?.kind==='open'
    let token:string|undefined
    for(const [i,s] of this.plan.steps.entries()){
      if('marker' in s){
        const marker=find(s.marker,'AXCheckBox')
        requireProof(marker.value===((i<completed?s.checked:!s.checked)?'1':'0'))
      }
      if(s.kind==='close'&&!open){
        requireProof(!raw.elements.some(e=>e.label===s.label))
        continue
      }
      const e=find(s.label,roleOf(s))
      if(s.kind==='draft'){
        requireProof(!e.subrole && (i<completed?e.value===s.text:e.value===undefined||e.value===''))
      }else requireProof(e.actions?.includes('AXPress'))
      if(i===completed&&!after)token=e.element_token as string
    }
    requireProof((after||token) && this.version()===revision &&
      await this.query(after?'after':'before',completed,this.abort.signal,Object.freeze(frames))===true &&
      this.version()===revision && !this.abort.signal.aborted)
    if(after)this.pins++
    this.proof={revision,completed,frames,token}
    this.revision++
    return 0
  }
  *execute():Generator<Request|PlanGate,{status:string,progress:Progress[]},unknown>{
    const {pid,window_id}=this.stream.target
    const view=()=>({name:read,args:{pid,window_id,include_screenshot:false}})
    this.report('planned')
    while(this.progress.length<this.length){
      const position=this.progress.length+1
      const choice=yield new PlanGate(position)
      requireProof(choice===Number(this.plan.order[position-1]) && this.stream.current())
      const step=this.plan.steps[position-1]
      yield view()
      const p=this.proof
      requireProof(p?.completed===position-1 && p.token && p.revision===this.version())
      this.original={step,position,ref:randomUUID(),rev:p.revision}
      requireProof(this.authorized())
      const token=p.token
      yield {name:nativeTool(step),args:{pid,window_id,element_token:token,...(step.kind==='draft'?{value:step.text}:{})}}
      yield view()
      const final=this.proof
      requireProof(final && final!==p && final.completed===this.pins+this.local &&
        final.completed>=position && final.revision===this.version() &&
        (this.stream.current() || (position===1 && final.completed===1 && this.stream.reconcileFirst)))
      this.original=undefined
      for(let i=position-1;i<final.completed;i++){
        const s=this.plan.steps[i]
        this.progress.push({op:op(s),label:s.label,status:'verified',revision:this.revision})
        this.report('progress')
      }
    }
    requireProof((yield new PlanGate(this.length+1))===undefined && this.stream.complete &&
      this.proof?.revision===this.version() && !this.abort.signal.aborted)
    this.complete=true
    return {status:'verified',progress:this.progress.map(p=>({...p}))}
  }
  async advance(task:DesktopTask,hooks:Hooks,receipt:AbortSignal){
    const p=this.proof,original=this.original
    if(this.channel.accelerate!==true || !p?.token || !original ||
      original.position!==task.dispatchCount || original.position!==p.completed+1)return
    const {pid,window_id}=this.stream.target
    return advanceWhilePending<number,FlowAction>(task,this.policy,hooks,receipt,{
      length:this.length,start:p.revision,
      current:()=>this.proof===p && this.original===original && this.channel.accelerate===true,
      expected:completed=>completed,
      sample:(completed,signal)=>this.query('sample',completed,signal),
      build:(ordinal,revision,ref)=>{
        const {label,kind:mode}=this.plan.steps[ordinal-1]
        return Object.freeze({pid,window_id,ordinal,revision,ref,label,mode})
      },
      valid:a=>task.dispatchCount===a.ordinal-1 && this.permit(a.ordinal,a.ref,a.revision),
      selected:(ordinal,choice)=>this.plan.order[ordinal-1]===String(choice),
      apply:(n,action,signal)=>this.query('apply',n,signal,undefined,action.ref),
      record:(position,choice)=>{
        requireProof(position===task.dispatchCount+1 && this.plan.order[position-1]===String(choice))
        this.local++
      }
    })
  }
}
