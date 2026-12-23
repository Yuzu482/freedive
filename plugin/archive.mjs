// The standalone Node binary cannot resolve modules within Electron's ASAR.
// Use the local, version-matched installation. Never fetch or distribute it.
import { createHash } from 'node:crypto'
import { closeSync, mkdirSync, openSync, readFileSync, readSync, realpathSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { setImmediate } from 'node:timers/promises'

export const digest = data => createHash('sha256').update(data).digest('hex')
const invalid = () => { throw new Error('installation') }
const cli = '@deepseek-ai/dsh'
const initial = [
  cli, 'undici', ...['headless', 'base', 'computer-use', 'plugin-manager', 'app-boot',
    'http-proxy', 'official-bundles', 'mcp-client'].map(name => cli + '-' + name),
]
// NEXT 2.0.29-next. The signed macOS add-ons differ from their pre-signing
// ASAR hashes. Pin the exact installed bytes and never glob native modules.
const acl = '@deepseek-ai/dsh-sandbox-windows-acl/assets/diagnose-windows-sandbox-acl/'
export function releaseFiles(platform) {
  if (platform === 'win32') return {
    index: '6bd97470f4893575ab098b45881660a650b1154bc56763a95979182899e1518e',
    extra: {
      'node-addon-require-builtin-win32-x64-msvc/prebuilt/win32-x64-msvc-napi-v9.node':
        '35e49e14dfa91c8df20ec67b3547998d449060d0807fa300971fbf3565d75e96',
      '@koromix/koffi-win32-x64/win32_x64/koffi.node':
        'eb0587c804bb76262968bf83028528da4dc2d4322f558845cce205c709e2ba20',
      // The Windows sandbox registers this resource pair during startup.
      [acl + 'SKILL.md']: '9c616c78892daeaea864a9b2d6baaea91ff133cf83cde0b725c6caee2d4933cb',
      [acl + 'scripts/diagnose-windows-sandbox-acl.ps1']:
        'adba89f3b10692302723d231d003cdf365311effaff996d32416f9531e3b63d9',
    },
  }
  if (platform === 'darwin') return {
    index: '63054d1ac582ff565a8e503cf035f5685d20a0443a5dc91a5f53edb954dc8465',
    extra: {
      'node-addon-require-builtin-darwin-arm64/prebuilt/darwin-arm64-napi-v9.node':
        'a3720a1b964f37a84ca450599c55d78fcc0b2f96c57e5ea25fc96dc891176afc',
      '@deepseek-ai/node-addon-system-darwin-arm64/bin/system.node':
        'aee5f90b9e4ae3208f9af7cf7196176d84def7ffa439f31b25fbef91ab7ddccd',
    },
  }
  invalid()
}

export function safePart(name) {
  if (!name || /[\\/<>:"|?*\x00-\x1f]|[ .]$/u.test(name)
      || /^(con|prn|aux|nul|com[0-9]|lpt[0-9])(\.|$)/iu.test(name)) invalid()
  return name
}

export function openArchive(resources, platform = process.platform) {
  const release = releaseFiles(platform)
  const archive = join(resources, 'app.asar')
  if (realpathSync(archive) !== archive) invalid()
  const fd = openSync(archive, 'r')
  try {
    function bytes(start, size) {
      if (!Number.isSafeInteger(start) || start < 0 || !Number.isSafeInteger(size)
          || size < 0 || size > 64 * 1024 * 1024) invalid()
      const buffer = Buffer.alloc(size)
      if (readSync(fd, buffer, 0, size, start) !== size) invalid()
      return buffer
    }
    const header = bytes(0, 16)
    const offset = 8 + header.readUInt32LE(4)
    const index = bytes(16, header.readUInt32LE(12))
    if (index.length + 16 > offset || digest(index) !== release.index) invalid()
    const root = JSON.parse(index.toString())
    function find(path) {
      let entry = root
      for (const key of path.split('/')) {
        if (!entry.files || !Object.hasOwn(entry.files, safePart(key))) return
        entry = entry.files[key]
      }
      return entry
    }
    function read(path, entry = find(path), expected) {
      if (!entry || entry.link || entry.files) invalid()
      let data
      if (entry.unpacked) {
        const absolute = join(archive + '.unpacked', path)
        if (realpathSync(absolute) !== absolute) invalid()
        data = readFileSync(absolute)
      } else {
        if (!/^\d+$/u.test(entry.offset)) invalid()
        data = bytes(offset + Number(entry.offset), entry.size)
      }
      if (entry.integrity?.algorithm !== 'SHA256' || digest(data) !== (expected ?? entry.integrity.hash)) invalid()
      return data
    }
    const json = path => JSON.parse(read(path).toString())
    const desktop = json('package.json')
    if (desktop.name !== 'dsh-desktop-next' || desktop.version !== '2.0.29-next' ||
        json('node_modules/' + cli + '/package.json').version !== '0.3.0-rc.3' ||
        json('node_modules/undici/package.json').version !== '8.12.4') invalid()

    async function stage(destination, signal) {
      signal.throwIfAborted()
      const required = new Set(initial)
      for (const [name, hash] of Object.entries(release.extra)) {
        const path = 'node_modules/' + name
        const target = join(destination, path)
        const data = read(path, find(path), hash)
        mkdirSync(dirname(target), { recursive: true, mode: 0o700 })
        writeFileSync(target, data, { flag: 'wx', mode: 0o600 })
        required.add(name.split('/').slice(0, name.startsWith('@') ? 2 : 1).join('/'))
      }
      const packages = new Set(required)
      // DSH's CLI also ships optional Web/ACP products. The headless profile
      // has its own dependency graph. Follow that graph, including peers.
      for (const name of packages) {
        await setImmediate()
        signal.throwIfAborted()
        const path = 'node_modules/' + name
        const entry = find(path)
        if (!entry) {
          if (required.has(name)) invalid()
          continue
        }
        const manifest = json(path + '/package.json')
        if (name !== cli) {
          for (const dependency of Object.keys({ ...manifest.dependencies, ...manifest.peerDependencies })) {
            if (!/^(?:@[\w.-]+\/)?[\w.-]+$/u.test(dependency)) invalid()
            // The dedicated host uses only the official DeepSeek adapter.
            // Pi's other cloud adapters are lazy and never selected here.
            if (name === '@earendil-works/pi-ai' && !dependency.startsWith('@earendil-works/')) continue
            packages.add(dependency)
          }
        }
        function copy(parent, folder) {
          for (const [file, child] of Object.entries(folder.files)) {
            const key = parent + '/' + safePart(file)
            if (child.files) {
              if (parent === path && name.startsWith('@deepseek-ai/') && ['src', 'docs', 'public', 'assets'].includes(file)) continue
              copy(key, child)
            } else if (/\.(?:[mc]?js|json|ya?ml|wasm|txt|md)$/u.test(file)
                || /^licen[sc]e$/iu.test(file)) {
              const target = join(destination, key)
              mkdirSync(dirname(target), { recursive: true, mode: 0o700 })
              writeFileSync(target, read(key, child), { flag: 'wx', mode: 0o600 })
            }
          }
        }
        copy(path, entry)
      }
    }
    return { identity: release.index, stage, close: () => closeSync(fd) }
  } catch (error) {
    closeSync(fd)
    throw error
  }
}
