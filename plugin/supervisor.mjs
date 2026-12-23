import { fork } from 'node:child_process'
import { readFileSync, realpathSync } from 'node:fs'
import { dirname, isAbsolute, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

export const shortcuts = process.platform === 'win32'
  ? ['Control+Alt+Space']
  : ['Control+Option+Space', 'Option+Space', 'Option+Shift+Space']

export const messages = Object.freeze({
  starting: '正在启动专用宿主。Starting the private host.',
  building: '正在本机准备助手，请稍候。Preparing local helpers.',
  ready: '快捷键已就绪。Shortcut ready.',
  checked: '自检通过，切换到 assistant 以启用快捷键。Check passed. Select assistant to register the shortcut.',
  closed: '已退出。重新启用插件可恢复。Re-enable the plugin to restart.',
  busy: '另一份 Freedive 正在运行。Another profile is already running Freedive.',
  conflict: '快捷键冲突，请检查系统或插件的快捷键。Shortcut already in use.',
  permission: '请检查系统辅助功能权限并重新启用。Check Accessibility permissions and re-enable.',
  locked: '请解锁桌面后重新启用。Unlock the desktop and re-enable.',
  profile: '仅支持本地 NEXT 桌面配置。Select a local NEXT desktop profile.',
  installation: '需要匹配的 NEXT 2.0.29-next 和内置 Node。Check the NEXT installation and its bundled Node.',
  compiler: '请检查 Xcode 命令行工具或 .NET Framework 4.8。Check the local compiler.',
  storage: '请检查当前配置的数据目录权限。Check the profile data directory.',
  cache: '启动缓存不完整，请移走缓存后重新启用。Move the incomplete cache aside and re-enable.',
  failed: '助手启动或运行中断。请核对已发出的操作。Assistant stopped. Check any pending action before retrying.',
})

const forward = ['LANG','TMPDIR','USER','LOGNAME','__CF_USER_TEXT_ENCODING',
  'NODE_EXTRA_CA_CERTS','NODE_USE_SYSTEM_CA','NODE_USE_ENV_PROXY','SSL_CERT_FILE','SSL_CERT_DIR',
  'HTTP_PROXY','HTTPS_PROXY','ALL_PROXY','NO_PROXY','http_proxy','https_proxy','all_proxy','no_proxy']
export function environment(env, options) {
  const win = process.platform === 'win32'
  const keys = win ? [...forward,'SystemRoot','WINDIR','TEMP','TMP','USERNAME','USERPROFILE',
    'LOCALAPPDATA','APPDATA','ComSpec','PATHEXT'] : [...forward, 'HOME']
  const clean = {}
  for (const key of keys) if (env[key]) clean[key] = env[key]
  if (env.NODE_OPTIONS?.includes('--use-env-proxy')) clean.NODE_USE_ENV_PROXY = '1'
  clean.PATH = win ? join(clean.SystemRoot, 'System32') : '/usr/bin:/bin'
  return Object.assign(clean, {
    FREEDIVE_HOME: options.home, FREEDIVE_PROFILE: options.dir, FREEDIVE_RESOURCES: options.resources,
    FREEDIVE_KEY: options.shortcut, FREEDIVE_MODE: options.mode,
  })
}

// Match DesktopHostProcess and the exact install anchor passed to runProfile.
// An ordinary CLI, a remote profile and the dedicated host must stay inert.
export function desktopOptions(profile, config, runtime = process) {
  const { argv, platform, arch, versions, env, resourcesPath } = runtime
  if (!versions.electron || !profile?.packageManager || !runtime.connected
      || !resourcesPath || !argv[4] || env.ELECTRON_RUN_AS_NODE !== '1') return
  if (!['darwin-arm64','win32-x64'].includes(platform + '-' + arch)) throw new Error('installation')
  const archive = join(resourcesPath, 'app.asar')
  const primary = join(resourcesPath, 'runtime', arch, 'primary-runtime')
  if (!/^[a-zA-Z0-9][a-zA-Z0-9_-]{0,63}$/u.test(profile.name) ||
      !isAbsolute(profile.home) || !isAbsolute(profile.dir) ||
      profile.home !== env.DSH_HOME || profile.dir !== join(profile.home, 'profiles', profile.name) ||
      resolve(argv[1]) !== join(archive, 'lib/host.js') || resolve(argv[2]) !== archive ||
      resolve(argv[3]) !== profile.dir || resolve(argv[4]) !== primary ||
      profile.installAnchor !== join(archive, 'package.json')) throw new Error('profile')
  const info = JSON.parse(readFileSync(join(primary, 'runtime.json'), 'utf8'))
  const node = join(primary, 'dependencies/node/bin', platform === 'win32' ? 'node.exe' : 'node')
  if (info.desktopVersion !== '2.0.29-next' || info.platform !== platform || info.arch !== arch ||
      info.node !== '24.22.3' || realpathSync(node) !== node) throw new Error('installation')
  const { mode = 'assistant', shortcut = shortcuts[0] } = config
  if (!['check','assistant'].includes(mode) || !shortcuts.includes(shortcut)) throw new Error('profile')
  return { node, mode, shortcut, home: profile.home, dir: profile.dir, resources: resourcesPath }
}

export function supervise(options, publish, launch = fork) {
  const path = fileURLToPath(new URL('./worker.mjs', import.meta.url))
  const child = launch(path, [], {
    execPath: options.node, execArgv: [], env: environment(process.env, options),
    cwd: dirname(path), windowsHide: true, stdio: ['ignore','ignore','ignore','ipc'],
  })
  let stopping = false, exited = false, last
  const closed = Promise.withResolvers()
  const timers = []
  function update(state) {
    if (stopping || exited || typeof state !== 'string' || !Object.hasOwn(messages, state)) return
    last = state
    publish(state)
  }
  function stop() {
    if (!exited && !stopping) {
      stopping = true
      try { if (child.connected) child.send({ op: 'stop' }, () => {}) } catch { /* exiting */ }
      for (const [ms, signal] of [[16000, 'SIGTERM'], [19000, 'SIGKILL']]) {
        timers.push(setTimeout(() => { if (!exited) child.kill(signal) }, ms))
      }
    }
    return closed.promise
  }
  child.on('message', message => update(message?.state))
  child.on('error', () => { update('failed'); void stop() })
  child.once('close', () => {
    if (!last || ['starting', 'building', 'ready'].includes(last)) update('failed')
    exited = true
    timers.forEach(clearTimeout)
    closed.resolve()
  })
  return stop
}

// A live settings change and an HMR disposal can arrive in the same tick.
// Stop accepting status immediately, drain the old worker, start only the
// latest requested configuration, and never restart after a disposal.
export function controller(start, publish) {
  let disposed = false, generation = 0, stop, pending = Promise.resolve()
  function refresh() {
    if (disposed) return pending
    const mine = ++generation
    const current = () => !disposed && mine === generation
    pending = pending.then(async () => {
      if (!current()) return
      const drain = stop
      stop = undefined
      if (drain) await drain()
      if (current()) stop = start(state => { if (current()) publish(state) })
    }).catch(() => { if (current()) publish('failed') })
    return pending
  }
  function dispose() {
    if (!disposed) {
      disposed = true
      pending = pending.then(() => stop?.())
    }
    return pending
  }
  return { refresh, dispose }
}
