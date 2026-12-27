// An entirely in-memory desktop. Both model slots use the real NDJSON adapter
// with scripted replies. Decisions here are specific to these synthetic data.
import {createModel} from '@freedive/core/models'
import {createDesktopKernel, openDesktop} from '@freedive/core/desktop'

export async function demo({truncateReview = false} = {}) {
  const field = {ref:'privateRef',role:'text',enabled:true,label:'Caption',value:''}
  const localValue = 'local-only-海'
  const events = [], prompts = []
  let revision = 0
  const transport = {
    async request(cmd) {
      const {id} = cmd
      if (cmd.pid !== 42) throw Error('unexpected target')
      if (cmd.op === 'list') return {id,ok:true,windows:[{window:'7',title:'Local worksheet'}]}
      if (cmd.window !== '7') throw Error('unexpected window')
      if (cmd.op === 'read') return {id,ok:true,revision:++revision,panel:false,controls:[{...field}]}
      if (cmd.op !== 'write' || cmd.revision !== revision || cmd.action !== 'fill' ||
          cmd.ref !== field.ref || field.value !== '') throw Error('stale binding')
      field.value = cmd.value
      return {id,ok:true,delivered:true}
    },
    close() {},
  }
  function provider(model) {
    return createModel({provider:'ollama',model,async fetch(_url,init) {
      const prompt = JSON.parse(init.body).messages[0].content
      prompts.push({model,prompt})
      const {choices,history} = JSON.parse(prompt.slice(prompt.indexOf('\n') + 1))
      const answer = history.length ? 'done' : choices[0] === 'Fill Caption' ? '1:1' : 'blocked'
      const line = (content,done) => JSON.stringify({model,done,message:{role:'assistant',content},
        ...(done ? {done_reason:'stop'} : {})}) + '\n'
      const tail = truncateReview && model === 'review' ? '' : line('',true)
      return new Response(line(answer,false)+tail,{headers:{'content-type':'application/x-ndjson'}})
    }})
  }

  const session = await openDesktop({pid:42,transport})
  let kernel
  try {
    const authorize = target => target.pid === 42 && target.window === '7' && target.title === 'Local worksheet'
    const view = await session.inspect('7',authorize)
    if (!view.controls.some(c => c.role === 'text' && c.label === 'Caption' && c.empty)) throw Error('no target')
    kernel = createDesktopKernel({
      session,window:'7',authorize,actions:[{action:'fill',label:'Caption',value:localValue}],
      model:provider('select'),planner:provider('review'),
      async approve(q,signal) {
        const allowed = !signal.aborted && (q.kind === 'done' ? field.value === localValue :
          q.detail === 'PID 42 · "Local worksheet" [7] · Fill Caption ← ' + JSON.stringify(localValue))
        return {id:q.id,outcome:allowed ? 'allowed-once' : 'rejected'}
      },
      audit(event) { events.push(event) },
    })
    const outcome = await kernel.submit('Fill the caption with the local draft')
    return {outcome,prompts,events,filled:field.value === localValue}
  } finally {
    await kernel?.close()
    await session.close()
  }
}

if (import.meta.main) {
  const {outcome,events,filled} = await demo()
  console.log('Offline desktop · simulated device, model streams and decisions')
  console.log(events.map(event => event.phase).join(' -> '))
  console.log(outcome.status,'·',outcome.verified,'verified')
  if (outcome.status !== 'done' || !filled || outcome.verified !== 1) process.exitCode = 1
}
