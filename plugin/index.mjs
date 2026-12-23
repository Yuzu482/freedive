// The shared host never imports the CLI, native driver or model dispatcher.
import z from '@deepseek-ai/schemastery'
import { desktopOptions, messages, shortcuts, supervise, controller } from './supervisor.mjs'

export const name = 'freedive-launcher'
export const Config = z.object({
  mode: z.union(['assistant', 'check']).default('assistant')
    .description('助手 / 仅自检 · Assistant / startup check').volatile(),
  shortcut: z.union(shortcuts).default(shortcuts[0])
    .description('全局快捷键 · Global shortcut').volatile(),
})

export function apply(ctx, config) {
  const show = state => {
    const text = 'Freedive · ' + messages[state]
    if (['building','starting','ready','checked','closed'].includes(state)) ctx.logger.info(text)
    else ctx.logger.warn(text)
  }
  const runner = controller(publish => {
    let options
    try {
      options = desktopOptions(ctx.get('profileContext'), {
        mode: config.mode.get(), shortcut: config.shortcut.get(),
      })
    } catch (error) {
      publish(error?.message === 'profile' ? 'profile' : 'installation')
      return
    }
    if (options) return supervise(options, publish)
  }, show)
  ctx.effect(() => () => runner.dispose())
  ctx.on('loader/volatile-update', () => { void runner.refresh() })
  void runner.refresh()
}
