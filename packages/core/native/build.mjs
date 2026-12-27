// Explicit opt-in build. No installation hook, download, or desktop access.
import {execFileSync} from 'node:child_process'
import {existsSync, mkdirSync} from 'node:fs'
import {join, resolve} from 'node:path'
import {nativeTransport} from './bridge.mjs'

const output = resolve(process.argv[2] ?? '.build/freedive-driver')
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
  execFileSync('/usr/bin/swiftc', ['-j', '1', '-target', arch + '-apple-macosx13.5',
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
