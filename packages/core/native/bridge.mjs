// No subprocess runs on import. Only a trusted, explicitly supplied executable
// can receive this host's private control labels, values and operation details.
import {spawn} from 'node:child_process'
import {isAbsolute} from 'node:path'

export function nativeTransport(executable) {
  return pipe(executable,false)
}

export function windowTransport(executable) {
  return pipe(executable,true)
}

// One response per request. A successful visual frame has a small JSON
// header followed by exactly one plane. Bytes in the plane are never parsed
// as JSON, even when the first pixel shares a chunk with the newline.
export function responseReader(visual,frame) {
  const limit=visual ? 4096 : 2*1024*1024
  const parts=[]
  let size=0, header, pixels, offset=0
  return chunk=>{
    if (!pixels) {
      const end=chunk.indexOf(10)
      const part=end<0 ? chunk : chunk.subarray(0,end)
      size+=part.length
      if (size>=limit) throw Error('driver-header')
      parts.push(part)
      if (end<0) return
      const text=new TextDecoder('utf-8',{fatal:true}).decode(Buffer.concat(parts,size))
      const reply=JSON.parse(text)
      if (!reply || typeof reply!=='object' || Array.isArray(reply)) throw Error('driver-response')
      chunk=chunk.subarray(end+1)
      if (!visual || !frame || reply.ok!==true) {
        if (chunk.length) throw Error('driver-trailing')
        return reply
      }
      const {pixelBytes,...metadata}=reply
      if (!Number.isSafeInteger(pixelBytes) || pixelBytes<=0 || pixelBytes%4 ||
        pixelBytes>4096*2160*4 || 'pixels' in metadata) throw Error('driver-size')
      header=metadata
      pixels=Buffer.allocUnsafeSlow(pixelBytes)
    }
    if (offset+chunk.length>pixels.length) throw Error('driver-trailing')
    offset+=chunk.copy(pixels,offset)
    if (offset===pixels.length) return {...header,pixels}
  }
}

function pipe(executable,visual) {
  if (typeof executable !== 'string' || !isAbsolute(executable)) throw Error('desktop-executable')
  const env = {}
  for (const key of ['SystemRoot', 'WINDIR', 'TEMP', 'TMP', 'TMPDIR', 'LANG']) {
    if (process.env[key]) env[key] = process.env[key]
  }
  const child = spawn(executable, [], {env, stdio:['pipe','pipe','ignore'], shell:false, windowsHide:true})
  const closed = Promise.withResolvers()
  let pending, stopped = false, drain
  function fail() {
    if (stopped) return
    stopped = true
    pending?.reject(Error('driver-unavailable'))
    pending = undefined
    child.stdin.destroy()
    if (child.exitCode === null && child.signalCode === null) child.kill()
  }
  function abort() {
    if (!pending?.press) return fail()
    // A closed input pipe invalidates a not-yet-posted press. If down
    // already went out, give the same child time to pair it with up.
    stopped=true
    pending.reject(Error('driver-cancelled'))
    pending=undefined
    child.stdin.end()
    drain=setTimeout(()=>child.kill(),200)
  }
  child.once('error', fail)
  child.stdin.on('error', fail)
  child.stdout.on('error', fail)
  child.once('close', () => { clearTimeout(drain); fail(); closed.resolve() })
  child.stdout.on('data', chunk => {
    if (!pending) return fail()
    try {
      const reply=pending.read(chunk)
      if (reply===undefined) return
      pending.resolve(reply)
      pending = undefined
    } catch { fail() }
  })
  return {
    async request(message, signal) {
      if (stopped || pending || signal.aborted) throw Error('driver-unavailable')
      const call = pending = {...Promise.withResolvers(),press:visual && message.op==='press',
        read:responseReader(visual,visual && (message.op==='frame' || message.op==='review'))}
      signal.addEventListener('abort', abort, {once:true})
      try {
        child.stdin.write(JSON.stringify(message) + '\n')
        return await call.promise
      } finally { signal.removeEventListener('abort', abort) }
    },
    async close() {
      if (!stopped) child.stdin.end()
      const deadline = setTimeout(() => { fail(); child.kill('SIGKILL') }, 1000)
      try { await closed.promise } finally { clearTimeout(deadline) }
    },
  }
}
