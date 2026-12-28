// No process handles, file access, provider credentials or network in practice.
import {createDesktopHost, openDesktop} from '@freedive/core/desktop'

export const practiceGoal = '先勾选网格和标尺，然后在标题中输入“海风”，再点击预览'
export const advancedGoal = '点击高级，然后勾选注释，然后在说明中输入“海风”'
export function practice() {
  const controls = [
    {role:'check',label:'标尺',ref:'r',enabled:true,checked:false},
    {role:'check',label:'网格颜色',ref:'c',enabled:true,checked:false},
    {role:'check',label:'网格',ref:'g',enabled:true,checked:false},
    {role:'text',label:'标题',ref:'t',enabled:true,value:''},
    {role:'button',label:'应用布局',ref:'layout',enabled:true},
    {role:'button',label:'预览',ref:'p',enabled:true},
    {role:'check',label:'预览 已启用',ref:'a',enabled:false,checked:false},
    {role:'button',label:'高级',ref:'advanced',enabled:true},
    {role:'check',label:'高级 已启用',ref:'expanded',enabled:false,checked:false},
    {role:'check',label:'自定义',ref:'custom',enabled:true,checked:false},
    {role:'text',label:'边距',ref:'margin',enabled:false,value:''},
  ]
  const windows = [{title:'Freedive · 练习文档',window:'1'}]
  let revision = 0, writable = false, revealAt = 0
  const transport = {
    async request(command) {
      const {op,id,window,ref,action} = command
      const ok = {id,ok:true}
      if (command.pid !== 42) throw Error('practice-process')
      if (op === 'list') return {...ok,windows}
      if (window !== '1') throw Error('practice-window')
      if (op === 'read') {
        writable = true
        // The first readback confirms expansion. The child controls render
        // one observation later, without clocks or a real desktop.
        if (++revision === revealAt) {
          controls.push(
            {role:'check',label:'注释',ref:'comments',enabled:true,checked:false},
            {role:'text',label:'说明',ref:'description',enabled:true,value:''},
          )
        }
        return {...ok,revision,panel:false,controls:structuredClone(controls)}
      }
      const row = controls.find(c => c.ref === ref)
      if (!writable || op !== 'write' || command.revision !== revision || !row?.enabled)
        throw Error('practice-binding')
      writable = false
      if (action === 'check' && row.role === 'check') {
        row.checked = command.checked
        if (row.ref==='custom') controls.find(c=>c.ref==='margin').enabled=row.checked
      } else if (action === 'fill' && row.role === 'text' && row.value === '') row.value = command.value
      else if (action === 'press' && ref === 'layout') {
        for (const item of controls) if (item.ref === 'g' || item.ref === 'r') item.checked = true
      } else if (action === 'press' && ref === 'advanced') {
        const expanded = controls.find(c => c.ref === 'expanded')
        if (expanded.checked) throw Error('practice-repeat')
        expanded.checked = true
        revealAt = revision + 2
      } else if (action === 'press' && ref === 'p') controls.find(c => c.ref === 'a').checked = true
      else throw Error('practice-arguments')
      controls.reverse()
      return {...ok,delivered:true}
    },
    close() {},
  }
  return {pid:42,transport}
}

// Automatic answers are confined to a newly created, in-memory practice device.
// No options, command line input or external callbacks enter this path.
export async function demonstrate() {
  const session = await openDesktop(practice())
  const authorize = target => target.pid === 42 && target.window === '1'
  const log = []
  let host
  try {
    host = createDesktopHost({
      session,window:'1',authorize,
      async approve(q) {
        if (q.kind === 'action') console.log('·',q.label)
        return {id:q.id,outcome:q.goal === practiceGoal ? 'allowed-once' : 'rejected'}
      },
      audit(event) { log.push(event) },
    })
    console.log('Freedive · 离线模拟桌面（模拟审批）\n' + practiceGoal)
    const result = await host.submit(practiceGoal)
    if (result.status !== 'done' || result.verified !== 4 ||
        log.filter(e => e.phase === 'verified').length !== 4) throw Error('demo-failed')
    console.log(result.status,'·',result.verified,'verified')
  } finally {
    await host?.close()
    await session.close()
  }
}
