// Explicit opt-in build. No installation hook, download, or desktop access.
import {execFileSync} from 'node:child_process'
import {existsSync, mkdirSync} from 'node:fs'
import {join, resolve} from 'node:path'
import {nativeTransport} from './bridge.mjs'

const external = process.argv[2] === '--external'
const tracing = external && process.argv[4] === '--timing' ? ['-D','FREEDIVE_WINDOW_TIMING'] : []
if (external && process.platform !== 'darwin') throw Error('External window capture requires macOS 14 or later')
const output = resolve(process.argv[external ? 3 : 2] ?? '.build/freedive-driver')
const windows = process.platform === 'win32'
if (!(process.platform === 'darwin' || windows && process.arch === 'x64')) {
  throw Error('Build the native helper on macOS or Windows x64')
}
mkdirSync(output, {recursive:true})
const driver = join(output, windows ? 'FreediveDriver.exe' : 'FreediveDriver')
if (windows) {
  const framework = join(process.env.SystemRoot, 'Microsoft.NET', 'Framework64', 'v4.0.30319')
  const refs = ['UIAutomationClient.dll','UIAutomationTypes.dll','WindowsBase.dll'].map(name => {
    const wpf = join(framework, 'WPF', name)
    return '/reference:' + (existsSync(wpf) ? wpf : join(framework, name))
  })
  execFileSync(join(framework, 'csc.exe'), [
    '/nologo','/target:exe','/platform:x64','/codepage:65001','/reference:System.Web.Extensions.dll',
    ...refs, '/out:' + driver, join(import.meta.dirname, 'windows/Driver.cs'),
  ], {stdio:'inherit', windowsHide:true})
} else {
  // Match the standalone shell even when building on a newer system.
  const arch = process.arch === 'arm64' ? 'arm64' : 'x86_64'
  execFileSync('/usr/bin/swiftc', [...tracing, '-j', '1', '-target', arch + '-apple-macosx13.5',
    join(import.meta.dirname, 'macos/Driver.swift'),
    '-o', driver], {stdio:'inherit'})
}
const result = JSON.parse(execFileSync(driver, ['--self-test'], {encoding:'utf8', windowsHide:true, timeout:10000}))
if (result.ok !== true || result.platform !== process.platform) throw Error('Native self-test failed')
// Exercise the actual pipe without granting enumeration of any process.
// No window can ever be bound because this probe never sends a list command.
const pipe = nativeTransport(driver)
try {
  for (const command of [
    {id:1, op:'read', pid:1, window:'1'},
    {id:2, op:'write', pid:1, window:'1', ref:'absent', revision:1, action:'press'},
  ]) {
    const reply = await pipe.request(command, AbortSignal.timeout(5000))
    if (reply.id !== command.id || reply.ok !== false || reply.error !== 'stale') {
      throw Error('Unbound command was not rejected')
    }
  }
} finally { await pipe.close() }
console.log('Native driver self-test passed', result, driver)
if (external) {
  const arch = process.arch === 'arm64' ? 'arm64' : 'x86_64'
  const peer = join(output,'FreediveWindow')
  execFileSync('/usr/bin/swiftc', [...tracing,'-j','1','-swift-version','6','-parse-as-library',
    '-target',arch+'-apple-macosx14.0',join(import.meta.dirname,'macos/ExternalWindow.swift'),'-o',peer],
    {stdio:'inherit'})
  const self = JSON.parse(execFileSync(peer,['--self-test'],{encoding:'utf8',timeout:10000}))
  if (self.ok!==true) throw Error('Window helper self-test failed')
  console.log('Window helper self-test passed',peer)
}
