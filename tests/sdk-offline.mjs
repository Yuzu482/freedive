// Run via npm run test:sdk. Build outside the checkout so neither the plugin
// nor a stale lib/ or dist/ can satisfy the consumer's imports.
import assert from 'node:assert/strict'
import {execFileSync} from 'node:child_process'
import {cpSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, writeFileSync} from 'node:fs'
import {createRequire} from 'node:module'
import {tmpdir} from 'node:os'
import {delimiter, dirname, join} from 'node:path'

const root = dirname(import.meta.dirname)
const sdk = join(root, 'packages/core')
const npm = process.env.npm_execpath
assert.ok(npm, 'Use npm run test:sdk')
const tsc = createRequire(join(sdk, 'package.json')).resolve('typescript/bin/tsc')
const json = file => JSON.parse(readFileSync(file, 'utf8'))
const scratch = realpathSync(mkdtempSync(join(tmpdir(), 'freedive-sdk-')))
const source = join(scratch, 'build/packages/core')
const agent = join(scratch, 'external agent')
const env = {
  ...Object.fromEntries(Object.entries(process.env).filter(([key]) =>
    /^(systemroot|comspec|pathext|windir|temp|tmp|tmpdir)$/i.test(key))),
  PATH: [join(sdk, 'node_modules/.bin'), process.env.PATH].join(delimiter),
  HOME: scratch, USERPROFILE: scratch, npm_config_cache: join(scratch, 'cache'),
  npm_config_offline: 'true', npm_config_audit: 'false', npm_config_fund: 'false',
  npm_config_update_notifier: 'false',
}

function run(cwd, ...args) {
  execFileSync(process.execPath, args, {cwd, env, stdio: 'inherit'})
}

try {
  mkdirSync(source, {recursive: true})
  const nativeFiles = ['bridge.d.mts', 'bridge.mjs', 'build.mjs', 'macos/Driver.swift', 'macos/CanvasSurface.swift', 'macos/ExternalWindow.swift', 'windows/Driver.cs']
  for (const name of ['package.json', 'tsconfig.json', 'tsconfig.models.json', 'tsconfig.desktop.json',
    'clean.mjs', 'README.md', 'LICENSE', ...nativeFiles.map(name => 'native/' + name)]) {
    cpSync(join(sdk, name), join(source, name))
  }
  cpSync(join(sdk, 'models'), join(source, 'models'), {recursive: true})
  cpSync(join(sdk, 'desktop'), join(source, 'desktop'), {recursive: true})
  cpSync(join(sdk, 'bin'), join(source, 'bin'), {recursive: true})
  cpSync(join(sdk, 'gui'), join(source, 'gui'), {recursive: true})
  cpSync(join(root, 'src/core'), join(scratch, 'build/src/core'), {recursive: true})
  // Check that prepack compiles even without the root manifest and drops old files.
  mkdirSync(join(source, 'dist'))
  writeFileSync(join(source, 'dist/stale.js'), 'throw Error("obsolete module")')
  run(source, npm, 'pack', '--offline', '--silent')
  const [archive, ...extra] = readdirSync(source).filter(name => name.endsWith('.tgz'))
  assert.ok(archive && !extra.length)
  mkdirSync(agent)
  const examples = join(root, 'examples/sdk-agent')
  const tests = readdirSync(examples).filter(name => /\.test\.[cm]js$/.test(name)).sort()
  for (const name of ['agent.mjs', 'desktop.mjs', 'types.mts', ...tests]) {
    cpSync(join(root, 'examples/sdk-agent', name), join(agent, name))
  }
  writeFileSync(join(agent, 'package.json'), JSON.stringify({private: true, type: 'module'}))
  run(agent, npm, 'install', '--offline', '--ignore-scripts', '--no-save', '--no-package-lock', join(source, archive))

  const modules = join(agent, 'node_modules')
  assert.deepEqual(readdirSync(modules).filter(name => !name.startsWith('.')), ['@freedive'])
  assert.deepEqual(readdirSync(join(modules, '@freedive')), ['core'])
  const installed = join(modules, '@freedive/core')
  assert.equal(realpathSync(installed), installed)
  const manifest = json(join(installed, 'package.json'))
  assert.equal(manifest.name, '@freedive/core')
  assert.equal(manifest.version, json(join(root, 'package.json')).version)
  assert.equal(manifest.license, 'MIT')
  assert.equal(readFileSync(join(installed, 'LICENSE'), 'utf8'), readFileSync(join(root, 'LICENSE'), 'utf8'))
  for (const key of ['dependencies', 'optionalDependencies', 'peerDependencies', 'dsh']) {
    assert.equal(manifest[key], undefined)
  }
  for (const hook of ['preinstall', 'install', 'postinstall', 'prepare']) {
    assert.equal(manifest.scripts?.[hook], undefined)
  }
  assert.deepEqual(readdirSync(installed).sort(), ['LICENSE', 'README.md', 'bin', 'dist', 'gui', 'native', 'package.json'])
  const gui = ['host.mjs','coordinator.mjs','build.mjs','freedive.png','macos','windows']
  for (const [folder,ext] of [['macos','.swift'],['windows','.cs']]) {
    const sources = readdirSync(join(sdk,'gui',folder)).filter(name => name.endsWith(ext))
    assert.ok(sources.length)
    gui.push(...sources.map(name => folder+'/'+name))
  }
  assert.deepEqual(readdirSync(join(installed,'gui'),{recursive:true})
    .map(name => name.replaceAll('\\','/')).sort(), gui.sort())
  for (const file of gui.filter(name => name.includes('.'))) {
    assert.deepEqual(readFileSync(join(installed,'gui',file)), readFileSync(join(sdk,'gui',file)))
  }
  assert.deepEqual(readdirSync(join(installed, 'bin')).sort(), ['audit.mjs', 'freedive-desktop.mjs', 'practice.mjs'])
  assert.equal(manifest.bin['freedive-desktop'].replace(/^\.\//u,''), 'bin/freedive-desktop.mjs')
  const native = readdirSync(join(installed, 'native'), {recursive: true})
    .map(name => name.replaceAll('\\', '/')).sort()
  assert.deepEqual(native, [...nativeFiles, 'macos', 'windows'].sort())
  for (const name of nativeFiles) {
    assert.deepEqual(readFileSync(join(installed, 'native', name)), readFileSync(join(sdk, 'native', name)))
  }
  const files = readdirSync(join(installed, 'dist'), {recursive: true})
    .map(name => name.replaceAll('\\', '/')).filter(name => !['models', 'desktop'].includes(name))
  for (const name of files) {
    assert.match(name, /^((models|desktop)\/)?[\w-]+\.(js|d\.ts)$/)
    const base = name.replace(/\.(js|d\.ts)$/, '')
    assert.ok(files.includes(base + '.js') && files.includes(base + '.d.ts'), name)
  }
  assert.ok(!files.includes('stale.js'))
  assert.ok(files.includes('index.js') && files.includes('models/index.js') && files.includes('desktop/index.js'))
  console.log('Verified', archive, '·', files.length / 2, 'modules with declarations')

  // No @types from the checkout, no skipLibCheck. This must resolve through exports.
  writeFileSync(join(agent, 'tsconfig.json'), JSON.stringify({
    compilerOptions: {target: 'ES2023', module: 'NodeNext', types: [], strict: true, noEmit: true},
    files: ['types.mts'],
  }))
  run(agent, tsc, '-p', 'tsconfig.json')
  console.log('Strict NodeNext consumer type check passed')
  const flags = ['--no-global-search-paths', '--permission', '--allow-fs-read=' + agent]
  run(agent, ...flags, 'agent.mjs')
  run(agent, ...flags, 'desktop.mjs')
  run(agent, ...flags, join(installed, 'bin/freedive-desktop.mjs'), '--demo')
  run(agent, ...flags, join(installed, 'gui/host.mjs'), '--self-test')
  run(agent, ...flags, '--test', '--test-isolation=none', ...tests)
} finally {
  rmSync(scratch, {recursive: true, force: true})
}
