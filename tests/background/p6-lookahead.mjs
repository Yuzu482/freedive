// Invoked only by sdk-desktop.mjs --isolated --p6 with its own hidden
// Meadow process. Compare ordering, never the speed of a synthetic gate.
import assert from 'node:assert/strict'
import {readFileSync} from 'node:fs'
import {createDesktopHost,openDesktop} from '../../packages/core/dist/desktop/index.js'
import {createCoordinator} from '../../packages/core/gui/coordinator.mjs'

const actions=['点击「Outline」，核验「Outline active」已勾选','勾选「Reviewed」','在「Caption」中输入 "Blue 海"']
const leak=/Garden|Blue|Caption Copy|Outline active|PID |effect-|Already edited/
const now=()=>performance.now()
const ms=n=>Math.round(n*1000)/1000

export async function exercise({entry,mode,name,executable,child,expect,alive,callbacks,goal,file}) {
  const {pid}=child
  const positive=name==='complete'
  const denied=name==='denied'
  const denyNext=name==='deny-next'
  const stopped=name==='stop'
  const expected=positive?3:denied?0:1
  const trace=[], requests=[], plans=[], questions=[], errors=[]
  const verified=actions.map(()=>Promise.withResolvers())
  let clock, start, end, kernel, session, coordinator, result
  // Enclose a synchronous application timestamp between two host readings.
  // Keep the full interval instead of equating two processes' clock origins.
  async function calibrate() {
    const a=now(), sample=await expect('state','state'), b=now()
    const at=Number(BigInt(sample.uptime))/1e6
    return {low:a-at,high:b-at}
  }
  const append=e=>{
    file.append(e)
    trace.push({...e,at:now()})
    if (e.phase==='verified') verified[e.step-1].resolve()
  }
  const allow=q=>{
    questions.push(q.kind)
    const prefix=actions[q.step-1]
    const valid=q.kind==='done' ? positive && q.step===4 :
      q.kind==='action' && prefix && q.detail.split('\n')[0]===prefix &&
      q.detail.split('\n')[1]?.replace(/\[[1-9]\d*\]$/u,'[window]')==='PID '+pid+' · "Garden" [window]'
    if (!valid || q.step!==questions.length) errors.push('unexpected-approval')
    return !!valid && !denied && !(denyNext && q.step===2) && alive()
  }
  const provider=role=>async function* (request,signal) {
    const {choices,history,context=''}=request
    const planning=context.startsWith('Suggest a next choice only if')
    const step=history.length+1
    const call={role:planning?'forecast':role,step,hint:context.startsWith('Suggested next choice: '),start:now()}
    requests.push(call)
    try {
      assert.doesNotMatch(JSON.stringify(request),leak)
      assert.ok(choices.length<=1)
      if (role==='review') assert.equal(context,'')
      call.first=now()
      if (planning) {
        assert.equal(role,'executor')
        assert.equal(choices.length,1)
        assert.notEqual(mode,'off')
        plans.push(call)
        yield '1:' // No complete answer yet.
        if (mode==='overlap') {
          const deadline=AbortSignal.any([signal,AbortSignal.timeout(4000)])
          await Promise.race([verified[step-1].promise,new Promise((_,reject)=>{
            deadline.addEventListener('abort',()=>reject(Error('missing verification')),{once:true})
          })])
        }
        const observed=await expect('state','state')
        assert.equal(observed.actions,mode==='overlap'?step:step-1)
        assert.equal(callbacks.length,observed.actions)
        assert.equal(questions.length,step)
        if (stopped) {
          if (entry==='sdk') void kernel.stop()
          else void coordinator.receive({type:'stop'})
          assert.ok(signal.aborted)
          call.cancelled=true
          call.end=now()
          return
        }
        if (!positive && !denyNext) await expect('invalidated','invalidate')
        yield '1'
      } else yield choices.length?'1:1':'done'
      call.end=now()
    } catch (error) {
      // A failed advisory is deliberately ignored by the kernel. Still fail
      // this experiment, without printing the goal or any provider payload.
      errors.push(error.code??'model-or-checkpoint')
      throw error
    }
  }
  try {
    clock=await calibrate()
    if (entry==='sdk') {
      session=await openDesktop({pid,executable})
      assert.equal(session.windows.length,1)
      const [{window,title}]=session.windows
      assert.equal(title,'Garden')
      const authorize=t=>alive() && t.pid===pid && t.window===window && t.title===title
      assert.equal((await session.inspect(window,authorize)).panel,false)
      const model=provider('executor')
      kernel=createDesktopHost({session,window,authorize,model,planner:provider('review'),
        lookahead:mode==='off'?undefined:{mode,model},approvalLanguage:'zh',audit:append,
        approve:async q=>({id:q.id,outcome:allow(q)?'allowed-once':'rejected'})})
      start=now()
      result=await kernel.submit(goal)
      end=now()
    } else {
      // Exercise the actual GUI grant, model factory, approval and journal
      // boundaries, replacing the visible controls and network only.
      let catalog, bound
      coordinator=createCoordinator({driver:executable,makeJournal:()=>({append,close(){}}),
        makeModel:config=>provider(config.model),send(message){
          if (message.type==='windows') catalog=message
          if (message.type==='bound') bound=message
          if (message.type==='approval')
            coordinator.receive({type:'decision',id:message.id,allow:allow(message)})
          if (message.type==='result') result=message
        }})
      await coordinator.receive({type:'list',pid})
      assert.equal(catalog.pid,pid)
      assert.deepEqual(catalog.windows.map(w=>w.title),['Garden'])
      const [{window}]=catalog.windows
      await coordinator.receive({type:'bind',pid,window})
      assert.equal(bound.window,window)
      assert.equal(bound.pid,pid)
      start=now()
      await coordinator.receive({type:'submit',goal,model:{provider:'ollama',model:'executor'},
        reviewer:{provider:'ollama',model:'review'},...(mode==='off'?{}:{lookahead:mode})})
      end=now()
    }
    const actual=await expect('state','state')
    assert.deepEqual(errors,[])
    assert.equal(actual.actions,expected)
    assert.deepEqual(callbacks.map(row=>row.label),['Outline','Reviewed','Caption'].slice(0,expected))
    assert.deepEqual(actual.states,positive?['Outline active','Reviewed']:denied?[]:['Outline active'])
    assert.equal(actual.text,positive?'Blue 海':name==='edit'?'Already edited':'')
    assert.equal(!!actual.sheet,name==='intrude')
    assert.deepEqual([result.dispatched,result.receipts,result.verified],[expected,expected,expected])
    assert.equal(result.status,positive?'done':denied||denyNext?'denied':stopped?'cancelled':'blocked')
    assert.deepEqual(questions,positive?['action','action','action','done']:denyNext?['action','action']:['action'])
    const sent=trace.filter(e=>e.phase==='dispatch')
    assert.equal(sent.length,expected)
    for (const {id} of sent)
      assert.deepEqual(trace.filter(e=>e.id===id).map(e=>e.phase),
        ['asked','allowed','released','dispatch','receipt','verified'])
    if (denied || denyNext) assert.equal(trace.filter(e=>e.phase==='rejected').length,1)
    const saved=readFileSync(file.path,'utf8')
    assert.doesNotMatch(saved,leak)
    assert.deepEqual(saved.trim().split('\n').map(line=>JSON.parse(line).phase),trace.map(e=>e.phase))
    const phases=trace.filter(e=>e.runId)
    assert.equal(phases.at(-1).status,result.status)
    assert.equal(plans.length,mode==='off'||denied?0:positive?2:1)
    assert.equal(requests.filter(r=>r.hint).length,positive&&mode!=='off'?2:denyNext?1:0)
    if (positive) {
      assert.equal(requests.filter(r=>r.role==='executor').length,4)
      assert.equal(requests.filter(r=>r.role==='review').length,4)
    }
    const bounds=callbacks.map(row=>{
      const at=Number(BigInt(row.uptime))/1e6-start
      return [ms(at+clock.low),ms(at+clock.high)]
    })
    for (const p of plans) {
      const [low,high]=bounds[p.step-1]
      assert.ok(p.end>p.start)
      if (mode==='overlap') assert.ok(p.start-start<low && high<p.end-start,'unproven overlap')
      else assert.ok(p.end<sent[p.step-1].at)
    }
    console.log(JSON.stringify({entry,mode,name,status:result.status,scripted:true,verified:result.verified,
      applicationMs:bounds,elapsedMs:ms(end-start),requests:requests.map(r=>({
        role:r.role,step:r.step,hint:r.hint,cancelled:!!r.cancelled,
        spanMs:[r.start,r.first,r.end].map(n=>ms(n-start))})),
      phases:phases.map(e=>[e.step,e.phase,ms(e.at-start)])}))
  } finally {
    await coordinator?.close()
    await kernel?.close()
    await session?.close()
    file.close()
  }
}
