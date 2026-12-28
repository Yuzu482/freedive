#!/usr/bin/env node
import {randomInt} from 'node:crypto'
import {homedir} from 'node:os'
import {isAbsolute,join} from 'node:path'
import {createInterface} from 'node:readline/promises'
import {parseArgs} from 'node:util'
import {createDesktopExperience,createDesktopHost,createDesktopWorkflow,createEffectLearning,createRouteMemory,DesktopError,openDesktop} from '@freedive/core/desktop'
import {createModel,ModelError} from '@freedive/core/models'
import {journal} from './audit.mjs'
import {advancedGoal,demonstrate,practice,practiceGoal} from './practice.mjs'

const usage = [
  'Freedive · 独立桌面宿主',
  '  freedive-desktop --demo                    离线模拟，不读写真实窗口',
  '  freedive-desktop --practice                交互练习，使用内存控件',
  '  freedive-desktop --pid 进程号 --driver 驱动绝对路径',
  '    [--model ollama:模型名] [--reviewer deepseek:模型名]',
  '  freedive-desktop --workflow --driver 驱动绝对路径',
  '    跨窗口任务仅使用本地解析。交互输入每段的 PID 和目标，PID 留空结束编排。',
  '  默认使用本地指令解析。输入 :view 查看控件，:regions 查看结果区域，:quit 退出，Ctrl+C 停止并关闭。',
  '  单窗口顺序学习默认关闭。:memory on 开启，:memory off 关闭并清除顺序经验，:forget 或 :forget-all 清除本次授权的所有经验。',
].join('\n')

const issues = {
  unsupported:'没有完整理解指令。请明确控件名称，输入内容用双引号括起。',
  sensitive:'这条指令含受限制的操作或敏感字段。',
  ambiguous:'有多种解释或同名控件。请给控件全名加引号，必要时先消除重名。',
  missing:'当前窗口缺少目标控件。请用 :view 核对名称和类型。',
  'no-route':'没有可核验的入口。请先写出明确的展开和操作步骤，完成后可再次使用目标模式。',
  'not-appeared':'等待结束，后续控件仍未出现。已停止，不会重复点击。请用 :view 核对当前界面。',
  unstable:'后续控件的身份或状态不稳定。已停止，不会重复点击。请用 :view 核对当前界面。',
  indicator:'缺少唯一的结果标志。可以写「点击预览并核验预览状态已勾选」。',
  'already-satisfied':'核验条件已满足，无法证明本次点击生效。未点击该按钮，请指定会发生变化的核验条件。',
  evidence:'缺少完整、可核验的结果。请用 :regions 检查区域名称和内容是否完整。',
  unavailable:'当前步骤所需的控件不可用。',
  occupied:'输入框已有其他内容，已保留原值。',
  changed:'控件身份或已核验的状态发生了变化。',
  limit:'任务超出规划范围。请拆分任务，每次最多六个目标、九个操作。',
  panel:'窗口有弹层，请先处理弹层。',
}
const safe = text => text.replace(/[\p{C}\p{Zl}\p{Zp}]/gu,'�')
const inactive = '当前桌面已锁定或会话不可用。恢复后请重新选择窗口并授权。'
const quoted = text => JSON.stringify(safe(text))
const validPid = pid => /^[1-9]\d{0,9}$/u.test(pid) && Number(pid)<=2147483647

async function choose(windows,ask,until) {
  if (!windows.length) { console.log('没有可用的普通窗口。'); return }
  for (const [i,w] of windows.entries()) console.log(i+1,quoted(w.title),'['+w.window+']')
  const number = await ask('选择要授权的窗口序号，无法区分时请回车退出 › ',until)
  if (!/^[1-9]\d?$/u.test(number)) return
  const selected = windows[Number(number)-1]
  if (!selected) return
  const folded = text => text.normalize('NFKC').trim().toLowerCase().replace(/\s+/gu,' ')
  if (windows.some(w => w !== selected && folded(w.title) === folded(selected.title))) {
    console.log('存在同名窗口，请先让窗口标题唯一。')
    return
  }
  return selected
}

export async function collect(ask) {
  console.log('跨窗口任务 · 最多 16 段。每段重新授权，只使用本地解析。输入 :quit 放弃，Ctrl+C 停止。')
  const stages=[]
  for (;;) {
    const pid=(await ask('第 '+(stages.length+1)+' 段 PID，直接回车开始 › ')).trim()
    if (!pid) return stages
    if (pid===':quit') return []
    if (stages.length>=16) { console.log('超出 16 段限制，任务未开始。'); return [] }
    if (!validPid(pid)) { console.log('请输入有效的进程号。'); continue }
    const goal=(await ask('本段目标 › ')).trim()
    if (goal===':quit') return []
    if (goal.startsWith(':')) { console.log('跨窗口任务不支持终端命令，任务未开始。'); return [] }
    if (!goal || goal.length>800 || safe(goal)!==goal) {
      console.log('目标不能为空或超过 800 字，限单行。任务未开始。')
      return []
    }
    stages.push({pid:Number(pid),goal})
  }
}

async function runWorkflow(stages,driver,log,signal,ask,allow,approve) {
  let position
  const workflow=createDesktopWorkflow({
    approvalLanguage:'zh',
    audit:event=>log.append(event),
    onProgress({taskId,stage,total,completed,verified}){
      position={taskId,stage}
      console.log('第 '+stage+'/'+total+' 段 · 已完成 '+completed+' 段 · 已核验 '+verified+' 次操作')
    },
    async open(pid,until) {
      log.append({...position,phase:'catalog-requested'})
      const granted=await allow('允许读取 PID '+pid+' 的窗口标题？\n驱动 '+quoted(driver),until)
      log.append({...position,phase:granted?'catalog-allowed':'catalog-denied'})
      if (!granted || signal.aborted || until.aborted) return
      return openDesktop({pid,executable:driver,signal:until})
    },
    async selectWindow({id,pid,windows,stage},until) {
      const selected=await choose(windows,ask,until)
      if (!selected) return {id}
      const {title,window}=selected
      const granted=await allow('第 '+stage+' 段 · PID '+pid+' · '+quoted(title)+' ['+window+']\n'+
        '目标 '+quoted(stages[stage-1].goal)+'\n允许读取并在等待审批时复查本窗口的控件、普通输入框内容及指令指定的结果区域？\n'+
        '每次写入都要单独审批，本段结束后撤销窗口授权。',until)
      return granted ? {id,window} : {id}
    },
    authorize:()=>!signal.aborted,
    onIssue:issue=>console.log(issues[issue].replace('请用 :view','请')),
    onClarification:hint=>console.log(safe(hint.detail)),
    approve,
  })
  const stop=()=>{void workflow.stop().catch(()=>{})}
  signal.addEventListener('abort',stop,{once:true})
  try {
    signal.throwIfAborted()
    const r=await workflow.submit(stages)
    console.log(r.status,'· 已完成',r.completed+'/'+r.total,'段 · 派发',r.dispatched,'· 回执',r.receipts,'· 已核验',r.verified)
    if (r.dispatched>r.verified) console.log('写入结果未确认，请核查窗口。已停止，不会重试。')
    else if (r.status==='stale') console.log('界面或授权已变化，旧审批已失效。请重新核对窗口。')
  } finally {
    signal.removeEventListener('abort',stop)
    await workflow.close()
  }
}

function provider(spec,slot) {
  if (spec === undefined) return
  const match = /^(ollama|compatible|openai|anthropic|deepseek):(.+)$/u.exec(spec)
  if (!match) throw Error('provider')
  const [,provider,model] = match
  const apiKey = process.env['FREEDIVE_'+slot+'_KEY']
  const baseURL = provider === 'compatible' ? process.env['FREEDIVE_'+slot+'_BASE_URL'] : undefined
  return createModel({provider,model,apiKey,baseURL})
}

// One terminal invocation owns one window grant. Never pool evidence by
// title, PID or a native helper's window token. Workflows do not use this.
export function terminalMemory(log) {
  const learning=createEffectLearning(), routeMemory=createRouteMemory()
  let experience
  function clear() {
    experience?.memory.clear()
    routeMemory.clear()
    learning.clear()
  }
  return {
    get options() { return {learning,routeMemory,experience} },
    clear,
    command(goal) {
      if (!goal.startsWith(':')) return false
      if (goal===':memory on') {
        log?.append({phase:'order-enabled'})
        experience??=Object.freeze({memory:createDesktopExperience(),application:'terminal-window'})
        console.log('已开启本次授权的顺序学习。两次核验通过的明确操作顺序可用于并列复选框目标。')
      } else if (goal===':memory off') {
        experience?.memory.clear()
        experience=undefined
        log?.append({phase:'order-disabled'})
        console.log('已关闭顺序学习并清除顺序经验。')
      } else if (goal===':forget' || goal===':forget-all') {
        clear()
        log?.append({phase:goal===':forget-all' ? 'memory-cleared-all' : 'memory-cleared'})
        console.log('已清除本次授权的顺序、入口、依赖和操作经验。')
      } else console.log('终端命令无效。:correct 仅用于带顺序建议的动作审批。')
      return true
    },
  }
}

async function confirmation(ask,message,until,canCorrect=false) {
  const nonce=String(randomInt(1000,10000))
  console.log('\n'+message)
  const hint=canCorrect ? '，输入 :correct 拒绝并撤回这条顺序建议' : ''
  const answer=await ask('输入 '+nonce+' 仅允许本次，直接回车拒绝'+hint+' › ',until)
  if (!until.aborted && answer===nonce) return {outcome:'allowed-once'}
  if (!until.aborted && canCorrect && answer===':correct') return {outcome:'rejected',correction:'order'}
  return {outcome:'rejected'}
}

export async function terminalDecision(q,until,ask) {
  const text = q.kind === 'action' ? '执行第 '+q.step+' 步？\n'+q.detail.split('\n').map(safe).join('\n') :
    q.history.length ? '目标状态已核对。确认结束'+(q.stage?'本段':'任务')+'？\n'+q.history.map(safe).join(' → ') :
      '目标状态已满足，本轮没有写入。确认结束'+(q.stage?'本段':'任务')+'？'
  const answer=await confirmation(ask,(q.stage?'第 '+q.stage+' 段 · ':'')+text,until,
    q.kind==='action' && !!q.orderHint)
  return {id:q.id,...answer}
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
  let session, log, memory
  const ask = (message,until=signal) => terminal.question(message,{signal:until})
  const allow=async (message,until=signal)=>(await confirmation(ask,message,until)).outcome==='allowed-once'
  const approve=(q,until)=>terminalDecision(q,until,ask)
  try {
    if (args.workflow) {
      const stages=await collect(ask)
      if (!stages.length || signal.aborted) return
      log=journal(join(homedir(),'.freedive','audit'))
      console.log('审计文件',quoted(log.path))
      await runWorkflow(stages,args.driver,log,signal,ask,allow,approve)
      return
    }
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
    const selected = await choose(session.windows,ask,signal)
    if (!selected) return
    const {window,title} = selected
    const describe = (spec,slot) => spec?.startsWith('compatible:') ?
      quoted(spec)+' @ '+quoted(new URL(process.env['FREEDIVE_'+slot+'_BASE_URL']).origin) : spec && quoted(spec)
    const providers = [describe(args.model,'MODEL'),describe(args.reviewer,'REVIEWER')].filter(Boolean).join(' + ')
    const mode = providers ? '公开操作名称和已核验步骤会发送到 '+providers+'，可能产生费用。' :
      '本次使用本地解析，不请求模型。'
    log.append({phase:'window-requested'})
    const consent = await allow('允许本会话读取 '+quoted(title)+' ['+window+'] 的控件及普通输入框内容？\n'+
      (args.practice?'':'审批等待期间会在同一授权窗口内复查界面变化。\n')+
      '明确要求核验区域或使用 :regions 时，还会读取可用的列表、表格和静态文本。\n'+
      mode+'\n每次写入都需再次确认。')
    log.append({phase:consent ? 'window-allowed' : 'window-denied'})
    if (!consent) return
    const authorize = target => !signal.aborted && target.pid === source.pid && target.window === window && target.title === title
    memory=terminalMemory(log)
    console.log('输入任务，:view 查看控件，:regions 查看结果区域，:quit 退出。Ctrl+C 撤回授权并关闭。')
    console.log('用「目标：」指定最多六个最终状态，用分号隔开。宿主会查找入口，每步单独审批。')
    console.log('顺序学习默认关闭。:memory on 开启，:memory off 关闭并清除顺序经验，:forget 或 :forget-all 清除本次授权的所有经验。')
    if (args.practice) {
      console.log('可试用「'+practiceGoal+'」')
      console.log('试试展开后出现的控件「'+advancedGoal+'」')
      console.log('也可以试试「目标：注释已勾选；在说明中输入“海风”」，观察两个目标如何共享入口。')
      console.log('依赖练习可交替执行「勾选自定义」和「取消勾选自定义」两轮，再试「目标：在边距中输入“12”」。')
    }
    while (!signal.aborted) {
      const goal = (await ask('\nFreedive › ')).trim()
      if (!goal || goal === ':quit') break
      if (goal === ':regions') {
        log.append({phase:'region-inspection'})
        const view = await session.inspectRegions(window,authorize,signal)
        if (view.panel) { console.log(issues.panel); continue }
        if (!view.regions.length) console.log('未找到可读取的结果区域。')
        for (const row of view.regions) console.log('·',row.role,quoted(row.label),row.count,
          row.complete ? '完整' : '不完整',row.selectedCount === undefined ? '' : '选中 '+row.selectedCount)
        continue
      }
      if (goal === ':view') {
        log.append({phase:'inspection'})
        const view = await session.inspect(window,authorize,signal)
        if (view.panel) { console.log(issues.panel); continue }
        for (const row of view.controls) {
          const status = row.role === 'text' ? (row.multiline ? '多行 · ' : '') + (row.empty ? '空白' : '已填写') +
            (row.canInsert ? ' · 可插入并核验筛选结果' : '') :
            row.role === 'popup' ? '下拉框 · '+row.options.length+' 项' :
            'selected' in row ? (row.role === 'tab' ? '标签页' : '单选按钮')+(row.selected ? ' · 已选中' : ' · 未选中') :
            row.role === 'check' ? row.checked ? '已勾选' : '未勾选' : '按钮'
          console.log('·',quoted(row.label),status,row.enabled ? '' : '（不可操作）')
        }
        continue
      }
      if (memory.command(goal)) continue
      if (goal.length > 800 || /[\p{C}\p{Zl}\p{Zp}]/u.test(goal)) { console.log(issues.unsupported); continue }
      const host = createDesktopHost({
        session,window,authorize,model,planner,invalidated:signal,...memory.options,approvalLanguage:'zh',
        live:args.practice ? undefined : {},
        audit(event) {
          const result = log.append(event)
          if (event.phase==='replanned' && result!==false) console.log('目标状态或入口已变化，正在重新核对。后续操作需要重新审批。')
          return result
        },
        onEffect({verdict,indicators}) {
          if (verdict === 'partial') console.log(indicators
            ? '操作仅部分生效，已满足 '+indicators.after+'/'+indicators.total+' 项。'
            : '操作仅部分生效，预期结果未得到完整核验。')
          if (verdict === 'ineffective') console.log('在核验时限内未观察到预期变化。')
        },
        onIssue:issue => console.log(issues[issue]),
        onClarification:hint => console.log(safe(hint.detail)),
        onPrerequisite:hint => console.log(safe(hint.detail)),
        approve,
      })
      try {
        const result = await host.submit(goal)
        console.log(result.status,'· 已派发',result.dispatched,'· 回执',result.receipts,'· 已核验',result.verified)
        if (result.dispatched > result.verified) {
          console.log('写入结果未确认。请核查窗口，本会话停止操作且不会重试。')
          break
        }
        if (session.failure === 'inactive') console.log(inactive)
        if (session.failure || result.status === 'audit-error' || result.status === 'failed') break
      } finally { await host.close() }
    }
  } catch (error) {
    if (!signal.aborted) throw error
  } finally {
    abort()
    memory?.clear()
    terminal.close()
    process.off('SIGINT',abort)
    process.off('SIGTERM',abort)
    try { await session?.close(); log?.append({phase:'closed'}) }
    finally { log?.close() }
  }
}

export function desktopArguments(argv) {
  const options = {demo:{type:'boolean'},practice:{type:'boolean'},help:{type:'boolean'},workflow:{type:'boolean'}}
  for (const key of ['driver','pid','model','reviewer']) options[key] = {type:'string'}
  const {values:args,tokens} = parseArgs({args:argv,options,tokens:true,strict:true})
  if (args.workflow) {
    if (tokens.length!==2 || !args.driver || !isAbsolute(args.driver) || safe(args.driver)!==args.driver)
      throw Error('arguments')
    return args
  }
  if (args.help || !tokens.length) return {help:true}
  if (tokens.length !== Object.keys(args).length) throw Error('arguments')
  if (args.demo || args.practice) {
    if (tokens.length !== 1) throw Error('arguments')
  } else if (!args.driver || !isAbsolute(args.driver) || !validPid(args.pid)) throw Error('arguments')
  return args
}

async function main() {
  const args=desktopArguments(process.argv.slice(2))
  if (args.help) return console.log(usage)
  if (args.demo) return demonstrate()
  return interactive(args)
}

// Node 24.0 and 24.1 do not define import.meta.main.
try { if (import.meta.main!==false) await main() }
catch (error) {
  const code = error instanceof DesktopError || error instanceof ModelError ? error.code :
    error.message === 'tty' ? '需在交互终端中运行' : '请核对启动参数、驱动和审计目录'
  console.error('Freedive 已停止 · '+(code === 'inactive' ? inactive : code+'\n'+usage))
  process.exitCode = 1
}
