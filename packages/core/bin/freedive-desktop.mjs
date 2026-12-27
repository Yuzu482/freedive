#!/usr/bin/env node
import {randomInt} from 'node:crypto'
import {homedir} from 'node:os'
import {isAbsolute,join} from 'node:path'
import {createInterface} from 'node:readline/promises'
import {parseArgs} from 'node:util'
import {createDesktopHost,DesktopError,openDesktop} from '@freedive/core/desktop'
import {createModel,ModelError} from '@freedive/core/models'
import {journal} from './audit.mjs'
import {demonstrate,practice,practiceGoal} from './practice.mjs'

const usage = [
  'Freedive · 独立桌面宿主',
  '  freedive-desktop --demo                    离线模拟，不读写真实窗口',
  '  freedive-desktop --practice                交互练习，使用内存控件',
  '  freedive-desktop --pid 进程号 --driver 驱动绝对路径',
  '    [--model ollama:模型名] [--reviewer deepseek:模型名]',
  '  默认使用本地指令解析。输入 :view 查看窗口控件，:quit 退出，Ctrl+C 停止并关闭。',
].join('\n')

const issues = {
  unsupported:'没有完整理解指令。请明确控件名称，输入内容用双引号括起。',
  sensitive:'这条指令含受限制的操作或敏感字段。',
  ambiguous:'有多种解释或同名控件。请给控件全名加引号，必要时先消除重名。',
  missing:'当前窗口缺少目标控件。请用 :view 核对名称和类型。',
  indicator:'缺少唯一的结果标志。可以写「点击预览并核验预览状态已勾选」。',
  unavailable:'当前步骤所需的控件不可用。',
  occupied:'输入框已有其他内容，已保留原值。',
  changed:'控件身份或已核验的状态发生了变化。',
  limit:'一条任务最多允许九个操作。',
  panel:'窗口有弹层，请先处理弹层。',
}
const safe = text => text.replace(/[\p{C}\p{Zl}\p{Zp}]/gu,'�')
const quoted = text => JSON.stringify(safe(text))

function provider(spec,slot) {
  if (spec === undefined) return
  const match = /^(ollama|compatible|openai|anthropic|deepseek):(.+)$/u.exec(spec)
  if (!match) throw Error('provider')
  const [,provider,model] = match
  const apiKey = process.env['FREEDIVE_'+slot+'_KEY']
  const baseURL = provider === 'compatible' ? process.env['FREEDIVE_'+slot+'_BASE_URL'] : undefined
  return createModel({provider,model,apiKey,baseURL})
}

async function interactive(args) {
  if (!process.stdin.isTTY || !process.stdout.isTTY) throw Error('tty')
  const lifetime = new AbortController()
  const {signal} = lifetime
  const model = provider(args.model,'MODEL')
  const planner = provider(args.reviewer,'REVIEWER')
  const terminal = createInterface({input:process.stdin,output:process.stdout,terminal:true,historySize:0})
  const abort = () => lifetime.abort()
  terminal.on('SIGINT',abort)
  terminal.once('close',abort)
  process.once('SIGINT',abort)
  process.once('SIGTERM',abort)
  let session, log
  const ask = (message,until=signal) => terminal.question(message,{signal:until})
  async function allow(message,until=signal) {
    const nonce = String(randomInt(1000,10000))
    console.log('\n'+message)
    const answer = await ask('输入 '+nonce+' 仅允许本次，直接回车拒绝 › ',until)
    return !until.aborted && answer === nonce
  }
  try {
    const source = args.practice ? practice() : {pid:Number(args.pid),executable:args.driver}
    if (args.practice) {
      console.log('练习模式 · 仅操作内存中的模拟窗口，不访问桌面或模型服务。')
      log = {append() {},close() {}}
    } else {
      log = journal(join(homedir(),'.freedive','audit'))
      console.log('审计文件',quoted(log.path))
      log.append({phase:'catalog-requested'})
      const consent = await allow('允许读取 PID '+source.pid+' 的窗口标题？\n驱动 '+quoted(source.executable))
      log.append({phase:consent ? 'catalog-allowed' : 'catalog-denied'})
      if (!consent) return
    }
    session = await openDesktop({...source,signal})
    if (!session.windows.length) return console.log('没有可用的普通窗口。')
    for (const [i,w] of session.windows.entries()) console.log(i+1,quoted(w.title),'['+w.window+']')
    const number = await ask('选择要授权的窗口序号，无法区分时请回车退出 › ')
    if (!/^[1-9]\d?$/u.test(number)) return
    const selected = session.windows[Number(number)-1]
    if (!selected) return
    const {window,title} = selected
    const folded = text => text.normalize('NFKC').trim().toLowerCase().replace(/\s+/gu,' ')
    if (session.windows.some(w => w !== selected && folded(w.title) === folded(title))) {
      console.log('存在同名窗口，请先让窗口标题唯一。')
      return
    }
    const describe = (spec,slot) => spec?.startsWith('compatible:') ?
      quoted(spec)+' @ '+quoted(new URL(process.env['FREEDIVE_'+slot+'_BASE_URL']).origin) : spec && quoted(spec)
    const providers = [describe(args.model,'MODEL'),describe(args.reviewer,'REVIEWER')].filter(Boolean).join(' + ')
    const mode = providers ? '公开操作名称和已核验步骤会发送到 '+providers+'，可能产生费用。' :
      '本次使用本地解析，不请求模型。'
    log.append({phase:'window-requested'})
    const consent = await allow('允许本会话读取 '+quoted(title)+' ['+window+'] 的控件及普通输入框内容？\n'+
      mode+'\n每次写入都需再次确认。')
    log.append({phase:consent ? 'window-allowed' : 'window-denied'})
    if (!consent) return
    const authorize = target => !signal.aborted && target.pid === source.pid && target.window === window && target.title === title
    console.log('输入任务或 :view 查看控件，:quit 退出。Ctrl+C 撤回授权并关闭。')
    if (args.practice) console.log('可试用「'+practiceGoal+'」')
    while (!signal.aborted) {
      const goal = (await ask('\nFreedive › ')).trim()
      if (!goal || goal === ':quit') break
      if (goal === ':view') {
        log.append({phase:'inspection'})
        const view = await session.inspect(window,authorize,signal)
        if (view.panel) { console.log(issues.panel); continue }
        for (const row of view.controls) {
          const status = row.role === 'text' ? row.empty ? '空白' : '已填写' :
            row.role === 'check' ? row.checked ? '已勾选' : '未勾选' : '按钮'
          console.log('·',quoted(row.label),status,row.enabled ? '' : '（不可操作）')
        }
        continue
      }
      if (goal.length > 800 || /[\p{C}\p{Zl}\p{Zp}]/u.test(goal)) { console.log(issues.unsupported); continue }
      const host = createDesktopHost({
        session,window,authorize,model,planner,audit:log.append,invalidated:signal,
        onIssue:issue => console.log(issues[issue]),
        async approve(q,until) {
          const text = q.kind === 'action' ? '执行第 '+q.step+' 步？\n'+safe(q.detail) :
            q.history.length ? '目标状态已核对。确认结束任务？\n'+q.history.map(safe).join(' → ') :
              '目标状态已满足，本轮没有写入。确认结束任务？'
          const allowed = await allow(text,until)
          return {id:q.id,outcome:allowed ? 'allowed-once' : 'rejected'}
        },
      })
      try {
        const result = await host.submit(goal)
        console.log(result.status,'· 已派发',result.dispatched,'· 回执',result.receipts,'· 已核验',result.verified)
        if (result.dispatched > result.verified) {
          console.log('写入结果未确认。请核查窗口，本会话停止操作且不会重试。')
          break
        }
        if (result.status === 'audit-error' || result.status === 'failed') break
      } finally { await host.close() }
    }
  } catch (error) {
    if (!signal.aborted) throw error
  } finally {
    abort()
    terminal.close()
    process.off('SIGINT',abort)
    process.off('SIGTERM',abort)
    try { await session?.close(); log?.append({phase:'closed'}) }
    finally { log?.close() }
  }
}

async function main() {
  const options = {demo:{type:'boolean'},practice:{type:'boolean'},help:{type:'boolean'}}
  for (const key of ['driver','pid','model','reviewer']) options[key] = {type:'string'}
  const {values:args,tokens} = parseArgs({options,tokens:true,strict:true})
  if (args.help || !tokens.length) return console.log(usage)
  if (tokens.length !== Object.keys(args).length) throw Error('arguments')
  if (args.demo || args.practice) {
    if (tokens.length !== 1) throw Error('arguments')
    if (args.demo) return demonstrate()
  } else if (!args.driver || !isAbsolute(args.driver) || !/^[1-9]\d{0,9}$/u.test(args.pid) ||
      Number(args.pid) > 2147483647) throw Error('arguments')
  return interactive(args)
}

try { await main() }
catch (error) {
  const code = error instanceof DesktopError || error instanceof ModelError ? error.code :
    error.message === 'tty' ? '需在交互终端中运行' : '请核对启动参数、驱动和审计目录'
  console.error('Freedive 已停止 · '+code+'\n'+usage)
  process.exitCode = 1
}
