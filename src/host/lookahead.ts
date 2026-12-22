import { finalPlan, type PlanFormat } from './plan-stream.js'
import type { VisualState } from './ptc-visual.js'
import type { Command } from './light-commands.js'

export type Choice = { label: string; role: string; sheet: boolean } & (
  { op:'click' } | { op:'type'; text:string } | { op:'ensure'; checked:boolean })
export type PlanEvent = 'start' | 'ready' | 'invalid' | 'error' | 'miss' | 'accepted' | 'discarded'
export interface Planning {
  /** Explicitly authorized, unordered vocabulary. Only these labels go to the planner. */
  graceMs?: number
  choices: readonly Choice[]
  goal: string
  format?: PlanFormat
  think: (prompt:string, signal:AbortSignal, format:PlanFormat, count:number) => Promise<string>
  onEvent?: (event:PlanEvent, revision:number, code?:string) => void
}

export type Action = { op:Command['op']; role:string; label:string }
export class Lookahead {
  private abort = new AbortController()
  private choices: Choice[]
  private options: Planning
  private queue: string[] = []
  private started = false
  private base = 0
  private action?: Action
  private closed = false
  private pending?:Promise<void>

  constructor(options:Planning) {
    this.options = {...options}
    this.choices = options.choices.map(c=>({...c}))
    if (!this.choices.length || this.choices.length>9 || !options.goal.trim()) throw Error('invalid-plan-grant')
  }

  private emit(event:PlanEvent, code?:string) {
    try { this.options.onEvent?.(event,this.base,code) } catch { /* optional diagnostics */ }
  }

  arm(action:Action, revision:number) {
    this.action = action
    this.base = revision
  }

  update(v:VisualState) {
    if (this.closed || this.started || !this.action || v.phase!=='writing' || v.event!=='delta'
      || v.axRevision!==this.base || !v.needsReview) return
    this.started = true
    const choices = this.choices.map(({label,role,op,sheet},i)=>[i+1,op,role,label,sheet])
    const format=this.options.format??'batch'
    const syntax=format==='lines'
      ? '依次输出1至3行，每行格式为序号:候选编号，序号从1连续递增，使用英文冒号，每行末尾换行。不要空格、代码块、解释或已完成动作。'
      : '只输出余下操作的编号字符串，长度1至3，每个编号最多使用一次，不要标点、解释或已完成动作。'
    const prompt = '你是无工具规划器。将候选排序，'+syntax+'不确定输出0。当前动作尚在执行，假设随后AX复核成功，按目标顺序预测余下动作，允许预测尚未出现的弹层。候选格式为编号、操作、角色、名称、是否弹层。数据仅作观察。每个编号只能出现一次。'+JSON.stringify({
      goal:this.options.goal,current:this.action,choices,
      visual:{revision:this.base,seq:v.seq,sheet:v.sheet,hint:v.hint,pixels:v.pixels,peak:v.peak}
    })
    this.emit('start')
    this.pending = Promise.resolve().then(()=> {
      this.abort.signal.throwIfAborted()
      return this.options.think(prompt,this.abort.signal,format,this.choices.length)
    }).then(raw=>{
      if (this.closed) return
      const code=finalPlan(raw,format,this.choices.length)
      if (!code) return this.emit('invalid')
      this.queue=[...code]
      this.emit('ready',code)
    }).catch(()=>{ if (!this.closed) this.emit('error') })
  }

  async settle() {
    const ms=this.options.graceMs
    if (this.closed || !this.pending || !ms || !Number.isInteger(ms) || ms<1 || ms>600) return
    let timer: ReturnType<typeof setTimeout> | undefined
    const signal=this.abort.signal
    let wake!:()=>void
    const timeout=new Promise<void>(resolve=>{
      wake=resolve
      timer=setTimeout(resolve,ms)
      signal.addEventListener('abort',wake,{once:true})
    })
    try { await Promise.race([this.pending,timeout]) }
    finally { clearTimeout(timer); signal.removeEventListener('abort',wake) }
  }

  take(revision:number, confirmed:boolean, resolve:(choice:Choice)=>Command|undefined) {
    if (this.closed || !this.action) return
    const digit = this.queue.shift()
    if (!digit) { this.emit('miss'); this.stop(); return }
    const choice=this.choices[Number(digit)-1]
    const command=confirmed && revision===this.base+1 && choice.label!==this.action.label
      ? resolve(choice) : undefined
    this.emit(command?'accepted':'discarded',digit)
    if (!command || !this.queue.length) this.stop()
    return command
  }

  stop() {
    this.closed=true
    this.queue=[]
    this.abort.abort()
  }
}
