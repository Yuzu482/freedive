import { createHash } from 'node:crypto'
import { existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync,
  realpathSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { stripTypeScriptTypes } from 'node:module'
import { dirname, join } from 'node:path'
import { setImmediate } from 'node:timers/promises'
import { openArchive, digest, safePart } from './archive.mjs'
import { buildNative } from './native.mjs'

export function privateDir(parent, leaf) {
  const dir = join(parent, safePart(leaf))
  if (!existsSync(dir)) mkdirSync(dir, { mode: 0o700 })
  const stat = lstatSync(dir)
  if (!stat.isDirectory() || realpathSync(dir) !== dir ||
      (process.getuid && (stat.uid !== process.getuid() || (stat.mode & 0o077)))) throw new Error('storage')
  return dir
}

function* files(root, relative = '') {
  for (const entry of readdirSync(join(root, relative), { withFileTypes: true }).sort((a,b) => a.name.localeCompare(b.name))) {
    const key = join(relative, safePart(entry.name))
    if (entry.isDirectory()) yield* files(root, key)
    else if (entry.isFile()) yield key
    else throw new Error('storage')
  }
}

function material(source, identity) {
  const hash = createHash('sha256')
  hash.update([process.platform, process.arch, process.version, identity].join('/'))
  const folders = ['plugin', 'src', process.platform === 'win32' ? 'native/windows' : 'native/Sources']
  for (const folder of folders) {
    const dir = join(source, folder)
    for (const name of files(dir)) {
      if (!/\.(?:mjs|ts|swift|cs)$/u.test(name)) continue
      hash.update(folder + '/' + name + '\0' + digest(readFileSync(join(dir, name))))
    }
  }
  return hash.digest('hex').slice(0, 24)
}

function transpile(source, destination) {
  const input = join(source, 'src')
  writeFileSync(join(destination, 'package.json'), '{"type":"module"}\n', { flag: 'wx' })
  for (const name of files(input)) {
    if (!name.endsWith('.ts') || name.endsWith('.d.ts')) continue
    const target = join(destination, 'lib', name.slice(0, -3) + '.js')
    const code = stripTypeScriptTypes(readFileSync(join(input, name), 'utf8'))
    mkdirSync(dirname(target), { recursive: true, mode: 0o700 })
    writeFileSync(target, code, { flag: 'wx', mode: 0o600 })
  }
}

// Include every file, even new files, so a partial or stale cache cannot
// silently change module resolution. Audit/session data never lives here.
async function checksum(dir, signal) {
  let count = 0
  const hash = createHash('sha256')
  for (const name of files(dir)) {
    if (++count % 256 === 0) {
      await setImmediate()
      signal.throwIfAborted()
    }
    if (name !== '.complete') hash.update(name + '\0' + digest(readFileSync(join(dir, name))))
  }
  return hash.digest('hex')
}

export async function prepare({source, resources, cache, signal, report}) {
  signal.throwIfAborted()
  const archive = openArchive(resources)
  let temporary
  try {
    const key = material(source, archive.identity)
    const target = join(cache, key)
    if (existsSync(target)) {
      privateDir(cache, key)
      if (await checksum(target, signal) !== readFileSync(join(target, '.complete'), 'utf8')) throw new Error('cache')
      return target
    }
    temporary = mkdtempSync(join(cache, '.building-'))
    report('building')
    transpile(source, temporary)
    await buildNative(source, temporary, signal)
    signal.throwIfAborted()
    await archive.stage(temporary, signal)
    await setImmediate()
    signal.throwIfAborted()
    writeFileSync(join(temporary, '.complete'), await checksum(temporary, signal), { flag: 'wx', mode: 0o600 })
    renameSync(temporary, target)
    temporary = undefined
    return target
  } finally {
    archive.close()
    if (temporary) rmSync(temporary, { recursive: true, force: true })
  }
}
