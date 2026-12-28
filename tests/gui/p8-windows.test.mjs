// macOS/Linux can check only the Windows source contract. The packaged WPF
// --self-test also runs TestHandoff() on a disposable, disconnected panel.
import {test} from 'node:test'
import assert from 'node:assert/strict'
import {readFileSync} from 'node:fs'

const cs=readFileSync(new URL('../../packages/core/gui/windows/Freedive.cs',import.meta.url),'utf8')
function between(start,end) {
  const i=cs.indexOf(start),j=cs.indexOf(end,i+start.length)
  assert.ok(i>=0 && j>i)
  return cs.slice(i,j)
}

test('Windows handoff uses a single catalog token and a manual next submit (source only)',()=>{
  const release=between('case "released":','case "state":')
  assert.match(release,/phase==Phase\.Releasing\)return;/)
  assert.match(release,/phase!=Phase\.Running\|\|target==null\|\|approval!=null/)
  assert.match(release,/Guid\.TryParseExact[\s\S]*Reset\(\);\s*continuation=item\.continuation;/)
  const consume=between('string TakeContinuation(','void Practice()')
  assert.match(consume,/continuationPractice==simulated\?continuation:null;/)
  assert.match(consume,/continuation=null;[\s\S]*return token;/)
  assert.match(between('void Practice()','void ListWindows()'),/TakeContinuation\(true\)[\s\S]*type="practice",continuation=token/)
  assert.match(between('void ListWindows()','void Bind()'),/TakeContinuation\(false\)[\s\S]*pid=requested\.Pid,continuation=token/)
  assert.doesNotMatch(between('void Bind()','internal void Disconnected()'),/continuation=/)
  const bound=between('case "bound":','case "released":')
  assert.match(bound,/goal\.Text=item\.nextGoal\?\?\(practice\?item\.goal/)
  assert.doesNotMatch(bound,/Submit\(|Decide\(|Send\(/)
})

test('Windows stop and hide revoke the handoff and denial self-test stays active (source only)',()=>{
  assert.match(between('void Fold()','void Send(object message)'),/Release\(\);[\s\S]*Hide\(\)/)
  assert.match(between('void Reset()','void Release()'),/continuation=null;/)
  assert.match(between('void Stop()','string TakeContinuation('),/if\(PendingStage\)\{Release\(\);return;/)
  assert.match(cs,/if\(!IsVisible&&PendingStage\)Release\(\)/)
  assert.match(cs,/if\(WindowState==WindowState\.Minimized\)Release\(\)/)
  assert.match(cs,/if\(decisions!=1\|\|result\.status!="denied"\|\|result\.dispatched!=0[\s\S]*TestHandoff\(\);/)
})
