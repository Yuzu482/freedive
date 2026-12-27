import {invalid, object, type Protocol} from './protocol.js'

/** Native Ollama /api/chat. The final NDJSON record may contain text too. */
export function ollama(model: string, prompt: string, maxTokens: number, thinking = false): Protocol {
  let stopped = false
  let visible = false
  return {
    body: {
      model, messages: [{role: 'user', content: prompt}], stream: true,
      think: thinking, options: {num_predict: maxTokens},
    },
    accept(data) {
      if (stopped || !object(data) || 'error' in data || data.model !== model ||
          typeof data.done !== 'boolean' || !object(data.message)) throw invalid()
      const message = data.message
      if (message.role !== 'assistant' || typeof message.content !== 'string' ||
          ('thinking' in message && typeof message.thinking !== 'string') ||
          ('tool_calls' in message && (!Array.isArray(message.tool_calls) || message.tool_calls.length)) ||
          'function_call' in message || 'tool_name' in message || 'tool_call_id' in message ||
          'tool_calls' in data || 'error' in message || 'images' in message) throw invalid()
      if (data.done ? data.done_reason !== 'stop' : 'done_reason' in data) throw invalid()
      stopped = data.done
      // Some models still produce separate reasoning even when think is false.
      if (message.content) {
        visible = true
        return message.content
      }
    },
    finish() {
      if (!stopped || !visible) throw invalid()
    },
  }
}
