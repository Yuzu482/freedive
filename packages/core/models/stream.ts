import {invalid, ModelError, object, type Protocol} from './protocol.js'

// These are small selection replies. Bound discarded reasoning and keepalives
// too, even if the provider ignores the requested output budget.
const byteLimit = 2 * 1024 * 1024
const recordLimit = 128 * 1024

// Injected transports may ignore the signal. A cancelled read must still settle.
async function wait<T>(pending: Promise<T>, signal: AbortSignal): Promise<T> {
  let abort!: () => void
  const interrupted = new Promise<never>((_, reject) => {
    abort = () => reject(new ModelError('cancelled'))
    signal.addEventListener('abort', abort, {once: true})
    if (signal.aborted) abort()
  })
  try { return await Promise.race([pending, interrupted]) }
  finally { signal.removeEventListener('abort', abort) }
}

async function* lines(reader: ReadableStreamDefaultReader<Uint8Array>, signal: AbortSignal) {
  const decoder = new TextDecoder('utf-8', {fatal: true})
  let partial = '', skipLF = false, bytes = 0, chunks = 0
  while (true) {
    signal.throwIfAborted()
    const {value, done} = await wait(reader.read(), signal)
    bytes += value?.byteLength ?? 0
    if (bytes > byteLimit || ++chunks > 65536) throw new ModelError('limit')
    let piece: string
    try { piece = decoder.decode(value, {stream: !done}) }
    catch { throw invalid() }
    // Only scan new characters. CRLF and a UTF-8 code point can each span reads.
    let from = 0
    for (let i = 0; i < piece.length; i++) {
      const c = piece[i]
      if (skipLF) {
        skipLF = false
        if (c === '\n') { from = i + 1; continue }
      }
      if (c !== '\n' && c !== '\r') continue
      const line = partial + piece.slice(from, i)
      if (line.length > recordLimit) throw new ModelError('limit')
      yield line
      skipLF = c === '\r'
      partial = ''
      from = i + 1
    }
    partial += piece.slice(from)
    if (partial.length > recordLimit) throw new ModelError('limit')
    if (done) break
  }
  if (partial) yield partial
}

function parse(raw: string) {
  let data: unknown
  try { data = JSON.parse(raw) } catch { throw invalid() }
  // Only an unquoted SSE trailer is a completion marker.
  if (!object(data) || 'error' in data) throw invalid()
  return data
}

async function* decode(reader: ReadableStreamDefaultReader<Uint8Array>, ndjson: boolean,
  protocol: Protocol, signal: AbortSignal) {
  let event: string | undefined, data: string[] = [], size = 0, count = 0
  for await (const line of lines(reader, signal)) {
    signal.throwIfAborted()
    if (++count > 32768) throw new ModelError('limit')
    if (ndjson) {
      if (!line.trim()) continue
      const text = protocol.accept(parse(line))
      if (text) yield text
      continue
    }
    if (line.startsWith(':')) continue
    if (!line) {
      if (data.length) {
        const raw = data.join('\n')
        const text = protocol.accept(raw === '[DONE]' ? raw : parse(raw), event)
        if (text) yield text
      } else if (event !== undefined) throw invalid()
      event = undefined
      data = []
      size = 0
      continue
    }
    const colon = line.indexOf(':')
    if (colon < 0) throw invalid()
    const field = line.slice(0, colon)
    const value = line.slice(colon + (line[colon + 1] === ' ' ? 2 : 1))
    if (field === 'event' && event === undefined && value) event = value
    else if (field === 'data') {
      size += value.length + 1
      if (size > recordLimit) throw new ModelError('limit')
      data.push(value)
    } else if (field !== 'id' && field !== 'retry') throw invalid()
  }
  if (event !== undefined || data.length) throw invalid()
  protocol.finish()
}

export interface Transport {
  url: string
  headers: Record<string, string>
  ndjson: boolean
  timeoutMs: number
  send: typeof fetch
}

export async function* stream(transport: Transport, protocol: Protocol, parent: AbortSignal) {
  const {url, headers, ndjson, timeoutMs, send} = transport
  const lifetime = new AbortController()
  const signal = AbortSignal.any([parent, lifetime.signal])
  const timer = setTimeout(() => lifetime.abort(), timeoutMs)
  let reader: ReadableStreamDefaultReader<Uint8Array> | undefined
  let complete = false
  try {
    signal.throwIfAborted()
    const pending = send(url, {
      method: 'POST', headers: {...headers}, body: JSON.stringify(protocol.body),
      signal, redirect: 'error', credentials: 'omit', cache: 'no-store',
    })
    const response = await wait(Promise.resolve(pending).then(reply => {
      // An injected transport may deliver headers after this request timed
      // out. The generator's finally block can already have run by then.
      if (signal.aborted) {
        void reply.body?.cancel().catch(() => {})
        throw new ModelError('cancelled')
      }
      reader = reply.body?.getReader()
      return reply
    }), signal)
    signal.throwIfAborted()
    if (response.status !== 200) throw new ModelError('http', response.status)
    const mime = response.headers.get('content-type')?.split(';')[0].trim().toLowerCase()
    if (response.redirected || !reader || (ndjson
      ? mime !== 'application/x-ndjson' && mime !== 'application/ndjson'
      : mime !== 'text/event-stream')) throw invalid()
    yield* decode(reader, ndjson, protocol, signal)
    signal.throwIfAborted()
    complete = true
  } catch (error) {
    if (parent.aborted) throw new ModelError('cancelled')
    if (lifetime.signal.aborted) throw new ModelError('timeout')
    if (error instanceof ModelError) throw error
    throw new ModelError('transport')
  } finally {
    clearTimeout(timer)
    if (!complete) lifetime.abort()
    // A faulty transport must not hold up replacement or an error result.
    if (reader) {
      if (!complete) void reader.cancel().catch(() => {})
      reader.releaseLock()
    }
  }
}
