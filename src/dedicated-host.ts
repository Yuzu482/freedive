// Optional Node preload for a *fresh*, exclusive headless CLI. Never load it
// in Desktop or in a worker. If a transport already exists, leave it alone.
import { dedicatedDirect, prepareDedicatedHost } from './host/model-connections.js'

if (dedicatedDirect() && ![1, 2].some(v => Symbol.for('undici.globalDispatcher.' + v) in globalThis)) {
  const { getGlobalDispatcher } = await import('undici')
  await prepareDedicatedHost(getGlobalDispatcher())
}
