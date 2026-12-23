import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { setImmediate } from 'node:timers/promises'
import { test } from 'node:test'
import { Context } from '@deepseek-ai/cordis'
import { composeEntries, loadOverlayPatches } from '@deepseek-ai/dsh-app-boot'
import { marketInstallTarget, parseMarketIndex } from '@deepseek-ai/dsh-plugin-market-index'
import * as launcher from '../plugin/index.mjs'
import { openArchive, releaseFiles, safePart } from '../plugin/archive.mjs'
import { privateDir } from '../plugin/prepare.mjs'
import { controller, desktopOptions, environment, shortcuts, supervise } from '../plugin/supervisor.mjs'

const root = dirname(import.meta.dirname)
const manifest = JSON.parse(readFileSync(join(root,'package.json')))
function scratch(t) {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'freedive-bundle-')))
  t.after(() => rmSync(dir, {recursive:true, force:true}))
  return dir
}

test('the lockfile and both README badges match the source version', () => {
  const lock = JSON.parse(readFileSync(join(root, 'package-lock.json')))
  assert.equal(lock.version, manifest.version)
  assert.equal(lock.packages[''].version, manifest.version)
  const badge = 'https://img.shields.io/badge/version-' + manifest.version.replaceAll('-', '--') + '-'
  for (const file of ['README.md', 'README.en.md']) {
    assert.ok(readFileSync(join(root, file), 'utf8').includes(badge), file)
  }
})

test('market and loader accept a Git-only bundle with one independent Host entry', () => {
  assert.notEqual(manifest.private, true)
  assert.equal(manifest.main, './plugin/index.mjs')
  assert.deepEqual(manifest.dsh.bundle.platforms, ['darwin','win32'])
  assert.equal(manifest.engines.dsh, '0.3.0-rc.3')
  for (const key of ['prepare','preinstall','install','postinstall','prepublish','prepack']) {
    assert.equal(manifest.scripts[key], undefined)
  }
  const patch = loadOverlayPatches('dsh', join(root,manifest.dsh.bundle.patch))
  const entries = composeEntries([patch])
  assert.equal(entries.length, 1)
  assert.equal(entries[0].id, launcher.name)
  assert.equal(entries[0].name, manifest.name)
  const repo = 'https://github.com/Yuzu482/freedive'
  const commit = 'a'.repeat(40)
  const {plugins} = parseMarketIndex({format:1,title:{en:'Test'},plugins:[{
    name:manifest.name,versions:[{version:manifest.version,publishTimestamp:1,
      engines:{dsh:manifest.engines.dsh},source:{type:'git',url:repo,commit}}],
  }]}, 'https://example.org/index.json')
  assert.deepEqual(marketInstallTarget(plugins[0].name,plugins[0].versions[0]),{spec:'git+'+repo+'.git#'+commit})
})

test('Cordis can load and remove the entry outside Desktop without starting a worker', async () => {
  const ctx = new Context()
  const fiber = await ctx.plugin(launcher)
  await setImmediate()
  assert.equal(desktopOptions(undefined, {}), undefined)
  assert.equal(launcher.Config({}).mode.get(), 'assistant')
  assert.equal(launcher.Config({mode:'check'}).shortcut.get(), shortcuts[0])
  assert.throws(() => launcher.Config({mode:'shell'}))
  assert.throws(() => launcher.Config({shortcut:'Space --anything'}))
  await fiber.dispose()
})

function fixture(t,platform,arch) {
  const home = scratch(t)
  const resources = join(home,'NEXT Test','resources')
  const primary = join(resources,'runtime',arch,'primary-runtime')
  const node = join(primary,'dependencies/node/bin',platform==='win32'?'node.exe':'node')
  mkdirSync(dirname(node),{recursive:true})
  writeFileSync(node,'')
  writeFileSync(join(primary,'runtime.json'),JSON.stringify({desktopVersion:'2.0.29-next',node:'24.22.3',platform,arch}))
  const archive = join(resources,'app.asar')
  const profile = {name:'isolated',dir:join(home,'profiles/isolated'),home,
    installAnchor:join(archive,'package.json'),packageManager:{}}
  const runtime = {connected:true,versions:{electron:'44.11.5'},resourcesPath:resources,platform,arch,
    env:{DSH_HOME:home,ELECTRON_RUN_AS_NODE:'1'},argv:['desktop',join(archive,'lib/host.js'),archive,profile.dir,primary]}
  return {profile,runtime,node}
}

for (const [platform,arch] of [['darwin','arm64'],['win32','x64']]) {
  test('runtime selection binds the running NEXT, profile and bundled Node on '+platform,t => {
    const {profile,runtime,node} = fixture(t,platform,arch)
    assert.equal(desktopOptions(profile,{},runtime).node,node)
    assert.equal(desktopOptions(profile,{}, {...runtime,versions:{}}),undefined)
    assert.equal(desktopOptions({...profile,packageManager:undefined},{},runtime),undefined)
    assert.equal(desktopOptions(profile,{}, {...runtime,connected:false}),undefined)
    assert.throws(() => desktopOptions({...profile,installAnchor:node},{},runtime),/profile/)
    assert.throws(() => desktopOptions({...profile,name:'other'},{},runtime),/profile/)
    assert.throws(() => desktopOptions(profile,{mode:'shell'},runtime),/profile/)
    assert.throws(() => desktopOptions(profile,{}, {...runtime,arch:'other'}),/installation/)
    writeFileSync(join(runtime.argv[4],'runtime.json'),'{}')
    assert.throws(() => desktopOptions(profile,{},runtime),/installation/)
  })
}

test('no account secrets, shell overrides, arbitrary preloads or active session cross the boundary', () => {
  const env = environment({HOME:'user',PATH:'bad',SystemRoot:'C:\\Windows',NODE_OPTIONS:'--import unwanted --use-env-proxy',
    DSH_HOME:'personal',DEEPSEEK_API_KEY:'hidden',ELECTRON_RUN_AS_NODE:'1',NODE_PATH:'bad',DSH_NEXT_NATIVE_TOKEN:'hidden',
    FREEDIVE_PRACTICE_PID:'1',LD_PRELOAD:'unwanted',HTTP_PROXY:'http://127.0.0.1:1'},
    {dir:'isolated',home:'chosen',mode:'check',resources:'packaged',shortcut:shortcuts[0]})
  assert.equal(env.FREEDIVE_HOME,'chosen')
  assert.equal(env.NODE_USE_ENV_PROXY,'1')
  assert.equal(env.HTTP_PROXY,'http://127.0.0.1:1')
  assert.equal(env.FREEDIVE_PRACTICE_PID,undefined)
  assert.equal(env.ELECTRON_RUN_AS_NODE,undefined)
  assert.doesNotMatch(JSON.stringify(env),/unwanted|personal|hidden|bad|NODE_OPTIONS/)
})

function worker() {
  const events = new EventEmitter()
  const writes = []
  const child = Object.assign(events,{connected:true,send(value){ writes.push(value) }})
  return {child,writes}
}

test('stop is idempotent and awaits actual worker close, with only bounded status crossing IPC',async () => {
  const {child,writes} = worker()
  const states = []
  const stop = supervise({node:process.execPath}, value => states.push(value), (file, args, options) => {
    assert.match(file,/worker\.mjs$/u)
    assert.deepEqual(args,[])
    assert.equal(options.execPath,process.execPath)
    assert.deepEqual(options.execArgv,[])
    assert.deepEqual(options.stdio,['ignore','ignore','ignore','ipc'])
    assert.equal(options.windowsHide,true)
    return child
  })
  for (const state of ['building','starting','ready','__proto__','private window title']) child.emit('message',{state})
  let done = false
  const draining = stop()
  assert.equal(stop(),draining)
  draining.then(()=>{done=true})
  child.emit('message',{state:'conflict'})
  await setImmediate()
  assert.equal(done,false)
  assert.deepEqual(writes,[{op:'stop'}])
  child.emit('close',0)
  await draining
  assert.equal(done,true)
  assert.deepEqual(states,['building','starting','ready'])
})

test('crash, failure and normal checks have different terminal states, with no retries',async () => {
  for (const [last,expected] of [['ready','failed'],['checked','checked'],['conflict','conflict'],['permission','permission']]){
    const {child,writes} = worker()
    const states=[]
    const stop=supervise({},s=>states.push(s),()=>child)
    child.emit('message',{state:last})
    child.emit('close',1)
    await stop()
    assert.equal(states.at(-1),expected)
    assert.deepEqual(writes,[])
  }
})

test('during rapid settings changes only the latest configuration starts after the old one drains',async () => {
  const states=[], owners=[], drained=Promise.withResolvers()
  let latest=1
  const c=controller(publish=>{
    const generation=latest
    owners.push({generation,publish})
    return ()=>drained.promise
  },s=>states.push(s))
  await c.refresh()
  owners[0].publish('ready')
  latest=2
  void c.refresh()
  await setImmediate()
  latest=3
  const changed=c.refresh()
  owners[0].publish('permission')
  assert.equal(owners.length,1)
  drained.resolve()
  await changed
  assert.deepEqual(owners.map(o=>o.generation),[1,3])
  owners[1].publish('checked')
  await c.dispose()
  owners[1].publish('ready')
  await c.refresh()
  assert.equal(owners.length,2)
  assert.deepEqual(states,['ready','checked'])
})

test('disposal before a queued start never forks a child',async () => {
  const c=controller(()=>assert.fail('unexpected child'),()=>assert.fail('unexpected status'))
  void c.refresh()
  await c.dispose()
})

test('private storage rejects untrusted names, non-directories and partial archives', t => {
  const dir=scratch(t)
  for (const name of ['','..','.','a/b','a\\b','a:b','NUL.txt','con','lpt1','dir.','dir ']) assert.throws(()=>safePart(name))
  const cache=privateDir(dir,'cache')
  assert.equal(existsSync(cache),true)
  writeFileSync(join(dir,'app.asar'),Buffer.alloc(12))
  assert.throws(()=>privateDir(dir,'app.asar'))
  assert.throws(()=>openArchive(dir),/installation/)
})

test('the signed native dependencies and Windows ACL resources are platform-specific', () => {
  const mac = releaseFiles('darwin')
  const win = releaseFiles('win32')
  assert.notEqual(mac.index, win.index)
  assert.throws(() => releaseFiles('other'), /installation/)
  const acl = '@deepseek-ai/dsh-sandbox-windows-acl/assets/diagnose-windows-sandbox-acl/'
  assert.deepEqual(Object.keys(win.extra).sort(), [
    'node-addon-require-builtin-win32-x64-msvc/prebuilt/win32-x64-msvc-napi-v9.node',
    '@koromix/koffi-win32-x64/win32_x64/koffi.node', acl + 'SKILL.md',
    acl + 'scripts/diagnose-windows-sandbox-acl.ps1',
  ].sort())
  assert.deepEqual(Object.keys(mac.extra).sort(), [
    '@deepseek-ai/node-addon-system-darwin-arm64/bin/system.node',
    'node-addon-require-builtin-darwin-arm64/prebuilt/darwin-arm64-napi-v9.node',
  ])
  for (const release of [mac, win]) {
    for (const hash of [release.index, ...Object.values(release.extra)]) assert.match(hash, /^[0-9a-f]{64}$/u)
  }
})
