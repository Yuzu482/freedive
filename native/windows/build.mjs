import {execFileSync} from 'node:child_process'
import {mkdirSync} from 'node:fs'
import {join} from 'node:path'
import {fileURLToPath} from 'node:url'

if(process.platform!=='win32'||process.arch!=='x64')throw Error('请在 Windows x64 上运行')
const dir=fileURLToPath(new URL('.',import.meta.url))
const framework=join(process.env.SystemRoot,'Microsoft.NET','Framework64','v4.0.30319')
const out=join(dir,'../.build/windows')
mkdirSync(out,{recursive:true})
execFileSync(join(framework,'csc.exe'),['/nologo','/platform:x64','/target:winexe','/codepage:65001',
  '/out:'+join(out,'Freedive.exe'),'/reference:System.Windows.Forms.dll','/reference:System.Drawing.dll',
  '/reference:System.Web.Extensions.dll',...['UIAutomationClient','UIAutomationTypes','WindowsBase'].map(x=>
    '/reference:'+join(framework,'WPF',x+'.dll')),join(dir,'Freedive.cs')],{stdio:'inherit'})

const tag=execFileSync(join(out,'Freedive.exe'),['--panel-version'],{encoding:'utf8',timeout:5000})
if(tag.trim()!=='freedive-panel-v1')throw Error('Windows 面板自检失败')
