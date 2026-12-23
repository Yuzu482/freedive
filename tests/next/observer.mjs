// Loaded only in the disposable profile created by check.mjs. Exercise the
// same manager methods as Desktop without starting the renderer or a task.
import { join } from 'node:path'

export const name = 'freedive-install-test'
export const inject = ['pluginManager', 'profileContext']

export function apply(ctx) {
  const profile = ctx.profileContext
  if (!process.send || profile.dir !== import.meta.dirname || profile.home !== process.env.DSH_HOME ||
      profile.name !== 'smoke' || !profile.packageManager) throw new Error('unexpected test profile')
  const manager = ctx.pluginManager
  const id = 'dsh-freedive'
  const operations = {
    install: () => manager.installBundle('file:' + join(profile.dir, 'plugin.tgz').replaceAll('\\', '/'),
      { enabled: false, saveExact: true, requestId: 'freedive-smoke' }),
    enable: () => manager.setBundleEnabled(id, true),
    disable: () => manager.setBundleEnabled(id, false),
    remove: () => manager.removeBundle(id),
  }
  const handle = async message => {
    const op = message?.smoke
    if (op !== 'assistant' && !Object.hasOwn(operations, op)) return
    try {
      if (op === 'assistant') {
        const settings = ctx.get('settings')
        await settings.update('freedive-launcher', { mode: 'assistant' })
        const changed = settings.describe().find(d => d.ns === 'freedive-launcher')?.value?.mode
        process.send({ smoke: op, ok: changed === 'assistant' })
        return
      }
      const result = await operations[op]()
      const setting = op === 'enable'
        ? ctx.get('settings').describe().find(d => d.ns === 'freedive-launcher')
        : undefined
      const ok = result.target === id && result.changed && result.application === 'applied' &&
        !result.error && !result.warnings?.length &&
        (op === 'remove' || result.enabled === (op === 'enable')) &&
        (op !== 'enable' || (setting?.value?.mode === 'check' && setting.applies === 'live'))
      process.send({ smoke: op, ok: Boolean(ok) })
    } catch {
      process.send({ smoke: op, ok: false })
    }
  }
  process.on('message', handle)
  ctx.effect(() => () => process.off('message', handle))
}
