import {execFileSync} from 'node:child_process'
import {existsSync,mkdirSync} from 'node:fs'
import {dirname,join,resolve} from 'node:path'
import {fileURLToPath} from 'node:url'

export function windowsBuild(source,output){
  if(process.platform!=='win32'||process.arch!=='x64')throw Error('请在 Windows x64 上运行')
  const framework=join(process.env.SystemRoot,'Microsoft.NET','Framework64','v4.0.30319')
  const out=join(output,'native/.build/windows')
  mkdirSync(out,{recursive:true})
  const panel=join(out,'Freedive.exe')
  const args=['/nologo','/platform:x64','/target:winexe','/codepage:65001',
    '/out:'+panel,'/reference:System.Windows.Forms.dll','/reference:System.Drawing.dll',
    '/reference:System.Web.Extensions.dll',
    ...['UIAutomationClient','UIAutomationTypes','WindowsBase','PresentationCore','PresentationFramework','System.Xaml'].map(x=>{
      const dll=x+'.dll', wpf=join(framework,'WPF',dll)
      return '/reference:'+(existsSync(wpf)?wpf:join(framework,dll))
    }),
    ...['Freedive','Desk','Glass','DeskStyle'].map(x=>join(source,'native/windows',x+'.cs'))]
  return {compiler:join(framework,'csc.exe'),args,panel}
}

const file=fileURLToPath(import.meta.url)
if(process.argv[1] && resolve(process.argv[1])===file){
  const root=resolve(dirname(file),'../..')
  const {compiler,args,panel}=windowsBuild(root,root)
  execFileSync(compiler,args,{stdio:'inherit',windowsHide:true})
  const tag=execFileSync(panel,['--panel-version'],{encoding:'utf8',timeout:5000,windowsHide:true})
  if(tag.trim()!=='freedive-panel-v1')throw Error('Windows 面板自检失败')
}
