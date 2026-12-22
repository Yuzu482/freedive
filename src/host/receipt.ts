import type { Destination } from './desktop-task.js'
import type { FocusSource } from './focus.js'

/** Deliberately contains no window, control, text, token or task identifiers. */
export type ReceiptUpdate = Readonly<{
  index:number
  phase:'waiting'|'window-changed'|'checkbox-observed'|'received'|'verified'|'unverified'|'interrupted'
  elapsedMs:number
  preparedMs?:number
}>
export type ReceiptStep = Readonly<{label:string} & (
  {op:'ensure',checked:boolean} | {op:'type',text:string}
)>
export type ReceiptPlan = Readonly<{
  instruction:string
  window:Destination
  steps:readonly ReceiptStep[]
}>
export type ReceiptPolicy = {
  /** Only consider finishing the turn. This callback never proposes or approves writes. */
  finishOnVerified?: false | 'simple' | ((plan:ReceiptPlan, signal:AbortSignal)=>boolean|Promise<boolean>)
  /** Opt in to at most three read-only samples of the already pinned AX checkbox. */
  observePendingCheckbox?: boolean
  onReceipt?:(update:ReceiptUpdate)=>void
}

const shortName=(x:string)=>/^[\p{L}\p{N}][\p{L}\p{N} _.-]{0,63}$/u.test(x) &&
  x.trim()===x && !/ (?:and|in|和|中的|的) /iu.test(x)

// Recognize a whole instruction, never a substring or a model's assertion of completion.
// No command or input value is inferred here. The executor has already made its plan.
export function simpleReceipt({instruction,window:{title},steps}:ReceiptPlan):boolean {
  if(!shortName(title)||!steps.length||steps.length>3||steps.some(s=>!shortName(s.label)))return false
  const goal=instruction.trim().replace(/[。.]$/u,'').replace(/^(?:请(?:帮我)?|帮我|[Pp]lease )\s*/u,'')
  const first=steps[0]
  if(first.op==='type'){
    if(steps.length!==1||!first.text||/[“”"\r\n]/u.test(first.text))return false
    return goal==='在'+title+'的'+first.label+'中输入“'+first.text+'”' ||
      goal==='在 '+title+' 的 '+first.label+' 中输入“'+first.text+'”' ||
      goal==='Type "'+first.text+'" into '+first.label+' in '+title
  }
  const verb=first.checked?'勾选':'取消勾选'
  if(steps.length===2 && steps[1].op==='type'){
    const draft=steps[1]
    return !!draft.text && !/[“”"\r\n]/u.test(draft.text) &&
      goal==='先'+verb+' '+title+' 的 '+first.label+'，再在同一窗口的 '+draft.label+' 中输入“'+draft.text+'”'
  }
  if(steps.some(s=>s.op!=='ensure'||s.checked!==first.checked))return false
  const labels=steps.map(s=>s.label)
  const targets=labels.join('、')
  const english=(first.checked?'Check ':'Uncheck ')+labels.join(' and ')+' in '+title
  if(goal===english)return true
  const input=first.checked?goal.replace(/[。，](?:如果|若)已勾选[，]?(?:则)?(?:不要重复操作|跳过)$/u,''):goal
  for(const space of ['',' ']){
    for(const particle of ['的','中的']){
      const prefix=verb+space+title+space+particle+space
      if(input===prefix+targets || (steps.length===2 && input===prefix+labels.join(' 和 ')))return true
    }
    if(input==='在'+space+title+space+'中'+verb+space+targets)return true
  }
  return false
}

/** One native write. Observation and preparation run alongside NEXT, never ahead of approval.
 * No waiting for hints, no NEXT reads and no substitute for the authoritative readback. */
export class ReceiptWait {
  private readonly start=performance.now()
  private readonly abort=new AbortController()
  private detach:(()=>void)[]=[]
  private phase:ReceiptUpdate['phase']='waiting'
  private preparedMs?:number
  private ticket?:object
  private readonly policy:ReceiptPolicy
  private readonly index:number

  constructor(policy:ReceiptPolicy,index:number){
    this.policy=policy
    this.index=index
  }
  private emit(phase:ReceiptUpdate['phase']){
    this.phase=phase
    const update=Object.freeze({index:this.index,phase,elapsedMs:performance.now()-this.start,
      ...(this.preparedMs===undefined?{}:{preparedMs:this.preparedMs})})
    try{void Promise.resolve(this.policy.onReceipt?.(update)).catch(()=>{})}catch{/* diagnostics only */}
  }
  private release(){
    for(const stop of this.detach.splice(0))try{stop()}catch{/* no authority over NEXT */}
  }
  begin(focus:FocusSource|undefined,window:Destination,plan:ReceiptPlan|undefined,
        checkbox?:{id:string,allowed:()=>boolean},exactFlow=false){
    const {signal}=this.abort
    this.ticket=focus?.current()
    this.emit('waiting')
    if(signal.aborted)return
    try{
      if(this.ticket && focus?.subscribe && focus.revision && this.policy.onReceipt){
        const version=focus.revision(window.pid,window.window_id)
        if(version!==undefined)this.detach.push(focus.subscribe(()=>{
          if(signal.aborted || this.phase!=='waiting' || focus.current()!==this.ticket)return
          const revision=focus.revision?.(window.pid,window.window_id)
          if(revision!==undefined && revision!==version)this.emit('window-changed')
        }))
      }
      if(this.ticket && checkbox && focus?.watchCheckbox && this.policy.observePendingCheckbox===true &&
         this.policy.onReceipt){
        const allowed=()=>!signal.aborted && (this.phase==='waiting'||this.phase==='window-changed') &&
          focus.current()===this.ticket && checkbox.allowed()
        this.detach.push(focus.watchCheckbox(window.pid,window.window_id,checkbox.id,allowed,()=>{
          if(allowed())this.emit('checkbox-observed')
        }))
      }
    }catch{this.release()}
    const prepare=this.policy.finishOnVerified
    // An exact flow already has a host-checked instruction. Completion
    // still requires the final, verified native + NEXT postcondition.
    if(exactFlow && prepare==='simple')this.preparedMs=performance.now()-this.start
    if(plan&&prepare){
      // Defer until the native call has been forwarded. A late answer is a miss.
      void Promise.resolve().then(()=>{
        if(signal.aborted)return false
        return prepare==='simple'?simpleReceipt(plan):prepare(plan,signal)
      }).then(ok=>{if(ok===true && !signal.aborted)this.preparedMs=performance.now()-this.start}).catch(()=>{})
    }
  }
  receive(){
    if(!['waiting','window-changed','checkbox-observed'].includes(this.phase))return
    this.release()
    this.emit('received')
  }
  settle(verified:boolean,focus:FocusSource|undefined){
    if(this.phase!=='received')return false
    this.emit(verified?'verified':'unverified')
    const finish=verified && this.preparedMs!==undefined && (!focus || (!!this.ticket && focus.current()===this.ticket))
    this.abort.abort()
    return finish
  }
  stop(){
    if(this.abort.signal.aborted)return
    this.abort.abort()
    this.release()
    this.emit('interrupted')
  }
}
