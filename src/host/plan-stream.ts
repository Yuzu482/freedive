import type { AssistantStreamFrame } from '@deepseek-ai/dsh-agent'

export type PlanFormat = 'batch' | 'lines'
export interface PlanSample {
  readonly event: 'start' | 'thinking' | 'thought-end' | 'part' | 'record' | 'closed' | 'finish' | 'end' | 'invalid'
  readonly at: number
  readonly part: number
  readonly size?: number
  readonly ordinal?: number
  readonly choice?: number
}
export type PlanReporter = (sample:PlanSample) => void

// Parse the entire prefix atomically before reporting any new records.
// Only a successful final response may omit the last line feed.
function lines(text:string, count:number, final:boolean): string | undefined {
  if (text.length>12) return
  let code=''
  for (let i=0; i<text.length; i+=4) {
    if(i/4>=count)return
    const line=text.slice(i,i+4)
    if (line[0]!==String(i/4+1) || (line.length>=2 && line[1]!==':')) return
    if (line.length>=3 && (!/^[1-9]$/.test(line[2]) || +line[2]>count || code.includes(line[2]))) return
    if (line.length===4 && line[3]!=='\n') return
    if (line.length===4 || (final && line.length===3)) code+=line[2]
    else if (final) return
  }
  return code
}

/** Called only on a completed planning turn, never from the stream observer. */
export function finalPlan(raw:string, format:PlanFormat, count:number) {
  const code=format==='lines' ? lines(raw,count,true) : raw.trim()
  if (code && /^[1-9]{1,3}$/.test(code) && new Set(code).size===code.length
    && [...code].every(d=>+d<=count)) return code
}

/** Single attempt, bounded, observation only. No executor, queue or native identifiers. */
export class PlanStream {
  private attempt?: string
  private revision=0
  private index=0
  private block?: number
  private reasoning?: number
  private nextBlock=0
  private text=''
  private closed=false
  private finished=false
  private ended=false
  private invalid=false
  private part=0
  private reported=0
  private format:PlanFormat
  private count:number
  private report:PlanReporter

  constructor(format:PlanFormat, count:number, report:PlanReporter) {
    this.format=format
    this.count=count
    this.report=report
  }

  private emit(event:PlanSample['event'], fields:Partial<PlanSample>={}) {
    const sample=Object.freeze({event,at:performance.now(),part:this.part,...fields})
    try { void Promise.resolve(this.report(sample)).catch(()=>{}) } catch { /* telemetry only */ }
  }

  private reject() {
    this.invalid=true
    this.emit('invalid')
  }

  matches(raw:string) { return this.ended && !this.invalid && this.text===raw }

  push(frame:AssistantStreamFrame) {
    if (this.invalid) return
    if (this.ended) return this.reject()
    if (frame.type==='start') {
      if (this.attempt!==undefined || !frame.attemptId || !Number.isSafeInteger(frame.revision)
        || frame.revision<1) return this.reject()
      this.attempt=frame.attemptId
      this.revision=frame.revision
      return this.emit('start')
    }
    if (!this.attempt || frame.attemptId!==this.attempt || frame.revision!==++this.revision
      || frame.index!==this.index) return this.reject()
    if (frame.type==='end') {
      this.ended=true
      if (!this.finished || frame.outcome.kind!=='committed' || frame.outcome.eventType!=='assistant/message')
        return this.reject()
      return this.emit('end')
    }
    this.index++
    const c=frame.chunk
    if (this.finished) return this.reject()
    if (c.type==='block-start') {
      if (this.reasoning!==undefined || c.index!==this.nextBlock++ || this.block!==undefined)
        return this.reject()
      if (c.blockType==='reasoning') {
        this.reasoning=c.index
        return this.emit('thinking')
      }
      if (c.blockType!=='text') return this.reject()
      this.block=c.index
    } else if (c.type==='reasoning-delta') {
      // Only check framing. Never inspect or forward the reasoning content.
      if(this.reasoning===undefined || c.index!==this.reasoning)return this.reject()
    } else if (c.type==='text-delta') {
      if (this.block===undefined || this.closed || c.index!==this.block || this.text.length+c.text.length>32) return this.reject()
      if (!c.text) return
      this.part++
      this.text+=c.text
      this.emit('part',{size:c.text.length})
      if (this.format==='lines') {
        const code=lines(this.text,this.count,false)
        if (code===undefined) return this.reject()
        while (this.reported<code.length) {
          const choice=+code[this.reported++]
          this.emit('record',{ordinal:this.reported,choice})
        }
      }
    } else if (c.type==='block-end') {
      if (c.block.type==='reasoning') {
        if(this.reasoning===undefined || c.index!==this.reasoning)return this.reject()
        this.reasoning=undefined
        return this.emit('thought-end')
      }
      if (c.block.type!=='text' || this.closed || c.index!==this.block || c.block.text!==this.text) return this.reject()
      // A closed block can no longer repair a partial line. Revoke pending
      // candidates immediately, even if the provider has not finished the turn.
      if(this.format==='lines' && !finalPlan(this.text,'lines',this.count))return this.reject()
      this.closed=true
      this.emit('closed')
    } else if (c.type==='finish') {
      if (!this.closed || c.reason.kind!=='stop') return this.reject()
      this.finished=true
      this.emit('finish')
    } else if (c.type!=='usage') return this.reject()
  }
}
