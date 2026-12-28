import assert from 'node:assert/strict'
import {test} from 'node:test'
import {mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync} from 'node:fs'
import {dirname, join} from 'node:path'
import {tmpdir} from 'node:os'
import {checkCore, freezeCore, syncCore} from '../tools/core-baseline.mjs'

test('the local interaction kernel and its contract tests match the reviewed snapshot',()=>{
  const {files}=checkCore(dirname(import.meta.dirname))
  for(const name of ['kernel','approval','serial','loop','command-language','model']){
    assert.ok(files.has('src/core/'+name+'.ts'))
  }
})

function fixture(t){
  const scratch=mkdtempSync(join(tmpdir(),'freedive-baseline-'))
  t.after(()=>rmSync(scratch,{recursive:true,force:true}))
  const app=join(scratch,'app'),plugin=join(scratch,'plugin')
  for(const path of [app,plugin]){
    mkdirSync(join(path,'src/core'),{recursive:true})
    mkdirSync(join(path,'tests'))
    mkdirSync(join(path,'tools'))
    writeFileSync(join(path,'tools/core-baseline.mjs'),'checker')
    const name=path===app?'freedive-standalone':'dsh-freedive'
    writeFileSync(join(path,'package.json'),JSON.stringify({name,devDependencies:{typescript:'6.0.3'}}))
    writeFileSync(join(path,'.nvmrc'),'24.24.0\n')
    writeFileSync(join(path,'src/core/index.ts'),path===app?'old\n':'old\r\n')
    writeFileSync(join(path,'tests/core-kernel.test.mjs'),'contract')
    for(const file of ['source-hooks','stream-fixtures','stream-replay'])writeFileSync(join(path,'tests/'+file+'.mjs'),'fixture')
  }
  freezeCore(app)
  writeFileSync(join(plugin,'core.lock.json'),readFileSync(join(app,'core.lock.json')))
  return {app,plugin}
}

test('one-way sync preserves unrelated host files and accepts Windows checkouts',t=>{
  const {app,plugin}=fixture(t)
  assert.equal(checkCore(app).id,checkCore(plugin).id)
  assert.throws(()=>freezeCore(plugin),/standalone/)
  assert.throws(()=>syncCore(app,plugin),/standalone/)
  writeFileSync(join(plugin,'src/host.ts'),'host')
  writeFileSync(join(app,'src/core/index.ts'),'new')
  writeFileSync(join(app,'src/core/addition.ts'),'extra')
  assert.throws(()=>syncCore(plugin,app),/Core drift/)
  const expected=freezeCore(app)
  assert.equal(syncCore(plugin,app),expected)
  assert.equal(syncCore(plugin,app),expected)
  assert.equal(readFileSync(join(plugin,'src/host.ts'),'utf8'),'host')
  assert.equal(readFileSync(join(plugin,'src/core/addition.ts'),'utf8'),'extra')
})

test('sync refuses local changes, missing files and stale tests before replacing a module',t=>{
  const {app,plugin}=fixture(t)
  writeFileSync(join(app,'src/core/index.ts'),'updated')
  freezeCore(app)
  const original=join(plugin,'src/core/index.ts')
  for(const change of ['tests/core-kernel.test.mjs','src/core/index.ts','tests/stream-fixtures.mjs','tools/core-baseline.mjs']){
    const path=join(plugin,change),prior=readFileSync(path)
    writeFileSync(path,'local edit')
    assert.throws(()=>syncCore(plugin,app),/Core drift/)
    assert.equal(readFileSync(path,'utf8'),'local edit')
    writeFileSync(path,prior)
  }
  rmSync(join(plugin,'tests/core-kernel.test.mjs'))
  assert.throws(()=>syncCore(plugin,app),/Incomplete core/)
  assert.equal(readFileSync(original,'utf8'),'old\r\n')
})

test('an unavailable staging path leaves existing files and the old lock untouched',t=>{
  const {app,plugin}=fixture(t)
  const original=checkCore(plugin).id
  writeFileSync(join(app,'src/core/index.ts'),'updated')
  freezeCore(app)
  const busy=join(plugin,'core.lock.json.'+process.pid+'.tmp')
  writeFileSync(busy,'another writer')
  assert.throws(()=>syncCore(plugin,app),{code:'EEXIST'})
  assert.equal(readFileSync(busy,'utf8'),'another writer')
  assert.equal(checkCore(plugin).id,original)
})
