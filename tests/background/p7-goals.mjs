// Called only by sdk-desktop.mjs --isolated --p7 for a newly spawned,
// nonactivating Meadow process. Its stdout records actual AppKit changes.
import assert from 'node:assert/strict'
import {readFileSync} from 'node:fs'
import {createDesktopHost,openDesktop} from '../../packages/core/dist/desktop/index.js'
import {createCoordinator} from '../../packages/core/gui/coordinator.mjs'

const outline=['Outline','点击「Outline」，核验「Outline active」已勾选']
const field=['Caption','在「Caption」中输入 "Blue 海"']
const edit='先点击 Outline，再把图注设为“Blue 海”'
const race={goal:edit,ask:[outline,field],status:'stale',count:1,change:true}
export const cases={
  complete:{goal:'我希望图注设为“Blue 海”，然后让 Reviewed 处于开启状态',
    literal:'Type "Blue 海" into Caption, then check Reviewed',
    ask:[field,['Reviewed','勾选「Reviewed」']],status:'done',count:2},
  localized:{goal:'Set the Caption field to "Blue 海" and then 显示行号',
    literal:'Type "Blue 海" into 图注, then check 「Show Line Numbers」',
    ask:[['Caption','在「图注」中输入 "Blue 海"'],['Reviewed','勾选「Show Line Numbers」']],status:'done',count:2},
  uncheck:{goal:'Click Outline, then turn Reviewed off',literal:'Click Outline, then uncheck Reviewed',
    ask:[outline,['Reviewed','取消勾选「Reviewed」']],status:'done',count:2},
  satisfied:{goal:'请把 Reviewed 关掉',ask:[],status:'done',count:0},
  ambiguous:{goal:'Set the Caption field to "Blue 海"',ask:[],status:'blocked',count:0,clarify:'alternatives'},
  duplicate:{goal:'把「Caption」设为“Blue 海”',ask:[],status:'blocked',count:0,clarify:'duplicate'},
  incomplete:{goal:'Set Caption to "Blue 海" and enable',ask:[],status:'blocked',count:0},
  denied:{goal:'把图注设为“Blue 海”',ask:[field],status:'denied',count:0},
  'deny-next':{goal:edit,ask:[outline,field],status:'denied',count:1},
  'late-alias':race, edit:race, intrude:race,
  'wrong-text':{goal:'Set Caption to "Blue 海"',ask:[field],status:'unverified',count:1},
}
const now=()=>performance.now()
const ms=n=>Math.round(n*1000)/1000

export async function exercise({entry,name,executable,child,expect,alive,callbacks,file,literal=false}) {
  const {pid}=child
  const {ask,status,count,change,clarify}=cases[name]
  const goal=literal ? cases[name].literal : cases[name].goal
  const trace=[], questions=[], hints=[], states=[], errors=[]
  let kernel,session,coordinator,result,window
  const append=e=>{ file.append(e); trace.push({...e,at:now()}) }
  async function allow(q) {
    questions.push(q.kind)
    const valid=q.step===questions.length && (q.kind==='done' ?
      status==='done' && q.step===ask.length+1 :
      q.kind==='action' && q.step<=ask.length &&
      q.detail===ask[q.step-1][1]+'\nPID '+pid+' · "Garden" ['+window+']')
    if (!valid) errors.push('unexpected approval at step '+q.step)
    if (!valid || !alive()) return false
    if (change && q.step===2) await expect('invalidated','invalidate')
    return alive() && !(status==='denied' && q.step===ask.length)
  }
  try {
    if (entry==='sdk') {
      session=await openDesktop({pid,executable})
      assert.deepEqual(session.windows.map(w=>w.title),['Garden'])
      window=session.windows[0].window
      const authorize=t=>alive() && t.pid===pid && t.window===window && t.title==='Garden'
      kernel=createDesktopHost({session,window,authorize,approvalLanguage:'zh',audit:append,
        onTaskState:s=>states.push(s),onClarification:h=>hints.push(h.kind),
        approve:async q=>({id:q.id,outcome:await allow(q)?'allowed-once':'rejected'})})
    } else {
      let catalog,bound
      coordinator=createCoordinator({driver:executable,makeJournal:()=>({append,close(){}}),
        // The GUI catalog deliberately replaces driver window IDs with
        // per-catalog tokens. Check the approval against the original ID.
        async open(options) {
          assert.equal(options.pid,pid)
          const real=await openDesktop(options)
          window=real.windows.length===1 ? real.windows[0].window : undefined
          return real
        },
        makeModel(){throw Error('model access forbidden')},send(m){
          if (m.type==='windows') catalog=m
          if (m.type==='bound') bound=m
          if (m.type==='approval') {
            const reply=allow=>coordinator.receive({type:'decision',id:m.id,allow})
            void allow(m).then(reply,()=>{errors.push('fixture');reply(false)})
          }
          if (m.type==='result') result=m
        }})
      await coordinator.receive({type:'list',pid})
      assert.equal(catalog.pid,pid)
      assert.deepEqual(catalog.windows.map(w=>w.title),['Garden'])
      const token=catalog.windows[0].window
      assert.ok(window && window!==token)
      await coordinator.receive({type:'bind',pid,window:token})
      assert.equal(bound.pid,pid)
      assert.equal(bound.window,token)
    }
    const a=now(),before=await expect('state','state'),b=now()
    assert.deepEqual([before.actions,before.text,before.states],[0,'',name==='uncheck'?['Reviewed']:[]])
    const start=now()
    if (kernel) result=await kernel.submit(goal)
    else await coordinator.receive({type:'submit',goal})
    const elapsedMs=ms(now()-start)
    const actual=await expect('state','state')
    const verified=status==='unverified'?0:count
    const labels=ask.slice(0,count).map(row=>row[0])
    assert.deepEqual(errors,[],name)
    assert.deepEqual([result.status,result.dispatched,result.receipts,result.verified],
      [status,count,count,verified],entry+' '+name)
    assert.deepEqual(questions,[...ask.map(()=>'action'),...(status==='done'?['done']:[])])
    assert.deepEqual(callbacks.map(row=>row.label),labels)
    assert.equal(actual.actions,count)
    assert.deepEqual(actual.states,[...(labels.includes('Outline')?['Outline active']:[]),
      ...(labels.includes('Reviewed') && name!=='uncheck'?['Reviewed']:[])])
    assert.equal(actual.text,name==='edit'?'Already edited':name==='wrong-text'?'Blue 海!':labels.includes('Caption')?'Blue 海':'')
    assert.equal(!!actual.sheet,name==='intrude')
    if (clarify) {
      if (kernel) assert.deepEqual(hints,[clarify])
      else assert.match(result.message,clarify==='duplicate'?/同名/:/引号/)
    }
    if (kernel && status==='done') {
      assert.equal(states.length,count+1)
      assert.ok(states.at(-1).goals.every(g=>g.state===(count?'verified':'satisfied')))
      assert.doesNotMatch(JSON.stringify(states),/Blue 海|Garden|"ref"/u)
    }
    const sent=trace.filter(e=>e.phase==='dispatch')
    assert.equal(sent.length,count)
    for (const {id} of sent) {
      const events=trace.filter(e=>e.id===id).map(e=>e.phase)
      assert.deepEqual(events.slice(0,5),['asked','allowed','released','dispatch','receipt'])
      assert.equal(events.includes('verified'),status!=='unverified')
    }
    if (status==='denied') assert.equal(trace.filter(e=>e.phase==='rejected').length,1)
    const saved=readFileSync(file.path,'utf8')
    assert.doesNotMatch(saved,/Garden|Blue|Caption|Reviewed|Outline|图注|PID /u)
    assert.deepEqual(saved.trim().split('\n').map(line=>JSON.parse(line).phase),trace.map(e=>e.phase))
    assert.equal(trace.filter(e=>e.runId).at(-1).status,status)
    const applicationMs=callbacks.map(row=>{
      const delta=Number(BigInt(row.uptime)-BigInt(before.uptime))/1e6
      return [ms(a+delta-start),ms(b+delta-start)]
    })
    const proposal=trace.find(e=>e.phase==='asked')
    const proof=trace.findLast(e=>e.phase==='verified')
    console.log(JSON.stringify({entry,name,status,literal,scriptedApproval:true,actions:count,
      receipts:result.receipts,verified,applicationMs,elapsedMs,
      firstQuestionMs:proposal ? ms(proposal.at-start) : null,verifiedMs:proof ? ms(proof.at-start) : null}))
  } finally {
    await coordinator?.close()
    await kernel?.close()
    await session?.close()
    file.close()
  }
}
