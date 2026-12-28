// NEXT loads ordinary TS files from its own source bundle. Keep the portable
// snapshot reproducible without git, generated JS, or a runtime SDK dependency.
import {createHash} from 'node:crypto'
import {existsSync, lstatSync, readFileSync, readdirSync, renameSync, unlinkSync, writeFileSync} from 'node:fs'
import {dirname, join, resolve} from 'node:path'

const lock='core.lock.json'
const hash=text=>createHash('sha256').update(text).digest('hex')
function read(root,name){
  const path=join(root,name)
  if(!lstatSync(path).isFile())throw Error('Expected a regular file: '+name)
  return readFileSync(path,'utf8').replaceAll('\r\n','\n')
}

function snapshot(root){
  for(const dir of ['src','src/core','tests','tools']){
    if(!lstatSync(join(root,dir)).isDirectory())throw Error('Expected a directory: '+dir)
  }
  const files=new Map()
  const sources=readdirSync(join(root,'src/core')).sort()
  const tests=readdirSync(join(root,'tests')).filter(n=>/^core-.*\.test\.mjs$/.test(n)).sort()
  if(!sources.includes('index.ts') || !tests.includes('core-kernel.test.mjs'))throw Error('Incomplete core')
  for(const name of sources){
    if(!/^[a-z][a-z0-9-]*\.ts$/.test(name))throw Error('Unexpected core entry: '+name)
    files.set('src/core/'+name,read(root,'src/core/'+name))
  }
  for(const name of ['source-hooks.mjs','stream-fixtures.mjs','stream-replay.mjs',...tests])files.set('tests/'+name,read(root,'tests/'+name))
  const manifest=JSON.parse(read(root,'package.json'))
  const owner=manifest.name==='freedive-standalone'
  const digests=Object.fromEntries(Array.from(files,([name,text])=>[name,hash(text)]))
  const tool=hash(read(root,'tools/core-baseline.mjs'))
  const data={schema:1,tool,node:read(root,'.nvmrc').trim(),typescript:manifest.devDependencies.typescript,files:digests}
  const id=hash(JSON.stringify(data))
  return {root,owner,files,id,text:JSON.stringify({...data,id},null,2)+'\n'}
}

export function checkCore(root){
  const state=snapshot(root)
  const actual=read(root,lock)
  if(actual!==state.text){
    const recorded=JSON.parse(actual).files ?? {}
    const expected=JSON.parse(state.text).files
    const all=new Set([...Object.keys(recorded),...Object.keys(expected)])
    const diff=[...all].filter(name=>recorded[name]!==expected[name])
    throw Error('Core drift: '+(diff.join(', ')||'baseline tool, toolchain or lock format'))
  }
  return state
}

// Refresh only the reviewed authoring tree. The two consumers import a
// verified snapshot explicitly. Neither build nor test ever updates a lock.
export function freezeCore(root){
  const state=snapshot(root)
  if(!state.owner)throw Error('Refresh the core in standalone')
  if(existsSync(join(root,lock)))read(root,lock)
  writeFileSync(join(root,lock),state.text)
  return state.id
}

export function syncCore(root,source){
  const next=checkCore(source)
  const local=checkCore(root)
  if(!next.owner||local.owner)throw Error('Sync from standalone to the plugin')
  const a=JSON.parse(next.text), b=JSON.parse(local.text)
  if(a.tool!==b.tool)throw Error('Review baseline tooling together before sync')
  if(a.node!==b.node||a.typescript!==b.typescript)throw Error('Align toolchains before sync')
  for(const name of local.files.keys()){
    if(!next.files.has(name))throw Error('Review removal manually: '+name)
  }
  if(local.id===next.id)return local.id
  // Validate and stage every change before touching the working files.
  // The lock is published last. A failed check must leave local edits alone.
  const staged=[],applied=[]
  try{
    for(const [name,value] of [...next.files,[lock,next.text]]){
      const prior=name===lock?local.text:local.files.get(name)
      if(prior===value)continue
      const path=join(root,name)
      const temp=path+'.'+process.pid+'.tmp'
      const original=prior===undefined?undefined:readFileSync(path,'utf8')
      if(original!==undefined && original.replaceAll('\r\n','\n')!==prior)throw Error('Changed during sync: '+name)
      writeFileSync(temp,value,{flag:'wx'})
      staged.push({path,temp,original,value})
    }
    for(const entry of staged){
      const {path,temp,original}=entry
      if(original===undefined?existsSync(path):readFileSync(path,'utf8')!==original)throw Error('Changed during sync: '+path)
      renameSync(temp,path)
      applied.push(entry)
    }
    return checkCore(root).id
  }catch(error){
    for(const {path,original,value} of applied.reverse()){
      if(!existsSync(path)||readFileSync(path,'utf8')!==value)continue
      if(original===undefined)unlinkSync(path)
      else writeFileSync(path,original)
    }
    throw error
  }finally{
    for(const {temp} of staged)if(existsSync(temp))unlinkSync(temp)
  }
}

if(import.meta.main){
  const root=dirname(import.meta.dirname)
  const [mode,peer,...extra]=process.argv.slice(2)
  if(extra.length)throw Error('Unexpected arguments')
  let id
  if(mode==='check'){
    id=checkCore(root).id
    if(peer && checkCore(resolve(peer)).id!==id)throw Error('Different core baselines')
  }else if(mode==='freeze'&&!peer)id=freezeCore(root)
  else if(mode==='sync'&&peer)id=syncCore(root,resolve(peer))
  else throw Error('Usage: check [peer] | freeze | sync <standalone>')
  console.log('Freedive core SHA-256',id)
}
