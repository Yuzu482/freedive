import {invalid, object, type Protocol} from './protocol.js'

// A selection must fit in one visible block. Never splice instruction
// fragments across blocks or expose thinking, signatures or tool inputs.
type Phase = 'start' | 'between' | 'thinking' | 'redacted_thinking' | 'text' | 'end' | 'stop' | 'closed'

export function anthropic(model:string, prompt:string, maxTokens:number):Protocol {
  let phase:Phase = 'start'
  let index = 0, visible = false
  function text(value:unknown) {
    if (typeof value !== 'string') throw invalid()
    if (value) visible = true
    return value || undefined
  }
  return {
    body: {model, max_tokens:maxTokens, stream:true, messages:[{role:'user', content:prompt}]},
    accept(data, event) {
      if (!object(data) || phase === 'closed' || (event !== undefined && event !== data.type)) throw invalid()
      const {type, message, content_block:block, delta} = data
      if (type === 'ping') return
      if (type === 'message_start' && phase === 'start') {
        if (!object(message) || message.role !== 'assistant' || message.stop_reason != null ||
            !Array.isArray(message.content) || message.content.length) throw invalid()
        phase = 'between'
        return
      }
      if (type === 'content_block_start' && phase === 'between' && data.index === index && object(block)) {
        if (block.type === 'text') {
          phase = 'text'
          return text(block.text)
        }
        if (block.type === 'thinking' && typeof block.thinking === 'string') phase = 'thinking'
        else if (block.type === 'redacted_thinking' && typeof block.data === 'string') phase = 'redacted_thinking'
        else throw invalid()
        return
      }
      if (type === 'content_block_delta' && data.index === index && object(delta)) {
        if (phase === 'text' && delta.type === 'text_delta') return text(delta.text)
        if (phase === 'thinking' && delta.type === 'thinking_delta' && typeof delta.thinking === 'string') return
        if (phase === 'thinking' && delta.type === 'signature_delta' && typeof delta.signature === 'string') return
      }
      if (type === 'content_block_stop' && data.index === index &&
          (phase === 'text' || phase === 'thinking' || phase === 'redacted_thinking')) {
        phase = phase === 'text' ? 'end' : 'between'
        index++
        return
      }
      if (type === 'message_delta' && phase === 'end' && visible && object(delta) &&
          delta.stop_reason === 'end_turn' && delta.stop_details == null && delta.stop_sequence == null) {
        phase = 'stop'
        return
      }
      if (type === 'message_stop' && phase === 'stop') {
        phase = 'closed'
        return
      }
      throw invalid()
    },
    finish() {
      if (phase !== 'closed') throw invalid()
    },
  }
}
