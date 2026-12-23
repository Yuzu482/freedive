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
const native = process.platform === 'win32'
  ? ['node-addon-require-builtin-win32-x64-msvc']
  : ['node-addon-require-builtin-darwin-arm64', '@deepseek-ai/node-addon-system-darwin-arm64']

export function safePart(name) {
  if (!name || /[\\/<>:"|?*\x00-\x1f]|[ .]$/u.test(name)
      || /^(con|prn|aux|nul|com[0-9]|lpt[0-9])(\.|$)/iu.test(name)) invalid()
  return name
}

export function openArchive(resources) {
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
    if (index.length + 16 > offset) invalid()
    const root = JSON.parse(index.toString())
    function find(path) {
      let entry = root
      for (const key of path.split('/')) {
        if (!entry.files || !Object.hasOwn(entry.files, safePart(key))) return
        entry = entry.files[key]
      }
      return entry
    }
    function read(path, entry = find(path)) {
      if (!entry || entry.link || entry.files) invalid()
      let data
      if (entry.unpacked) {
        const absolute = join(archive + '.unpacked', path)
        if (realpathSync(absolute) !== absolute) invalid()
        data = readFileSync(absolute)
        // Platform code signing changes the bytes of unpacked native addons.
        // Only the two CLI bindings under NEXT's own resources may be loaded.
        if (path.endsWith('.node') && native.some(name => path.startsWith('node_modules/' + name + '/'))) return data
      } else {
        if (!/^\d+$/u.test(entry.offset)) invalid()
        data = bytes(offset + Number(entry.offset), entry.size)
      }
      if (entry.integrity?.algorithm !== 'SHA256' || digest(data) !== entry.integrity.hash) invalid()
      return data
    }
    const json = path => JSON.parse(read(path).toString())
    const desktop = json('package.json')
    if (desktop.name !== 'dsh-desktop-next' || desktop.version !== '2.0.29-next' ||
        json('node_modules/' + cli + '/package.json').version !== '0.3.0-rc.3' ||
        json('node_modules/undici/package.json').version !== '8.12.4') invalid()

    async function stage(destination, signal) {
      const packages = new Set([...initial, ...native])
      // DSH's CLI also ships optional Web/ACP products. The headless profile
      // has its own dependency graph. Follow that graph, including peers.
      for (const name of packages) {
        await setImmediate()
        signal.throwIfAborted()
        const path = 'node_modules/' + name
        const entry = find(path)
        if (!entry) {
          if (initial.includes(name) || native.includes(name)) invalid()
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
                || (native.includes(name) && file.endsWith('.node')) || /^licen[sc]e$/iu.test(file)) {
              const target = join(destination, key)
              mkdirSync(dirname(target), { recursive: true, mode: 0o700 })
              writeFileSync(target, read(key, child), { flag: 'wx', mode: 0o600 })
            }
          }
        }
        copy(path, entry)
      }
    }
    return { identity: digest(index), stage, close: () => closeSync(fd) }
  } catch (error) {
    closeSync(fd)
    throw error
  }
}
