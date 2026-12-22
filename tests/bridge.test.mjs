import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { PassThrough } from 'node:stream'
import { test } from 'node:test'
import { attach } from '../src/host/bridge.ts'

function fixture(t, onStop) {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const warnings = []
  const signals = []
  const child = Object.assign(new EventEmitter(), {
    stdin: new PassThrough(), stdout: new PassThrough(),
    exitCode: null, signalCode: null,
    kill: signal => signals.push(signal),
  })
  const dispose = attach(child, message => warnings.push(message), 100, onStop)
  const send = message => child.stdout.write(message)
  return { child, send, dispose, warnings, signals }
}

test('分包、粘包、取消后快速再唤起不串会话', t => {
  const { send, child, dispose, warnings } = fixture(t)
  send('rea')
  send('dy\nstart 1\n')
  t.mock.timers.tick(100)
  assert.equal(child.stdin.read().toString(), 'listen 1\n')
  send('stop 1\nstart 2\n')
  t.mock.timers.tick(300)
  assert.equal(child.stdin.read(child.stdin.readableLength).toString(), 'listen 2\nobserve 2\ncollaborate 2\n')
  send('stop 2\n')
  dispose()
  assert.deepEqual(warnings, [])
})

test('卸载立即关闭输入，忽略迟到事件，超时只终止一次', async t => {
  const { send, child, dispose, warnings, signals } = fixture(t)
  send('ready\nstart 1\n')
  const exited = dispose()
  assert.equal(dispose(), exited)
  send('stop 1\nstart 2\n')
  assert.ok(child.stdin.writableEnded)
  t.mock.timers.tick(6000)
  assert.equal(child.stdin.read(), null)
  assert.deepEqual(signals, ['SIGKILL'])
  assert.deepEqual(warnings, [])
  child.emit('close')
  await exited
})

test('断连清除模拟与强退计时器', t => {
  const { send, child, warnings, signals } = fixture(t)
  send('ready\nstart 1\n')
  child.stdout.emit('end')
  child.emit('close')
  t.mock.timers.tick(6000)
  assert.equal(child.stdin.read(), null)
  assert.equal(warnings.length, 1)
  assert.deepEqual(signals, [])
})

for (const [name, input] of [
  ['超长', 'x'.repeat(49)], ['越权', 'ready\nexec secret\n'],
  ['重复', 'ready\nstart 1\nstart 1\n'], ['重放', 'ready\nstart 1\nstop 1\nstart 1\n'],
  ['冲突', 'conflict\n'], ['握手超时', ''], ['非 ASCII', Buffer.from([255])],
]) {
  test(name, t => {
    const { send, child, warnings } = fixture(t)
    send(input)
    t.mock.timers.tick(5000)
    assert.ok(child.stdin.writableEnded)
    assert.equal(warnings.length, 1)
    assert.doesNotMatch(warnings[0], /secret/)
    if (name === '冲突') assert.match(warnings[0], /shortcut/)
  })
}

test('停止按钮和助手断开均通知流订阅停止', t => {
  let count = 0
  const { send, child } = fixture(t, () => count++)
  send('ready\nstart 1\nstop 1\n')
  assert.equal(count, 1)
  child.stdout.emit('end')
  assert.equal(count, 2)
})
