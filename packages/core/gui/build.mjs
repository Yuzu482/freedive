// Explicit local build, either from a compiled checkout or the installed SDK.
// No installer, downloader, shell launcher, desktop discovery or model request.
import {execFileSync} from 'node:child_process'
import {
  copyFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync,
  realpathSync, renameSync, rmSync, writeFileSync,
} from 'node:fs'
import {dirname, join, resolve} from 'node:path'
import {parseArgs} from 'node:util'

const {values, positionals} = parseArgs({
  options:{'bundle-node':{type:'boolean'}}, allowPositionals:true,
})
if (positionals.length > 1) throw Error('Usage: node gui/build.mjs [output-directory] [--bundle-node]')
const windows = process.platform === 'win32'
if (process.platform !== 'darwin' && !(windows && process.arch === 'x64')) {
  throw Error('Build on macOS or Windows x64')
}
if (process.release.name !== 'node' || Number(process.versions.node.split('.')[0]) < 24) {
  throw Error('Use a trusted Node.js installation, version 24 or newer')
}
const node = realpathSync(process.execPath)
const gui = import.meta.dirname
const sdk = dirname(gui)
const output = resolve(positionals[0] ?? '.build/freedive-gui')
const target = windows ? 'Freedive' : 'Freedive.app'
const destination = join(output, target)
if (existsSync(destination)) throw Error('Choose a new output directory to preserve ' + destination)
if (!existsSync(join(sdk, 'dist/desktop/index.js'))) throw Error('Build the SDK first with npm run build:sdk')

function run(command, args) {
  execFileSync(command, args, {stdio:'inherit', windowsHide:true})
}

// Finder does not load shell profiles. Never search PATH or a working directory
// for Node. Portable builds are opt-in and require the full adjacent license.
function runtime(resources) {
  const filename = windows ? 'node.exe' : 'node'
  const portable = values['bundle-node']
  if (portable) {
    if (Object.entries(process.config.variables).some(([name, value]) =>
      name.startsWith('node_shared') && value === true)) {
      throw Error('Use a standalone Node.js binary for --bundle-node')
    }
    const folder = dirname(node)
    const license = [join(folder, 'LICENSE'), join(folder, '../LICENSE')].find(file =>
      existsSync(file) && readFileSync(file, 'utf8').startsWith('Node.js is licensed for use as follows'))
    if (!license) throw Error('Cannot bundle Node.js without its original LICENSE')
    copyFileSync(license, join(resources, 'LICENSE.node'))
    copyFileSync(node, join(resources, filename))
  }
  writeFileSync(join(resources, 'node-path.txt'), portable ? filename : node)
  return portable ? join(resources, filename) : node
}

function packageCore(resources) {
  const {name, type, version, license, imports, exports} = JSON.parse(readFileSync(join(sdk, 'package.json'), 'utf8'))
  writeFileSync(join(resources, 'package.json'), JSON.stringify({name, type, version, license, imports, exports}))
  const files = ['LICENSE', 'native/bridge.mjs', 'bin/audit.mjs', 'bin/practice.mjs',
    'gui/host.mjs', 'gui/coordinator.mjs']
  for (const dir of ['dist', 'dist/desktop', 'dist/models']) {
    for (const item of readdirSync(join(sdk, dir), {withFileTypes:true})) {
      if (item.isFile() && item.name.endsWith('.js')) files.push(join(dir, item.name))
    }
  }
  for (const file of files) {
    const dest = join(resources, file)
    mkdirSync(dirname(dest), {recursive:true})
    copyFileSync(join(sdk, file), dest)
  }
  return version
}

// The same 256 px whale-tail PNG is a valid image entry in ICO and ICNS.
function icon(file) {
  const png = readFileSync(join(gui, 'freedive.png'))
  if (png.readUInt32BE(16) !== 256 || png.readUInt32BE(20) !== 256) throw Error('Expected a 256px square icon')
  const header = Buffer.alloc(windows ? 22 : 16)
  if (windows) {
    header.writeUInt16LE(1, 2) // icon
    header.writeUInt16LE(1, 4) // one image, zero width/height encodes 256
    header.writeUInt16LE(1, 10)
    header.writeUInt16LE(32, 12)
    header.writeUInt32LE(png.length, 14)
    header.writeUInt32LE(header.length, 18)
  } else {
    header.write('icns', 0)
    header.writeUInt32BE(png.length + 16, 4)
    header.write('ic08', 8)
    header.writeUInt32BE(png.length + 8, 12)
  }
  writeFileSync(file, Buffer.concat([header, png]))
}

function buildMac(contents, resources, version) {
  const release = version.split('-')[0]
  const minimum = '13.5'
  const executable = join(contents, 'MacOS/Freedive')
  mkdirSync(dirname(executable))
  icon(join(resources, 'Freedive.icns'))
  writeFileSync(join(contents, 'Info.plist'), `<?xml version="1.0" encoding="UTF-8"?>
<plist version="1.0"><dict>
<key>CFBundleExecutable</key><string>Freedive</string>
<key>CFBundleIdentifier</key><string>io.github.yuzu482.freedive</string>
<key>CFBundleName</key><string>Freedive</string>
<key>CFBundlePackageType</key><string>APPL</string>
<key>CFBundleIconFile</key><string>Freedive.icns</string>
<key>CFBundleShortVersionString</key><string>${release}</string>
<key>CFBundleVersion</key><string>${release}</string>
<key>LSMinimumSystemVersion</key><string>${minimum}</string>
<key>NSHighResolutionCapable</key><true/>
</dict></plist>
`)
  const arch = process.arch === 'arm64' ? 'arm64' : 'x86_64'
  const source = join(gui, 'macos')
  run('/usr/bin/swiftc', ['-j', '1', '-swift-version', '6', '-target', arch + '-apple-macosx' + minimum,
    ...readdirSync(source).filter(name => name.endsWith('.swift')).map(name => join(source, name)),
    '-o', executable])
  // Local ad-hoc signature only. Do not re-sign the optional Node executable.
  const bundle = dirname(contents)
  for (const path of [join(resources, 'FreediveDriver'), bundle]) {
    run('/usr/bin/codesign', ['--force', '--sign', '-', '--timestamp=none', path])
  }
  run('/usr/bin/codesign', ['--verify', '--strict', '--deep', bundle])
  return executable
}

function buildWindows(app, stage) {
  const compiler = join(process.env.SystemRoot, 'Microsoft.NET/Framework64/v4.0.30319')
  const executable = join(app, 'Freedive.exe')
  const ico = join(stage, 'Freedive.ico')
  icon(ico)
  const references = ['WindowsBase', 'PresentationCore', 'PresentationFramework', 'System.Xaml'].map(name => {
    const dll = name + '.dll'
    const wpf = join(compiler, 'WPF', dll)
    return '/reference:' + (existsSync(wpf) ? wpf : join(compiler, dll))
  })
  run(join(compiler, 'csc.exe'), ['/nologo', '/target:winexe', '/platform:x64', '/codepage:65001',
    '/out:' + executable, '/win32icon:' + ico, '/reference:System.Web.Extensions.dll',
    '/reference:System.Windows.Forms.dll', '/reference:System.Drawing.dll', ...references,
    ...['Freedive.cs', 'Glass.cs', 'DeskStyle.cs'].map(name => join(gui, 'windows', name))])
  return executable
}

function verify(command, args, expected = {}) {
  // Keep practice logs and user settings out of the developer's home, and
  // verify that startup does not depend on PATH or inherited model variables.
  const env = {HOME:stage, USERPROFILE:stage}
  for (const key of ['SystemRoot', 'WINDIR', 'TEMP', 'TMP', 'TMPDIR', 'LANG']) {
    if (process.env[key]) env[key] = process.env[key]
  }
  const result = JSON.parse(execFileSync(command, args,
    {env, encoding:'utf8', windowsHide:true, timeout:15000}))
  if (result?.ok !== true || Object.entries(expected).some(([key, value]) => result[key] !== value)) {
    throw Error('GUI self-test failed: ' + args.at(-1))
  }
}

// Build in a private directory. A failed compile or self-test cannot expose a
// partially built app, or remove an existing installation.
mkdirSync(output, {recursive:true})
const stage = mkdtempSync(join(output, '.freedive-'))
try {
  const app = join(stage, target)
  const contents = windows ? app : join(app, 'Contents')
  const resources = join(contents, 'Resources')
  mkdirSync(resources, {recursive:true})
  const version = packageCore(resources)
  const engine = runtime(resources)
  verify(engine, [join(resources, 'gui/host.mjs'), '--self-test'])
  run(node, [join(sdk, 'native/build.mjs'), resources])
  const executable = windows ? buildWindows(app, stage) : buildMac(contents, resources, version)
  // Both native front ends must exercise a real child pipe while refusing
  // a simulated action. Windows includes this check in its UI self-test.
  if (windows) {
    verify(executable, ['--self-test'], {platform:'win32', denied:true, dispatched:0})
  } else {
    verify(executable, ['--self-test'], {platform:'darwin'})
    verify(executable, ['--exercise'], {platform:'darwin', status:'denied', dispatched:0})
  }
  renameSync(app, destination)
  console.log('Freedive GUI self-tests passed', windows ? join(destination, 'Freedive.exe') : destination)
} finally {
  rmSync(stage, {recursive:true, force:true})
}
