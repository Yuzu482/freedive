import assert from 'node:assert/strict'
import { test } from 'node:test'
import { Context } from '@deepseek-ai/cordis'
import ComputerUseRegistry from '@deepseek-ai/dsh-computer-use'

test('NEXT exposes the active provider only within its registration lifetime', async () => {
  const ctx = new Context()
  const registry = await ctx.plugin(ComputerUseRegistry)
  try {
    assert.equal(ctx.computerUse.providerName, undefined)
    // Simulate the host in isolation; never install a real driver.
    const release = ctx.computerUse.register('test-provider')
    assert.equal(ctx.computerUse.providerName, 'test-provider')
    await release()
    assert.equal(ctx.computerUse.providerName, undefined)
  } finally {
    await registry.dispose()
  }
})

test('Cordis can load and dispose a local plugin without Desktop', async () => {
  const ctx = new Context()
  let loaded = false
  const fiber = await ctx.plugin({
    name: 'environment-check',
    apply() {
      loaded = true
      return () => { loaded = false }
    },
  })
  assert.equal(loaded, true)
  await fiber.dispose()
  assert.equal(loaded, false)
})
