// Build only the panel, the read-only observer and the switch helper. The
// experimental early-button executable is intentionally absent from the bundle.
import { spawn } from 'node:child_process'
import { mkdirSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import { windowsBuild } from '../native/windows/build.mjs'

export function compile(command, args, cwd, signal) {
  signal.throwIfAborted()
  return new Promise((resolve, reject) => {
    const unix = process.platform === 'darwin'
    const child = spawn(command, args, {
      cwd, shell: false, detached: unix, windowsHide: true, stdio: 'ignore',
    })
    const cancel = () => {
      if (!child.pid || child.exitCode !== null || child.signalCode) return
      try {
        if (unix) process.kill(-child.pid, 'SIGKILL')
        else child.kill()
      } catch { /* The group already exited. */ }
    }
    const timer = setTimeout(cancel, 120_000)
    signal.addEventListener('abort', cancel, { once: true })
    function done(code) {
      clearTimeout(timer)
      signal.removeEventListener('abort', cancel)
      if (code === 0 && !signal.aborted) resolve()
      else reject(new Error('compiler'))
    }
    child.once('error', () => done(null))
    child.once('close', done)
  })
}

export async function buildNative(source, output, signal) {
  if (process.platform === 'win32' && process.arch === 'x64') {
    const { compiler, args } = windowsBuild(source, output)
    return compile(compiler, args, output, signal)
  }
  if (process.platform !== 'darwin' || process.arch !== 'arm64') throw new Error('platform')
  await compile('/usr/bin/xcode-select', ['-p'], output, signal)
  const dir = join(output, 'native/.build/debug')
  mkdirSync(dir, { recursive: true })
  const sources = target => {
    const path = join(source, 'native/Sources', target)
    return readdirSync(path).filter(s => s.endsWith('.swift')).sort().map(s => join(path, s))
  }
  const swift = (...args) => compile('/usr/bin/swiftc', [
    '-j', '1', '-swift-version', '5', '-package-name', 'Freedive', '-target', 'arm64-apple-macosx13.0', ...args,
  ], output, signal)
  const object = join(dir, 'PresenceCore.o')
  await swift('-parse-as-library', '-emit-module', '-emit-object', '-whole-module-optimization',
    '-module-name', 'PresenceCore', '-emit-module-path', join(dir, 'PresenceCore.swiftmodule'),
    ...sources('PresenceCore'), '-o', object)
  for (const name of ['Freedive', 'FreediveFocus', 'FreediveSwitch']) {
    const switching = name === 'FreediveSwitch'
    await swift('-I', dir, '-module-name', name, ...(switching ? ['-D', 'FREEDIVE_SWITCH'] : []),
      ...sources(switching ? 'FreediveFocus' : name), object, '-o', join(dir, name))
  }
}
