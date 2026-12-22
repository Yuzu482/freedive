// Dedicated PTC profile only. The host binds an exact Agent and supplies its
// authorization callback. Loading the module by itself grants no window access.
import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-system-prompt'
import { installLightPtc } from './host/light-ptc.js'

export const name = 'freedive-light-ptc'
export const inject = ['tools','ptcRuntime','computerUse','approval','systemPrompt']
declare module '@deepseek-ai/cordis' {
  interface Context {
    freedivePtc: ReturnType<typeof installLightPtc>
  }
}

export function apply(ctx: Context) {
  const service = installLightPtc(ctx)
  ctx.provide('freedivePtc', service)
  ctx.systemPrompt.section({
    name: 'freedive:light-ptc',
    order: ctx.systemPrompt.getSectionOrder('TOOLS_SDK') + 1,
    interpolate: false,
    text: ({toolStep}) => toolStep ? service.instructions(toolStep.agent) : '',
  })
}
