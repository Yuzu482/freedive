// node tests/next/check.mjs <installed NEXT resources directory> <npm pack .tgz>
// Runs the real NEXT Host offline without the renderer, account or input.
// --register-shortcut briefly registers a shortcut on an isolated desktop.
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { copyFileSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { createInterface } from 'node:readline'
import { messages } from '../../plugin/supervisor.mjs'

const windows = process.platform === 'win32'
const resources = realpathSync(process.argv[2])
const packed = realpathSync(process.argv[3])
const register = process.argv[4] === '--register-shortcut'
const app = resolve(resources, windows ? '../DSH NEXT.exe' : '../MacOS/DSH NEXT')
const archive = join(resources, 'app.asar')
const runtime = join(resources, 'runtime', process.arch, 'primary-runtime')
const root = realpathSync(mkdtempSync(join(tmpdir(), 'freedive-next-')))

async function smoke() {
  const dir = name => mkdirSync(join(root, name), { recursive: true, mode: 0o700 })
  for (const name of ['system', 'tmp', 'next/profiles/smoke', 'local', 'roaming']) dir(name)
  const cwd = join(root, 'next/profiles/smoke')
  const observer = join(cwd, 'observer.mjs')
  copyFileSync(join(import.meta.dirname, 'observer.mjs'), observer)
  copyFileSync(packed, join(cwd, 'plugin.tgz'))
  writeFileSync(join(cwd, 'cordis.patch.yml'), [
    '- insert:', '    - id: freedive-install-test', '      name: ' + JSON.stringify(observer),
    '- id: freedive-launcher', '  config:', '    mode: check', '',
  ].join('\n'))
  const env = {
    HOME: join(root, 'system'), TMPDIR: join(root, 'tmp'), PATH: '/usr/bin:/bin:/usr/sbin:/sbin',
    DSH_HOME: join(root, 'next'), DSH_TELEMETRY_DISABLED: '1', ELECTRON_RUN_AS_NODE: '1',
    DSH_NEXT_PREFERENCES: JSON.stringify({ port: 0, developerLogging: true, logLevel: 'info' }),
    DSH_NEXT_NATIVE_TOKEN: randomBytes(32).toString('base64url'), DSH_NEXT_TRUSTED_HOSTS: '[]',
    npm_config_cache: join(root, 'cache'), PNPM_HOME: join(root, 'pnpm'), XDG_DATA_HOME: join(root, 'data'),
    XDG_CACHE_HOME: join(root, 'cache'), XDG_CONFIG_HOME: join(root, 'config'),
    npm_config_offline: 'true', HTTPS_PROXY: 'http://127.0.0.1:1', HTTP_PROXY: 'http://127.0.0.1:1',
    NO_PROXY: '127.0.0.1,localhost', GIT_TERMINAL_PROMPT: '0', GIT_CONFIG_NOSYSTEM: '1',
  }
  if (windows) {
    for (const key of ['SystemRoot', 'WINDIR', 'ComSpec', 'PATHEXT', 'USERNAME']) env[key] = process.env[key]
    Object.assign(env, { PATH: join(env.SystemRoot, 'System32'), TEMP: env.TMPDIR, TMP: env.TMPDIR,
      USERPROFILE: env.HOME, LOCALAPPDATA: join(root, 'local'), APPDATA: join(root, 'roaming') })
  }
  const child = spawn(app, ['--expose-internals', '--max-http-header-size=98304',
    join(archive, 'lib/host.js'), archive, cwd, runtime], {
    env, cwd, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe', 'ipc'],
  })
  const events = []
  let expected = 'boot', error, state, timer
  function stop(problem) {
    if (problem) error ??= problem
    if (timer) return
    clearTimeout(timeout)
    if (child.connected) child.send({ type: 'shutdown' }, () => {})
    timer = setTimeout(() => child.kill(), 15000)
  }
  function request(op) {
    expected = op
    if (child.connected) child.send({ smoke: op }, err => { if (err) stop('IPC') })
  }
  function proceed() {
    if (expected === 'checking' && state) {
      if (register && state === 'checked') request('assistant')
      else {
        if (register) console.log('Shortcut registration skipped: desktop access unavailable')
        request('disable')
      }
    } else if (expected === 'registering' && events.at(-1) === 'ready') request('disable')
  }
  const timeout = setTimeout(() => stop('timeout'), 180000)
  for (const input of [child.stdout, child.stderr]) {
    createInterface({ input }).on('line', line => {
      if (!line.startsWith('@@dsh-next-log ')) return
      let log
      try { log = JSON.parse(line.slice('@@dsh-next-log '.length)) } catch { return }
      if (log.source !== 'host.kernel.freedive-launcher') return
      const key = Object.keys(messages).find(k => log.message === 'Freedive · ' + messages[k])
      if (!key) return
      events.push(key)
      console.log('Freedive:', key)
      if (['building', 'starting'].includes(key)) return
      // Headless runners may have no unlocked desktop or Accessibility grant.
      // Both states require a mounted provider and successful binding checks.
      if (!state && ['checked', 'locked', 'permission'].includes(key)) state = key
      else if (!(register && state === 'checked' && key === 'ready')) return stop('unexpected status')
      proceed()
    })
  }
  child.on('error', () => stop('spawn'))
  child.on('message', m => {
    if (timer) return
    if (m.type === 'fatal') return stop('host fatal')
    if (m.type === 'ready' && expected === 'boot') return request('install')
    if (!m.smoke) return
    if (m.smoke !== expected || !m.ok) return stop('manager')
    console.log('NEXT:', expected)
    if (expected === 'enable' || expected === 'assistant') {
      expected = expected === 'enable' ? 'checking' : 'registering'
      proceed()
    } else if (expected === 'remove') {
      expected = 'complete'
      stop()
    } else request(expected === 'install' ? 'enable' : 'remove')
  })
  const code = await new Promise(resolve => child.once('close', resolve))
  clearTimeout(timeout)
  clearTimeout(timer)
  assert.equal(error, undefined, 'NEXT smoke failed during ' + expected + ' (' + error + ')')
  assert.equal(expected, 'complete')
  assert.equal(code, 0)
  const shortcut = register && state === 'checked' ? ['starting', 'ready'] : []
  assert.deepEqual(events, ['building', 'starting', state, ...shortcut])
}

try {
  await smoke()
} finally {
  rmSync(root, { recursive: true, force: true, maxRetries: 3 })
}
