// A child of the signed/local app, with no socket or ambient model settings.
import {isAbsolute} from 'node:path'
import {createCoordinator} from './coordinator.mjs'

async function selfTest() {
  let bound, denied = false, question
  const app = createCoordinator({send:event => {
    if (event.type === 'bound') bound = event
    if (event.type === 'approval') {
      question = event.id
      app.receive({type:'decision',id:event.id,allow:false})
    }
    if (event.type === 'result') denied = event.status === 'denied' && event.dispatched === 0
  }})
  await app.receive({type:'practice'})
  if (bound?.practice) await app.receive({type:'submit',goal:bound.goal})
  await app.close()
  if (!question || !denied) throw Error('practice')
  console.log(JSON.stringify({ok:true}))
}

async function serve(driver) {
  const {stdin,stdout} = process
  const done = Promise.withResolvers()
  let closed = false, parts = [], length = 0
  const app = createCoordinator({driver,send(message) {
    if (!closed) stdout.write(JSON.stringify(message)+'\n')
  }})
  function stop(failed = false) {
    if (closed) return
    closed = true
    if (failed) process.exitCode = 1
    stdin.destroy()
    done.resolve(app.close())
  }
  for (const signal of ['SIGINT','SIGTERM']) process.once(signal,() => stop())
  stdout.on('error',() => stop(true))
  stdin.on('error',() => stop(true))
  stdin.once('end',() => stop())
  stdin.once('close',() => stop())
  // Incomplete lines never become decisions, including on pipe teardown.
  stdin.on('data',chunk => {
    while (!closed && chunk.length) {
      const line = chunk.indexOf(10)
      const part = line < 0 ? chunk : chunk.subarray(0,line)
      if ((length += part.length) > 65536) return stop(true)
      parts.push(part)
      if (line < 0) return
      try {
        const raw = new TextDecoder('utf-8',{fatal:true}).decode(Buffer.concat(parts,length))
        const message = JSON.parse(raw)
        if (!message || typeof message.type !== 'string') return stop(true)
        if (message.type === 'quit') return stop()
        // Never block the input loop on a task waiting for a decision.
        app.receive(message)?.catch(() => stop(true))
      } catch { return stop(true) }
      parts = []
      length = 0
      chunk = chunk.subarray(line+1)
    }
  })
  stdout.write('{"type":"ready"}\n')
  return done.promise
}

try {
  const args = process.argv.slice(2)
  if (args.length === 1 && args[0] === '--self-test') await selfTest()
  else if (args.length === 2 && args[0] === '--driver' && isAbsolute(args[1])) await serve(args[1])
  else process.exitCode = 2
} catch { process.exitCode = 1 }
