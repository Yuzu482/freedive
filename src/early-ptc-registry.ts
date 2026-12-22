// Dedicated profile only. Use the unmodified DSH registry, keeping a public
// reference to check both the declared and live bindings for an AX child.
import type {Context} from '@deepseek-ai/cordis'
import {PtcToolRegistry,Config} from '@deepseek-ai/dsh-tool-registry-ptc'
import {RUN_CODE_NAME} from '@deepseek-ai/dsh-tools'
export {Config}
export const name='freedive-early-ptc-registry'
export const inject=['tools','systemPrompt','ptcRuntime']
declare module '@deepseek-ai/cordis' {
  interface Context { freediveAxRegistry:PtcToolRegistry }
}
export function apply(ctx:Context,config:Config){
  const registry=new PtcToolRegistry(ctx,{name:RUN_CODE_NAME,config,host:'bound'})
  registry.mountRoot()
  ctx.provide('freediveAxRegistry',registry)
}
