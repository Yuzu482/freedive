// A small in-memory editor. Only the SDK is installed in this example.
// The scripted reviewer is for this offline fixture only.
import {createKernel} from '@freedive/core'

const goal = 'Double the line spacing'
const scope = 'document-42'
const choices = ['Single', 'Double'].map(spacing => ({
  key: 'spacing-' + spacing,
  label: spacing + ' spacing',
  detail: 'Set line spacing in document 42 to ' + spacing,
  spacing,
}))

export function editor() {
  const state = {revision: 1, spacing: 'Normal'}
  const events = []
  let activeRun
  const current = view => view.runId === activeRun && view.scope === scope &&
    view.revision === state.revision
  const resolve = op => choices.find(choice => choice.key === op.key &&
    choice.label === op.label && choice.detail === op.detail && choice.spacing !== state.spacing)

  const port = {
    async observe({runId}) {
      activeRun = runId
      const candidates = choices.filter(c => c.spacing !== state.spacing)
        .map(({key, label, detail}) => ({key, label, detail}))
      return {scope, revision: state.revision, context: state.spacing, candidates}
    },
    current,
    async revalidate(op) { return current(op) && Boolean(resolve(op)) },
    async dispatch(op, signal) {
      signal.throwIfAborted()
      const target = current(op) && resolve(op)
      if (!target) throw Error('Stale target')
      state.spacing = target.spacing
      state.revision++
      return {id: op.id, delivered: true, receipt: {accepted: true}}
    },
    async readback(op) {
      // Check actual state independently of the delivery acknowledgement.
      return {id: op.id, scope, revision: state.revision, verified: op.runId === activeRun &&
        choices.some(c => c.key === op.key && c.spacing === state.spacing)}
    },
  }

  const options = {
    port,
    async model(request) {
      if (request.goal !== goal) return 'blocked'
      if (request.context === 'Double') return 'done'
      const index = request.choices.indexOf('Double spacing')
      return index < 0 ? 'blocked' : '1:' + (index + 1)
    },
    async approve(question) {
      const allow = question.kind === 'action'
        ? question.detail === 'Set line spacing in document 42 to Double'
        : state.spacing === 'Double'
      return {id: question.id, outcome: allow ? 'allowed-once' : 'rejected'}
    },
    audit(event) { events.push(event) },
  }
  return {state, events, options}
}

export async function runAgent(options) {
  const kernel = createKernel(options)
  try {
    return await kernel.submit(goal)
  } finally {
    await kernel.close()
  }
}

if (import.meta.main) {
  const {state, events, options} = editor()
  const result = await runAgent(options)
  console.log('Offline editor with scripted model and reviewer')
  console.log(events.map(event => event.phase).join(' -> '))
  console.log(result.status, '·', state.spacing, 'spacing ·', result.verified, 'verified')
  if (result.status !== 'done' || result.verified !== 1 || state.spacing !== 'Double') {
    process.exitCode = 1
  }
}
