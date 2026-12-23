// This process is the only owner of the compiler, panel and isolated CLI.
// Do not enable Node features or alter the global dispatcher of NEXT itself.
import { realpathSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { pathToFileURL } from 'node:url'
import { digest } from './archive.mjs'
import { privateDir, prepare } from './prepare.mjs'

function runLock(dir) {
  const db = new DatabaseSync(join(dir, 'desktop.sqlite'))
  try {
    db.exec('PRAGMA busy_timeout=1000')
    db.exec('BEGIN EXCLUSIVE')
    return db
  } catch {
    db.close()
    throw new Error('busy')
  }
}

const stop = new AbortController()
function cancel() { stop.abort() }
function report(state) {
  if (stop.signal.aborted || !process.connected) return
  try { process.send({ state }, error => { if (error) cancel() }) } catch { cancel() }
}

async function main() {
  if (!process.send || !process.connected || process.versions.electron || process.version !== 'v24.22.3') {
    throw new Error('installation')
  }
  process.umask(0o077)
  process.once('disconnect', cancel)
  process.once('SIGTERM', cancel)
  process.on('message', message => { if (message?.op === 'stop') cancel() })
  process.channel.unref()
  const { FREEDIVE_HOME, FREEDIVE_PROFILE, FREEDIVE_RESOURCES, FREEDIVE_KEY, FREEDIVE_MODE } = process.env
  const credentials = realpathSync(FREEDIVE_HOME)
  const resources = realpathSync(FREEDIVE_RESOURCES)
  const profile = realpathSync(FREEDIVE_PROFILE)
  if (dirname(profile) !== join(credentials, 'profiles')) throw new Error('profile')
  const base = privateDir(credentials, 'freedive')
  const lock = runLock(base)
  process.once('exit', () => lock.close())
  const sessions = privateDir(privateDir(base, 'sessions'), digest(profile).slice(0, 24))
  const root = await prepare({ source: dirname(import.meta.dirname), resources, cache: privateDir(base, 'cache'),
    signal: stop.signal, report })
  stop.signal.throwIfAborted()
  report('starting')
  const { startDesktop } = await import(pathToFileURL(join(root, 'lib/standalone/launcher.js')).href)
  stop.signal.throwIfAborted()
  startDesktop({ steps: false, practice: false, check: FREEDIVE_MODE === 'check', key: FREEDIVE_KEY },
    { profile: { resources, credentials, sessions }, signal: stop.signal, report })
}

main().catch(error => {
  if (stop.signal.aborted) return
  const known = ['busy','installation','compiler','storage','cache','profile']
  report(known.includes(error?.message) ? error.message : 'failed')
  process.exitCode = 1
})
