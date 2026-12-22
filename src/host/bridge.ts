import type { ChildProcessByStdio } from 'node:child_process'
import type { Readable, Writable } from 'node:stream'

type Helper = ChildProcessByStdio<Writable, Readable, null>

// One helper owns session numbers. Only a new, sequential start can arm timers.
export function attach(child: Helper, warn: (message: string) => void, interval = 2000, onStop?: () => void) {
  let closed = false
  let ready = false
  let sequence = 0
  let active = false
  let line = ''
  let timers: NodeJS.Timeout[] = []
  const startup = setTimeout(() => fail(), 5000)
  let watchdog: NodeJS.Timeout | undefined
  const exited = new Promise<void>(resolve => child.once('close', () => resolve()))

  function cancel() {
    onStop?.()
    active = false
    for (const timer of timers) clearTimeout(timer)
    timers = []
  }

  function dispose() {
    if (closed) return exited
    closed = true
    clearTimeout(startup)
    cancel()
    child.stdin.end()
    if (child.exitCode === null && child.signalCode === null) {
      watchdog = setTimeout(() => child.kill('SIGKILL'), 1000)
      watchdog.unref()
    }
    return exited
  }

  function fail(message = 'freedive 本地助手断开，请检查构建和插件配置') {
    if (closed) return
    dispose()
    warn(message)
  }

  function receive(event: string) {
    if (!ready) {
      if (event === 'conflict') return fail('快捷键不可用，请更改 shortcut 后重新加载')
      if (event !== 'ready') return fail()
      ready = true
      clearTimeout(startup)
      return
    }
    if (event === `stop ${sequence}` && active) return cancel()
    const id = sequence + 1
    if (active || event !== `start ${id}`) return fail()
    sequence = id
    active = true
    timers = ['listen', 'observe', 'collaborate'].map((phase, index) =>
      setTimeout(() => {
        if (!closed && active && sequence === id && !child.stdin.write(`${phase} ${id}\n`)) fail()
      }, interval * (index + 1)))
  }

  child.on('error', () => fail())
  child.stdin.on('error', () => fail())
  child.stdout.on('error', () => fail())
  child.stdout.on('data', (chunk: Buffer) => {
    for (const byte of chunk) {
      if (closed) return
      if (byte === 10) {
        receive(line)
        line = ''
      } else if (byte >= 32 && byte <= 126 && line.length < 48) {
        line += String.fromCharCode(byte)
      } else return fail()
    }
  })
  child.stdout.once('end', () => fail())
  child.once('close', () => {
    fail()
    clearTimeout(watchdog)
  })
  return dispose
}
