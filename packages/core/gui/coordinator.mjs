// Private, in-process controller for the two native front ends. The wire
// protocol admits neither driver commands nor executable paths.
import {randomUUID} from 'node:crypto'
import {homedir} from 'node:os'
import {join} from 'node:path'
import {createDesktopExperience, createDesktopHost, createEffectLearning, createRouteMemory, DesktopError, openDesktop} from '@freedive/core/desktop'
import {createModel} from '@freedive/core/models'
import {journal} from '../bin/audit.mjs'
import {practice, practiceGoal} from '../bin/practice.mjs'

const issues = {
  unsupported:'请明确写出操作和控件名称，输入内容用双引号括起。',
  sensitive:'这条指令涉及受限制的操作或敏感字段。',
  ambiguous:'存在同名控件或多种解释，请明确控件全名。',
  missing:'没有找到对应控件，请核对窗口和控件名称。',
  'no-route':'没有找到可核验的入口。可以先明确写出展开和操作步骤，成功后再使用目标模式。',
  'not-appeared':'等待结束，后续控件仍未出现。已停止，不会重复点击。请检查当前界面。',
  unstable:'后续控件的身份或状态不稳定。已停止，不会重复点击。请检查当前界面。',
  indicator:'请指定按钮的结果，例如「点击预览并核验预览状态已勾选」。',
  'already-satisfied':'核验条件已满足，无法证明本次点击生效。未点击该按钮，请指定会发生变化的核验条件。',
  evidence:'无法完整核对指定的结果区域，或当前内容不足以证明操作生效。未执行新操作。',
  unavailable:'目标控件暂时不可用。',occupied:'输入框已有其他内容，已保留原值。',
  changed:'控件或已核验的状态发生了变化。',limit:'任务超出规划范围。请拆分任务，每次最多六个目标、九个操作。',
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
  inactive:'当前桌面已锁定或会话不可用。恢复后请重新选择窗口并授权。',
  unavailable:'无法取得可靠的窗口或控件信息，已停止。请检查目标应用的辅助功能状态。',
  permission:'缺少辅助功能权限，请检查系统设置后重试。',
  ambiguous:'存在同名窗口，请让窗口标题唯一后再选。',
  stale:'窗口已变化，请重新选择。',timeout:'等待窗口响应超时，请重新选择。',
  blocked:'窗口有弹层，请先处理。',limit:'目标窗口超出读取范围。',
}
const safe = s => s.replace(/[\p{C}\p{Zl}\p{Zp}]/gu,'�')
const labelKey = s => safe(s).normalize('NFKC').trim().toLowerCase().replace(/\s+/gu,' ')
const record = value => value !== null && typeof value === 'object' && !Array.isArray(value)
const only = (row,keys) => record(row) && Object.keys(row).every(k => keys.includes(k))

// Explicit opt-in. An arrow in a quoted value is data. Never infer a target
// application, or send the remaining instructions to this window's provider.
const workflowPrefix = /^(?:跨窗|workflow)\s*[:：]\s*/iu
function splitGoals(text) {
  const goals = []
  const quotes = new Map([['“','”'],['「','」'],['"','"']])
  let start=0, end
  for (let i=0; i<text.length; i++) {
    const c=text[i]
    if (end) {
      if (c===end) end=undefined
      else if (quotes.has(c) || c==='\\') return
    } else if (quotes.has(c)) end=quotes.get(c)
    else if (c==='”' || c==='」') return
    else if (c==='→') { goals.push(text.slice(start,i).trim()); start=i+1 }
  }
  goals.push(text.slice(start).trim())
  if (!end && goals.length>=2 && goals.length<=16 &&
      goals.every(s=>s && !s.startsWith(':') && !workflowPrefix.test(s))) return goals
}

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
  let grant, pending, handoff, transferring, quitting = false, tail = Promise.resolve(), serial = 0
  // Only order evidence can span grants. The native picker supplies the
  // process birth stamp. A missing stamp limits opt-in to this grant.
  const memory = createDesktopExperience(), enabled = new Set()
  const emit = event => { if (!quitting) send(event) }
  const state = (status,message) => emit({type:'state',status,message})
  const current = g => grant === g && !g.life.signal.aborted

  function ask(g, question, signal) {
    const {id,kind,step} = question
    const canCorrect = kind==='action' && !!question.orderHint
    if (pending || !current(g) || signal.aborted) return Promise.resolve({id,outcome:'cancelled'})
    return new Promise(resolve => {
      const cancel = () => finish('cancelled')
      function finish(outcome, correction) {
        if (pending?.finish !== finish) return
        pending = undefined
        signal.removeEventListener('abort',cancel)
        resolve(correction ? {id,outcome,correction} : {id,outcome})
        emit({type:'withdraw',id})
      }
      pending = {id,finish,canCorrect}
      signal.addEventListener('abort',cancel,{once:true})
      // Only the simulated device omits its synthetic PID and title line.
      const finishAt=g.route && g.route.stage<g.route.total ? '本段并选择下一窗口' : '任务'
      const detail = kind === 'action'
        ? question.detail.split('\n').filter(line=>!g.practice || !line.startsWith('PID '+g.pid+' · ')).map(safe).join('\n')
        : question.history.length
        ? '已逐步核验 '+question.history.length+' 次操作。确认结束'+finishAt+'？'
        : '目标已满足，本轮没有写入。确认结束'+finishAt+'？'
      const route=g.route
      const prefix=route ? '跨窗任务 '+route.stage+'/'+route.total+' · 此前已核验 '+route.verified+' 次操作\n' : ''
      emit({type:'approval',id,step,kind,detail:prefix+detail,...(canCorrect ? {canCorrect} : {})})
    })
  }

  // Invalidate synchronously. Wait for any already-dispatched write to drain
  // before freeing the driver or admitting another grant. Never retry it.
  function revoke(g) {
    if (!g) return
    g.life.abort()
    g.learning?.clear()
    g.routes?.clear()
    if (g.ephemeral && enabled.delete(g.scope)) memory.clear(g.scope)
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
  function forget() {
    clearTimeout(handoff?.timer)
    handoff=undefined
  }
  function change(next,continuation) {
    forget()
    transferring=continuation
    const old = grant
    grant = next
    revoke(old)
    tail = tail.then(async () => {
      try { await dispose(old) }
      catch {
        if (transferring===continuation) transferring=undefined
        if (next && current(next)) { revoke(next); grant = undefined }
        emit({type:'released'})
        state('error','关闭设备或保存审计失败，请重启应用。')
        return
      }
      if (continuation && transferring!==continuation) return
      if (continuation) {
        transferring=undefined
        const id=randomUUID()
        const {stage,total,verified}=continuation
        handoff={id,route:continuation,practice:old.practice,expires:performance.now()+120000,
          timer:setTimeout(forget,120000).unref()}
        emit({type:'released',continuation:id,
          message:'已完成 '+(stage-1)+'/'+total+' 段，已核验 '+verified+' 次操作。请在两分钟内选择下一应用。'})
      } else if (old || !next) emit({type:'released',...(old?.uncertain ? {message:old.uncertain} : {})})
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
    const next=g.resume
    emit({type:'bound',pid,window:token,title,practice:g.practice,...(g.practice ? {goal:practiceGoal} : {}),
      ...(next ? {nextGoal:next.goals[0],message:'第 '+next.stage+'/'+next.total+' 段。请核对目标后提交，修改指令会另起任务。'} : {})})
  }
  function select(message) {
    const simulated = message.type === 'practice'
    const g = {practice:simulated,life:new AbortController(),phase:'listing'}
    if (message.continuation!==undefined) {
      if (!handoff || handoff.id!==message.continuation || handoff.practice!==simulated ||
          performance.now()>=handoff.expires) {
        change()
        return tail=tail.then(()=>state('error','接续请求已失效，请重新选择应用。'))
      }
      g.resume=handoff.route
    }
    change(g)
    return schedule(g,async () => {
      const source = simulated ? practice() : {pid:message.pid,executable:driver}
      if (!Number.isSafeInteger(source.pid) || source.pid < 1 || source.pid > 2147483647)
        throw new DesktopError('invalid')
      g.pid = source.pid
      const stamp = message.instance
      g.ephemeral = !simulated && !(typeof stamp==='string' && /^[1-9][0-9]{0,19}$/u.test(stamp))
      g.scope = simulated ? 'practice' : g.ephemeral ? randomUUID() : g.pid+'@'+stamp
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
  function manage(g, command) {
    const key = g.scope
    const log = phase => {
      if (g.log.append({phase})===false) throw Error('audit')
    }
    g.phase = 'bound'
    switch (command) {
      case ':memory on':
        log('order-enabled')
        if (!enabled.has(key) && enabled.size===32) {
          const oldest = enabled.values().next().value
          enabled.delete(oldest)
          memory.clear(oldest)
        }
        enabled.add(key)
        return state('idle',(g.ephemeral ? '本次授权' : g.practice ? '离线练习' : '当前应用进程')+
          '已开启顺序建议。两次核验相同顺序后可用于无序目标。输入 :memory off 关闭并清除。')
      case ':memory off':
        enabled.delete(key)
        memory.clear(key)
        log('order-disabled')
        return state('idle','已关闭并清除当前范围的顺序建议。')
      case ':forget':
      case ':forget-all': {
        const all = command===':forget-all'
        if (all) memory.clear()
        else memory.clear(key)
        g.routes?.clear()
        g.learning?.clear()
        log(all ? 'memory-cleared-all' : 'memory-cleared')
        return state('idle','已清除'+(all ? '所有范围' : '当前范围')+'的顺序经验及本窗口的路线与依赖经验。开关保持原样。')
      }
      default:
        return state('blocked','可用命令为 :memory on、:memory off、:forget 和 :forget-all。')
    }
  }
  async function run(g, message) {
    const resume=g.resume
    g.resume=undefined
    g.route=undefined
    if (g.stopping) {
      g.phase = 'bound'
      return emit({type:'result',status:'cancelled',dispatched:0,receipts:0,verified:0,message:outcomes.cancelled})
    }
    let goal = typeof message.goal === 'string' ? message.goal.trim() : ''
    if (!only(message,['type','goal','model','reviewer','lookahead']) || !goal || goal.length > 800 || safe(goal) !== goal) {
      g.phase = 'bound'
      return state('blocked','请输入不超过 800 字的单行指令。')
    }
    if (goal.startsWith(':')) return manage(g,goal)
    if (workflowPrefix.test(goal)) {
      const goals=splitGoals(goal.replace(workflowPrefix,''))
      if (!goals) {
        g.phase='bound'
        return state('blocked','请用 → 分隔 2 至 16 段完整的跨窗指令，检查引号和空白段。')
      }
      g.route={taskId:randomUUID(),stage:1,total:goals.length,verified:0,goals}
      goal=goals[0]
    } else if (goal===resume?.goals[0]) g.route=resume
    const route=g.route
    const position=route && {taskId:route.taskId,stage:route.stage}
    // Never accept another model, callback, command or approval via this flag.
    // Practice does not resolve any provider, including one saved in the panel.
    const mode = g.practice ? undefined : message.lookahead
    if (mode !== undefined && (!['serial','overlap'].includes(mode) || !message.model)) {
      g.phase = 'bound'
      return state('error','请先配置执行模型，并选择有效的后续规划模式。')
    }
    let model, planner, issue, result, effect, prerequisite, clarification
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
      live:g.practice ? undefined : {},
      ...(mode ? {lookahead:{mode,model}} : {}),
      learning:g.learning ??= createEffectLearning(),
      routeMemory:g.routes ??= createRouteMemory(),
      experience:enabled.has(g.scope) ? {memory,application:g.scope} : undefined,
      onEffect:report => { effect = report },
      audit(event) {
        const recorded = g.log.append(position ? {...event,...position} : event)
        if (event.phase === 'verified' && current(g) && !g.stopping && recorded !== false)
          state('running','第 '+event.step+' 步已回读核验，正在检查后续操作…')
        if (event.phase === 'replanned' && current(g) && !g.stopping && recorded !== false)
          state('running','目标状态或入口已变化，正在重新核对。后续操作需要重新审批。')
        return recorded
      },
      onIssue:code => { issue = code },
      onClarification:hint => { clarification = safe(hint.detail) },
      onPrerequisite:hint => { prerequisite = safe(hint.detail) },
      approve:(question,signal) => ask(g,question,signal),
    })
    try {
      const job = kernel.submit(goal)
      state('running',model || planner ? '正在核对控件并请求模型…' : '正在本地核对控件…')
      result = await job
    } finally { await kernel.close(); g.kernel = undefined }
    const {status,dispatched,receipts,verified} = result
    g.route=undefined
    if (dispatched > verified) {
      const {verdict,indicators} = effect ?? {}
      const reason = verdict === 'partial' && indicators ? '仅部分生效，已满足 '+indicators.after+'/'+indicators.total+' 项。' :
        verdict === 'partial' ? '仅部分生效，预期结果尚未核验。' :
        verdict === 'ineffective' ? '未观察到预期变化，结果尚未核验。' : '有操作尚未核验。'
      g.uncertain = reason + '请检查窗口。已解除授权，不会重试。'
    }
    if (!current(g)) return
    let closingError = false
    const failure = g.session.failure
    if (route && route.goals.length>1 && !g.stopping && !failure && status==='done' &&
        verified===dispatched && receipts===verified) {
      // Queue disposal behind this run. Never await our own serial tail.
      g.disposal=change(undefined,{...route,goals:route.goals.slice(1),stage:route.stage+1,verified:route.verified+verified})
      return
    }
    if (g.uncertain || failure || status === 'audit-error' || status === 'failed') {
      grant = undefined
      try { await dispose(g) } catch { closingError = true }
      emit({type:'released'})
    } else g.phase = 'bound'
    const explanation = status==='blocked' && issue==='unavailable' && prerequisite
      ? issues.unavailable+' '+prerequisite : issue==='ambiguous' && clarification ? clarification : issues[issue]
    const text = (g.uncertain || errors[failure] || explanation || (status === 'done' && !dispatched && '目标已满足，本轮没有写入。') ||
      outcomes[status] || '任务已停止。') +
      (closingError ? ' 关闭设备或保存审计失败，请重启应用。' : '')
    const progress=route ? '跨窗任务完成 '+(route.stage-Number(status!=='done'))+'/'+route.total+
      ' 段，累计核验 '+(route.verified+verified)+' 次。' : ''
    emit({type:'result',status,dispatched,receipts,verified,
      message:progress+text+'  派发 '+dispatched+' · 回执 '+receipts+' · 核验 '+verified})
  }

  function receive(message) {
    if (quitting) return tail
    if (!record(message)) return change()
    const {type} = message
    if (type === 'quit') { quitting = true; enabled.clear(); memory.clear(); return change() }
    if (type === 'release') return change()
    if (type === 'decision') {
      if (pending?.canCorrect && message.id===pending.id && message.allow===false &&
          message.correction==='order' && only(message,['type','id','allow','correction'])) {
        pending.finish('rejected','order')
        return
      }
      if (pending && message.id === pending.id && only(message,['type','id','allow']) &&
          typeof message.allow === 'boolean') pending.finish(message.allow ? 'allowed-once' : 'rejected')
      return
    }
    if (type === 'practice' || type === 'list') return select(message)
    const g = grant
    if (type === 'stop') {
      if (transferring || handoff || g?.resume) return change()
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
      return schedule(g,() => run(g,message)).then(()=>g.disposal)
    }
    if (!g || ['windows','bound'].includes(g.phase)) state('blocked','请先选择应用并授权读取一个窗口。')
  }
  return {receive,close:() => receive({type:'quit'})}
}
