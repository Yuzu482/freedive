import {textModel, type Model} from '@freedive/core'
import {anthropic} from './anthropic.js'
import {chat} from './chat.js'
import {ollama} from './ollama.js'
import {ModelError} from './protocol.js'
import {stream} from './stream.js'

export {ModelError, type ModelErrorCode} from './protocol.js'

export type ModelOptions = Readonly<{
  model: string
  /** Prefix before /chat/completions, /v1/messages or /api/chat. */
  baseURL?: string
  /** Request budget, including provider-specific reasoning tokens. */
  maxTokens?: number
  /** Wall-clock deadline for one selection, including the full response. */
  timeoutMs?: number
  /** Trusted transport. It receives the configured credentials. */
  fetch?: typeof globalThis.fetch
} & (
  | {provider: 'openai' | 'anthropic', apiKey: string}
  | {provider: 'deepseek', apiKey: string, thinking?: boolean}
  | {provider: 'compatible', baseURL: string, apiKey?: string}
  | {provider: 'ollama', apiKey?: string, thinking?: boolean}
)>
export type Provider = ModelOptions['provider']

const defaults = {
  openai: 'https://api.openai.com/v1',
  deepseek: 'https://api.deepseek.com',
  anthropic: 'https://api.anthropic.com',
  ollama: 'http://127.0.0.1:11434',
  compatible: undefined,
} as const

function configuration(): never { throw new ModelError('configuration') }

function endpoint(provider: Provider, baseURL: string | undefined) {
  const base = baseURL === undefined ? defaults[provider] : baseURL
  if (typeof base !== 'string' || !/^https?:\/\//i.test(base) || /[?#\\\s]/u.test(base)) configuration()
  const url = URL.parse(base)
  if (!url || url.username || url.password) configuration()
  const local = url.hostname === 'localhost' || url.hostname === '[::1]' || /^127\.\d+\.\d+\.\d+$/.test(url.hostname)
  if (url.protocol !== 'https:' && !(local && url.protocol === 'http:')) configuration()
  const route = provider === 'anthropic' ? '/v1/messages' : provider === 'ollama' ? '/api/chat' : '/chat/completions'
  url.pathname = url.pathname.replace(/\/+$/, '') + route
  return url.href
}

/** Create a provider for either kernel slot. No I/O occurs until a selection
 * is consumed. Endpoints and keys are supplied by the trusted host only. */
export function createModel(options: ModelOptions): Model {
  if (!options || typeof options !== 'object') configuration()
  const thinking = 'thinking' in options ? options.thinking : undefined
  const {provider, model, apiKey, baseURL, timeoutMs = 30000,
    maxTokens = provider === 'openai' || thinking ? 512 : 128, fetch: send = globalThis.fetch} = options
  if (typeof provider !== 'string' || !Object.hasOwn(defaults, provider) ||
      (thinking !== undefined && (typeof thinking !== 'boolean' || (provider !== 'ollama' && provider !== 'deepseek'))) ||
      typeof model !== 'string' || !model || model.length > 256 || model.trim() !== model ||
      /[\x00-\x1f\x7f]/u.test(model) || typeof send !== 'function' ||
      !Number.isSafeInteger(maxTokens) || maxTokens < 1 || maxTokens > 65536 ||
      !Number.isSafeInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > 1800000) configuration()
  if (apiKey !== undefined || (provider !== 'ollama' && provider !== 'compatible')) {
    if (typeof apiKey !== 'string' || !/^[!-~]{1,4096}$/.test(apiKey)) configuration()
  }
  const ndjson = provider === 'ollama'
  const headers: Record<string, string> = {
    'content-type': 'application/json',
    accept: ndjson ? 'application/x-ndjson' : 'text/event-stream',
  }
  if (provider === 'anthropic') {
    headers['x-api-key'] = apiKey
    headers['anthropic-version'] = '2023-06-01'
  } else if (apiKey) headers.authorization = 'Bearer ' + apiKey
  const transport = {url: endpoint(provider, baseURL), headers, ndjson, timeoutMs, send}
  return textModel((prompt, signal) => {
    const protocol = provider === 'anthropic' ? anthropic(model, prompt, maxTokens)
      : provider === 'ollama' ? ollama(model, prompt, maxTokens, thinking)
      : chat(provider, model, prompt, maxTokens, thinking)
    return stream(transport, protocol, signal)
  })
}
