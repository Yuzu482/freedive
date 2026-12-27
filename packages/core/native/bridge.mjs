// No subprocess runs on import. Only a trusted, explicitly supplied executable
// can receive this host's private control labels, values and operation details.
import {spawn} from 'node:child_process'
import {isAbsolute} from 'node:path'

export function nativeTransport(executable) {
  if (typeof executable !== 'string' || !isAbsolute(executable)) throw Error('desktop-executable')
  const env = {}
  for (const key of ['SystemRoot', 'WINDIR', 'TEMP', 'TMP', 'TMPDIR', 'LANG']) {
    if (process.env[key]) env[key] = process.env[key]
  }
  const child = spawn(executable, [], {env, stdio:['pipe','pipe','ignore'], shell:false, windowsHide:true})
  const closed = Promise.withResolvers()
  let pending, stopped = false, size = 0, parts = []
  function fail() {
    if (stopped) return
    stopped = true
    pending?.reject(Error('driver-unavailable'))
    pending = undefined
    parts = []
    child.stdin.destroy()
    if (child.exitCode === null && child.signalCode === null) child.kill()
  }
  child.once('error', fail)
  child.stdin.on('error', fail)
  child.stdout.on('error', fail)
  child.once('close', () => { fail(); closed.resolve() })
  child.stdout.on('data', chunk => {
    const newline = chunk.indexOf(10)
    size += chunk.length
    if (!pending || size > 2 * 1024 * 1024 || (newline >= 0 && newline !== chunk.length - 1)) return fail()
    parts.push(chunk)
    if (newline < 0) return
    try {
      const text = new TextDecoder('utf-8', {fatal:true}).decode(Buffer.concat(parts, size))
      const reply = JSON.parse(text)
      parts = []
      size = 0
      pending.resolve(reply)
      pending = undefined
    } catch { fail() }
  })
  return {
    async request(message, signal) {
      if (stopped || pending || signal.aborted) throw Error('driver-unavailable')
      const call = pending = Promise.withResolvers()
      signal.addEventListener('abort', fail, {once:true})
      try {
        child.stdin.write(JSON.stringify(message) + '\n')
        return await call.promise
      } finally { signal.removeEventListener('abort', fail) }
    },
    async close() {
      if (!stopped) child.stdin.end()
      const deadline = setTimeout(() => { fail(); child.kill('SIGKILL') }, 1000)
      try { await closed.promise } finally { clearTimeout(deadline) }
    },
  }
}
