import {invalid, object, type Protocol} from './protocol.js'

function unsupported(value: Record<string, unknown>) {
  return value.error != null || value.refusal != null || value.audio != null ||
    value.tool_calls != null || value.tool_call_id != null || value.function_call != null
}

/** A single Chat Completions request. A stop reason alone cannot distinguish
 * a complete stream from an interrupted connection. Require the SSE trailer. */
export function chat(protocol: 'openai' | 'deepseek' | 'compatible',
  model: string, prompt: string, maxTokens: number, thinking = false): Protocol {
  let stopped = false, done = false, usage = false, visible = false
  let identity: {id: unknown, model: unknown} | undefined
  return {
    body: {
      model, stream: true, messages: [{role: 'user', content: prompt}],
      ...(protocol === 'openai' ? {max_completion_tokens: maxTokens} : {max_tokens: maxTokens}),
      ...(protocol === 'deepseek' ? {thinking: {type: thinking ? 'enabled' : 'disabled'}} : {}),
    },
    accept(data, event) {
      if (done || (event && event !== 'message')) throw invalid()
      if (data === '[DONE]') {
        if (!stopped) throw invalid()
        done = true
        return
      }
      if (!object(data) || unsupported(data) || !Array.isArray(data.choices) ||
          (data.object !== undefined && data.object !== 'chat.completion.chunk')) throw invalid()
      // A provider can resolve a model alias. Bind the reported identity to
      // this request rather than assuming it equals the requested model name.
      if ((data.id !== undefined && (typeof data.id !== 'string' || !data.id)) ||
          (data.model !== undefined && (typeof data.model !== 'string' || !data.model))) throw invalid()
      identity ??= {id: data.id, model: data.model}
      // Only the optional usage trailer may omit established identity fields.
      if (((data.choices.length || data.id !== undefined) && data.id !== identity.id) ||
          ((data.choices.length || data.model !== undefined) && data.model !== identity.model)) throw invalid()
      if (data.choices.length === 0) {
        if (!stopped || usage || !object(data.usage)) throw invalid()
        usage = true
        return
      }
      const [choice] = data.choices
      if (stopped || data.choices.length !== 1 || !object(choice) || unsupported(choice) ||
          choice.index !== 0 || choice.message != null || !object(choice.delta)) throw invalid()
      const {delta, finish_reason: reason} = choice
      if (unsupported(delta) || (delta.role != null && delta.role !== 'assistant') ||
          (delta.content != null && typeof delta.content !== 'string') ||
          (delta.reasoning_content != null && typeof delta.reasoning_content !== 'string') ||
          (reason != null && reason !== 'stop')) throw invalid()
      // Reasoning, role markers and empty chunks never enter the selector.
      stopped = reason === 'stop'
      if (delta.content) {
        visible = true
        return delta.content
      }
    },
    finish() {
      if (!visible || !done) throw invalid()
    },
  }
}
