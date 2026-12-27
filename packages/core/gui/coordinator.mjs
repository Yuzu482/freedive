// Private, in-process controller for the two native front ends. The wire
// protocol admits neither driver commands nor executable paths.
import {homedir} from 'node:os'
import {join} from 'node:path'
import {createDesktopHost, DesktopError, openDesktop} from '@freedive/core/desktop'
import {createModel} from '@freedive/core/models'
import {journal} from '../bin/audit.mjs'
import {practice, practiceGoal} from '../bin/practice.mjs'

const issues = {
  unsupported:'请明确写出操作和控件名称，输入内容用双引号括起。',
  sensitive:'这条指令涉及受限制的操作或敏感字段。',
  ambiguous:'存在同名控件或多种解释，请明确控件全名。',
  missing:'没有找到对应控件，请核对窗口和控件名称。',
  indicator:'请指定按钮的结果，例如「点击预览并核验预览状态已勾选」。',
  unavailable:'目标控件暂时不可用。',occupied:'输入框已有其他内容，已保留原值。',
  changed:'控件或已核验的状态发生了变化。',limit:'每条任务最多包含九个操作。',
  panel:'请先处理目标窗口中的弹层。',
}
const outcomes = {
  done:'目标已核验。',denied:'审批未通过，已停止。',cancelled:'已停止任务。',
  stale:'窗口或控件发生变化，已停止。',timeout:'任务超时，审批已撤回。',
  'audit-error':'审计不可用，已撤销授权。','model-error':'模型请求失败，请检查模型设置和连接。',
  disagreement:'执行与复核的选择不一致，已停止。',unconfirmed:'未确认完成，请检查目标状态。',
  blocked:'无法确认操作，请检查指令与目标。',failed:'执行失败，请重新选择窗口。',
}
const errors = {
  permission:'缺少辅助功能权限，请检查系统设置后重试。',
  ambiguous:'存在同名窗口，请让窗口标题唯一后再选。',
  stale:'窗口已变化，请重新选择。',timeout:'等待窗口响应超时，请重新选择。',
  blocked:'窗口有弹层，请先处理。',limit:'目标窗口超出读取范围。',
}
const safe = s => s.replace(/[\p{C}\p{Zl}\p{Zp}]/gu,'�')
const labelKey = s => safe(s).normalize('NFKC').trim().toLowerCase().replace(/\s+/gu,' ')
const record = value => value !== null && typeof value === 'object' && !Array.isArray(value)
const only = (row,keys) => record(row) && Object.keys(row).every(k => keys.includes(k))

function provider(config, factory) {
  if (config == null) return
  if (!only(config,['provider','model','apiKey','baseURL','thinking'])) throw Error('configuration')
  const {provider,model,apiKey,baseURL,thinking} = config
  if (baseURL !== undefined && (provider !== 'compatible' || typeof baseURL !== 'string' || baseURL.length > 2048))
    throw Error('configuration')
  return factory({provider,model,apiKey,baseURL,thinking})
}

export function createCoordinator({send, driver, open = openDesktop, makeModel = createModel,
  makeJournal = () => journal(join(homedir(),'.freedive','audit'))}) {
  // One grant, one native pipe and one kernel at a time. Serialise ordinary
  // requests but let stop, revocation and decisions interrupt a pending ask.
  let grant, pending, quitting = false, tail = Promise.resolve(), serial = 0
  const emit = event => { if (!quitting) send(event) }
  const state = (status,message) => emit({type:'state',status,message})
  const current = g => grant === g && !g.life.signal.aborted

  function ask(g, question, signal) {
    const {id,kind,step} = question
    if (pending || !current(g) || signal.aborted) return Promise.resolve({id,outcome:'cancelled'})
    return new Promise(resolve => {
      const cancel = () => finish('cancelled')
      function finish(outcome) {
        if (pending?.finish !== finish) return
        pending = undefined
        signal.removeEventListener('abort',cancel)
        resolve({id,outcome})
        emit({type:'withdraw',id})
      }
      pending = {id,finish}
      signal.addEventListener('abort',cancel,{once:true})
      // Only the simulated device omits its synthetic PID and title line.
      const detail = kind === 'action'
        ? question.detail.split('\n',g.practice ? 1 : undefined).map(safe).join('\n')
        : question.history.length
        ? '已逐步核验 '+question.history.length+' 次操作。确认结束任务？'
        : '目标已满足，本轮没有写入。确认结束任务？'
      emit({type:'approval',id,step,kind,detail})
    })
  }

  // Invalidate synchronously. Wait for any already-dispatched write to drain
  // before freeing the driver or admitting another grant. Never retry it.
  function revoke(g) {
    if (!g) return
    g.life.abort()
    void g.kernel?.stop()
  }
  async function dispose(g) {
    if (!g) return
    revoke(g)
    let failed = false
    try { await g.session?.close() } catch { failed = true }
    try { g.log?.append({phase:'closed'}) } catch { failed = true }
    try { g.log?.close() } catch { failed = true }
    if (failed) throw Error('close')
  }
  function schedule(g, work) {
    tail = tail.then(async () => {
      if (!current(g)) return
      try { await work() }
      catch (error) {
        if (!current(g)) return
        grant = undefined
        try { await dispose(g) } catch { /* already revoked */ }
        emit({type:'released'})
        state('error',error instanceof DesktopError && errors[error.code] ||
          '无法访问目标，请检查驱动、系统权限和本地审计目录。')
      }
    })
    return tail
  }
  function change(next) {
    const old = grant
    grant = next
    revoke(old)
    tail = tail.then(async () => {
      try { await dispose(old) }
      catch {
        if (next && current(next)) { revoke(next); grant = undefined }
        emit({type:'released'})
        state('error','关闭设备或保存审计失败，请重启应用。')
        return
      }
      if (old || !next) emit({type:'released',...(old?.uncertain ? {message:old.uncertain} : {})})
    })
    return tail
  }
  async function bind(g, pid, token) {
    state('binding','正在核对窗口和控件…')
    const entry = g.entries?.find(row => row.token === token)
    if (pid !== g.pid || !entry || safe(entry.title) !== entry.title) throw new DesktopError('stale')
    const {window,title} = entry
    if (g.entries.some(row => row !== entry && labelKey(row.title) === labelKey(title)))
      throw new DesktopError('ambiguous')
    const authorize = target => current(g) && target.pid === pid && target.window === window && target.title === title
    g.log.append({phase:'window-allowed'})
    const tree = await g.session.inspect(window,authorize,g.life.signal)
    if (!current(g)) return
    if (tree.panel) throw new DesktopError('blocked')
    g.log.append({phase:'inspection'})
    g.target = {window,authorize}
    g.phase = 'bound'
    emit({type:'bound',pid,window:token,title,practice:g.practice,...(g.practice ? {goal:practiceGoal} : {})})
  }
  function select(message) {
    const simulated = message.type === 'practice'
    const g = {practice:simulated,life:new AbortController(),phase:'listing'}
    change(g)
    return schedule(g,async () => {
      const source = simulated ? practice() : {pid:message.pid,executable:driver}
      if (!Number.isSafeInteger(source.pid) || source.pid < 1 || source.pid > 2147483647)
        throw new DesktopError('invalid')
      g.pid = source.pid
      state('listing',simulated ? '正在准备离线练习…' : '正在读取所选应用的窗口标题…')
      g.log = simulated ? {append() {},close() {}} : makeJournal()
      g.log.append({phase:'catalog-allowed'})
      g.session = await open({...source,signal:g.life.signal})
      if (!current(g)) return
      // Native numbers can repeat across helpers. Bind UI choices to just
      // this catalog, even if the same PID is selected twice.
      g.entries = g.session.windows.map(w => ({...w,token:'w'+(++serial)}))
      if (simulated) return bind(g,g.pid,g.entries[0].token)
      g.phase = 'windows'
      emit({type:'windows',pid:g.pid,windows:g.entries.map(e => ({window:e.token,title:e.title}))})
    })
  }
  async function run(g, message) {
    if (g.stopping) {
      g.phase = 'bound'
      return emit({type:'result',status:'cancelled',dispatched:0,receipts:0,verified:0,message:outcomes.cancelled})
    }
    const goal = typeof message.goal === 'string' ? message.goal.trim() : ''
    if (!only(message,['type','goal','model','reviewer']) || !goal || goal.length > 800 || safe(goal) !== goal) {
      g.phase = 'bound'
      return state('blocked','请输入不超过 800 字的单行指令。')
    }
    let model, planner, issue, result
    if (!g.practice) {
      try {
        model = provider(message.model,makeModel)
        planner = provider(message.reviewer,makeModel)
      } catch {
        g.phase = 'bound'
        return state('error','请检查模型名称、服务地址和密钥。')
      }
    }
    const kernel = g.kernel = createDesktopHost({
      session:g.session,...g.target,invalidated:g.life.signal,model,planner,approvalLanguage:'zh',
      audit(event) {
        const recorded = g.log.append(event)
        if (event.phase === 'verified' && current(g) && !g.stopping && recorded !== false)
          state('running','第 '+event.step+' 步已回读核验，正在检查后续操作…')
        return recorded
      },
      onIssue:code => { issue = code },
      approve:(question,signal) => ask(g,question,signal),
    })
    try {
      const job = kernel.submit(goal)
      state('running',model || planner ? '正在核对控件并请求模型…' : '正在本地核对控件…')
      result = await job
    } finally { await kernel.close(); g.kernel = undefined }
    const {status,dispatched,receipts,verified} = result
    if (dispatched > verified) g.uncertain = '有操作尚未核验，请检查窗口。已解除授权，不会重试。'
    if (!current(g)) return
    let closingError = false
    if (g.uncertain || status === 'audit-error' || status === 'failed') {
      grant = undefined
      try { await dispose(g) } catch { closingError = true }
      emit({type:'released'})
    } else g.phase = 'bound'
    const text = (g.uncertain || issues[issue] || outcomes[status] || '任务已停止。') +
      (closingError ? ' 关闭设备或保存审计失败，请重启应用。' : '')
    emit({type:'result',status,dispatched,receipts,verified,
      message:text+'  派发 '+dispatched+' · 回执 '+receipts+' · 核验 '+verified})
  }

  function receive(message) {
    if (quitting) return tail
    if (!record(message)) return change()
    const {type} = message
    if (type === 'quit') { quitting = true; return change() }
    if (type === 'release') return change()
    if (type === 'decision') {
      if (pending && message.id === pending.id && only(message,['type','id','allow']) &&
          typeof message.allow === 'boolean') pending.finish(message.allow ? 'allowed-once' : 'rejected')
      return
    }
    if (type === 'practice' || type === 'list') return select(message)
    const g = grant
    if (type === 'stop') {
      if (g?.phase === 'running') {
        g.stopping = true
        void g.kernel?.stop()
        state('stopping','正在停止，等待已派发的操作返回…')
        return tail
      }
      if (g && ['listing','binding'].includes(g.phase)) return change()
      return
    }
    if (type === 'bind' && g?.phase === 'windows') {
      g.phase = 'binding'
      return schedule(g,() => bind(g,message.pid,message.window))
    }
    if (type === 'submit' && g?.phase === 'bound') {
      g.phase = 'running'
      g.stopping = false
      return schedule(g,() => run(g,message))
    }
    if (!g || ['windows','bound'].includes(g.phase)) state('blocked','请先选择应用并授权读取一个窗口。')
  }
  return {receive,close:() => receive({type:'quit'})}
}
