// Load the installed CLI, with no TTY, child process or user files.
import assert from 'node:assert/strict'
import {test} from 'node:test'
import {fileURLToPath} from 'node:url'

const url=new URL('../bin/freedive-desktop.mjs',import.meta.resolve('@freedive/core'))
const driver=fileURLToPath(url)
const workflow=['--workflow','--driver',driver]
const skip=import.meta.main===undefined

test('cross-window CLI accepts a driver only, with no positional goals or model switches',{skip},async()=>{
  const {desktopArguments:parse}=await import(url)
  assert.deepEqual({...parse(workflow)},{workflow:true,driver})
  for (const extra of [
    ['--pid','9'],['--practice'],['--demo'],['--help'],['--workflow'],['--driver',driver],
    ['--model','ollama:x'],['--reviewer','deepseek:y'],['--goal','Check Grid'],['Check Grid'],
  ]) assert.throws(()=>parse([...workflow,...extra]))
  for (const argv of [['--workflow'],['--workflow','--driver','relative'],['--workflow','--driver',driver+'\n']])
    assert.throws(()=>parse(argv))
  assert.equal(parse(['--demo']).demo,true)
  assert.equal(parse(['--pid','1','--driver',driver]).pid,'1')
})

test('cross-window CLI collects stages locally and abandons an incomplete plan',{skip},async t=>{
  const {collect}=await import(url)
  const output=t.mock.method(console,'log',()=>{})
  const read=(...lines)=>collect(async()=>{assert.ok(lines.length);return lines.shift()})
  assert.deepEqual(await read('0','2147483648','92','Check Grid','71','把标题设为“练习草稿”',''),[
    {pid:92,goal:'Check Grid'},{pid:71,goal:'把标题设为“练习草稿”'}])
  for (const tail of [[':quit'],['42',':quit'],['42',''],['42','x'.repeat(801)],['42','a\nb']])
    assert.deepEqual(await read('92','Check Grid',...tail),[])
  assert.deepEqual(await read(...Array(16).fill(['92','Check Grid']).flat(),'93'),[])
  assert.doesNotMatch(JSON.stringify(output.mock.calls.map(c=>c.arguments)),/练习草稿|Check Grid/)
})
