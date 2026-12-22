import {test} from 'node:test'
import assert from 'node:assert/strict'
import {mkdtempSync,writeFileSync,rmSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {setTimeout as delay} from 'node:timers/promises'
import {startFocus} from '../src/host/focus.ts'

const target={pid:1,window_id:2,title:'same'}
test('focus rejects duplicate native identities',()=>{
  assert.throws(()=>startFocus('/unused',[target,{...target,title:'different'}]))
})
test('heartbeat timeout revokes ticket, reconnect and sequence loss cannot resurrect it',{skip:process.platform==='win32'},async t=>{
  const dir=mkdtempSync(join(tmpdir(),'fd-stream-'))
  const path=join(dir,'observer')
  writeFileSync(path,`#!${process.execPath}
const fs=require('node:fs'), counter=__filename+'.counter'
const n=fs.existsSync(counter)?Number(fs.readFileSync(counter))+1:1
fs.writeFileSync(counter,String(n))
const send=(event,generation,index)=>console.log(JSON.stringify({event,generation,index,launches:[n<3?123:456]}))
send('ready',1)
send('observed',1,0)
process.stdin.resume()
if(n===2)setTimeout(()=>send('lost',3),200)
`,{mode:0o700})
  const source=startFocus(path,[target])
  t.after(()=>{source.close();rmSync(dir,{recursive:true,force:true})})
  async function wait(predicate){
    for(let n=0;n<160;n++){if(predicate())return;await delay(25)}
    assert.fail(String(predicate))
  }
  await wait(()=>source.current())
  const old=source.current()
  await wait(()=>!source.current())
  await wait(()=>source.current())
  assert.notEqual(source.current(),old)
  assert.equal(await source.confirm(old),false)
  await wait(()=>!source.current())
  await delay(500)
  assert.equal(source.current(),undefined)
})

test('content events dirty only the indicated windows and preserve the focus ticket',{skip:process.platform==='win32'},async t=>{
  const dir=mkdtempSync(join(tmpdir(),'fd-content-'))
  const path=join(dir,'observer')
  writeFileSync(path,`#!${process.execPath}
for(const item of [{event:'ready',launches:[1,1]},{event:'observed',index:0},
  {event:'content',index:0,affected:[1]},{event:'content',index:0,affected:[0]}])
  console.log(JSON.stringify({...item,generation:1}))
process.stdin.resume()
`,{mode:0o700})
  const records=[]
  const source=startFocus(path,[target,{...target,window_id:3}],kind=>{
    if(kind==='observed'||kind==='content')records.push([source.current(),source.revision(1,2),source.revision(1,3)])
  })
  t.after(()=>{source.close();rmSync(dir,{recursive:true,force:true})})
  for(let i=0;i<100&&records.length<3;i++)await delay(20)
  assert.equal(records.length,3)
  const [initial,other,self]=records
  assert.ok(initial[0])
  assert.equal(initial[0],other[0])
  assert.equal(initial[0],self[0])
  assert.equal(initial[1],other[1])
  assert.notEqual(initial[2],other[2])
  assert.notEqual(other[1],self[1])
  assert.equal(other[2],self[2])
})

test('provisional checkbox IPC rejects a foreign nonce, stops on revocation and never occupies confirm',{skip:process.platform==='win32'},async t=>{
  const dir=mkdtempSync(join(tmpdir(),'fd-hint-'))
  const path=join(dir,'observer')
  writeFileSync(path,`#!${process.execPath}
const send=(event,extra={})=>console.log(JSON.stringify({event,generation:1,index:0,...extra}))
send('ready',{index:undefined,launches:[1]})
send('observed')
require('node:readline').createInterface({input:process.stdin}).on('line',line=>{
  if(line==='check')return send('checked')
  const query=JSON.parse(line)
  if(!query.sample||query.forget)return
  send('checkbox',{sample:'foreign'})
  if(query.sample==='one')setTimeout(()=>send('checkbox',{sample:'one'}),10)
  if(query.sample==='late')setTimeout(()=>send('checkbox',{sample:'late'}),65)
})
`,{mode:0o700})
  const source=startFocus(path,[target])
  t.after(()=>{source.close();rmSync(dir,{recursive:true,force:true})})
  for(let i=0;i<100&&!source.current();i++)await delay(20)
  const ticket=source.current()
  assert.ok(ticket)
  const results=[]
  source.watchCheckbox(1,2,'one',()=>true,()=>results.push(1))
  assert.equal(await source.confirm(ticket),true)
  for(let i=0;i<45&&!results.length;i++)await delay(10)
  assert.deepEqual(results,[1])
  let ok=true
  const clear=source.watchCheckbox(1,2,'late',()=>ok,()=>results.push(2))
  await delay(90)
  ok=false
  await delay(120)
  clear()
  assert.deepEqual(results,[1])
  const stop=source.watchCheckbox(1,2,'one',()=>true,()=>results.push(3))
  stop()
  await delay(100)
  assert.deepEqual(results,[1])
  assert.equal(await source.confirm(ticket),true)
})
