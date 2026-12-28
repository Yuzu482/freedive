// These are source checks. Build on Windows to exercise the real WPF controls.
import {test} from 'node:test'
import assert from 'node:assert/strict'
import {readFileSync} from 'node:fs'
const source=name=>readFileSync(new URL('../../packages/core/gui/windows/'+name+'.cs',import.meta.url),'utf8')
const panel=source('Freedive')

test('Windows submits local commands without models and uses process birth for opt-in (source only)',()=>{
  assert.match(panel,/string instance=requested\.Started\.Ticks\.ToString\(System\.Globalization\.CultureInfo\.InvariantCulture\)/)
  assert.match(panel,/pid=requested\.Pid,instance=instance/)
  assert.match(panel,/pid=requested\.Pid,continuation=token,instance=instance/)
  assert.match(panel,/Started==fresh\.Started/)
  assert.match(panel,/bool local=input\.StartsWith\(":",StringComparison\.Ordinal\);\s*if\(!practice&&!local\)/)
  assert.match(panel,/if\(local\)Send\(new \{type="submit",goal=input\}\)/)
})

test('Windows corrections have their own rejection-only reply and withdrawal test (source only)',()=>{
  assert.match(source('DeskStyle'),/x:Name='Correct' Content='拒绝并纠正'/)
  assert.match(panel,/approval\.kind=="action"&&approval\.canCorrect/)
  assert.match(panel,/if\(correction&&\(yes\|\|!CanCorrect\|\|!correct\.IsEnabled\)\)return;/)
  assert.match(panel,/if\(correction\)Send\(new \{type="decision",id=id,allow=false,correction="order"\}\)/)
  assert.match(panel,/if\(correct\.IsMouseCaptured\)correct\.ReleaseMouseCapture\(\);/)
  assert.match(panel,/TestHandoff\(\);\s*TestOrderFeedback\(\);/)
})
