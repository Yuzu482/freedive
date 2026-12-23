import { execFileSync,fork,spawn,type ChildProcessWithoutNullStreams } from 'node:child_process'
import { closeSync,openSync } from 'node:fs'
import { basename,join } from 'node:path'
import { createInterface } from 'node:readline'
import { binary,createHome,launchSettings,stagePractice,windows,type ManagedProfile } from './runtime.js'

type Status='ready'|'checked'|'conflict'|'locked'|'permission'|'failed'|'closed'
type Managed={profile:ManagedProfile,signal:AbortSignal,report:(status:Status)=>void}
type Options={steps:boolean,practice:boolean,check:boolean,key:string}

// The CLI and the bundle share the same approval, provider and panel paths.
// The parent has a stop signal and receives fixed status codes only.
export function startDesktop({steps,practice,check,key}:Options,managed?:Managed){
  managed?.signal.throwIfAborted()
  if(steps){
    // A command line option cannot grant write access to the read-only binary.
    try{
      const tag=execFileSync(binary('FreediveButtonFocus'),['--button-version'],{
        encoding:'utf8',timeout:2200,stdio:['ignore','pipe','ignore'],maxBuffer:128})
      if(tag.trim()!=='freedive-button-v1')throw Error()
    }catch{throw Error('请先运行 native/build-button-focus.sh 构建独立的按钮助手。')}
  }
  const home=createHome(check,managed?.profile), {cmd,args,env,cwd,execArgv}=launchSettings(home,check,steps,managed?.profile)
  const version=execFileSync(binary('Freedive'),['--panel-version'],{
    windowsHide:true,env:windows?env:{PATH:'/usr/bin:/bin',HOME:home,TMPDIR:process.env.TMPDIR},encoding:'utf8',
    stdio:['ignore','pipe','ignore'],maxBuffer:256,timeout:2200
  })
  if(version.trim()!=='freedive-panel-v1')throw Error(windows?'请先运行 npm run build:windows':'请先运行 npm run build:freedive')
  const preview=windows?(practice?binary('Freedive'):undefined):(practice||check)?stagePractice(home):undefined
  const options={env:{PATH:'/usr/bin:/bin',HOME:home,TMPDIR:process.env.TMPDIR,LANG:process.env.LANG}}
  if(preview&&!windows&&execFileSync(preview,['--panel-version'],{
    ...options,encoding:'utf8',stdio:['ignore','pipe','ignore'],timeout:2200,maxBuffer:256
  }).trim()!=='freedive-practice-v1')throw Error('请先运行 npm run build:freedive')
  const board=practice&&preview?spawn(preview,['--practice-window',key],{
    ...options,...(windows?{env}:{}),stdio:['pipe','ignore','ignore']
  }):undefined
  if(board){
    if(!board.pid){
      board.on('error',()=>{})
      throw Error('请先运行 npm run build:freedive')
    }
    env.FREEDIVE_PRACTICE_PID=String(board.pid)
  }
  const log=check?openSync(join(home,'startup.log'),'wx',0o600):undefined
  const host=(()=>{
    try{return fork(cmd,args,{env,cwd,execArgv,windowsHide:true,stdio:['ignore',log??'ignore',log??'ignore','ipc']})}
    catch(error){board?.stdin.end();throw error}
  })()
  if(log!==undefined)closeSync(log)
  let panel:ChildProcessWithoutNullStreams|undefined
  let stopping=false,ready=false,exited=false
  const boot=setTimeout(()=>fail('宿主启动超时。'),30_000)
  function finish(){
    if(stopping)return
    stopping=true
    clearTimeout(boot)
    if(board){
      board.stdin.end()
      setTimeout(()=>{if(board.exitCode===null&&!board.signalCode)board.kill()},1500).unref()
    }
    if(panel){
      panel.stdin.end()
      const p=panel
      setTimeout(()=>{if(p.exitCode===null&&!p.signalCode)p.kill()},1500).unref()
    }
    if(host.connected)host.send({op:'quit'},()=>{})
    setTimeout(()=>{if(!exited)host.kill('SIGTERM')},10_000).unref()
    setTimeout(()=>{if(!exited)host.kill('SIGKILL')},15_000).unref()
  }
  function fail(message:string,status:Status='failed'){
    if(!stopping)managed?.report(status)
    if(!process.exitCode)console.error('Freedive · '+message+
      (check?' 本机启动日志位于 .build/freedive/'+basename(home)+'/startup.log':''))
    process.exitCode=1
    finish()
  }
  board?.stdin.on('error',()=>{if(!stopping)fail('练习窗口已断开。')})
  board?.once('error',()=>{if(!stopping)fail('练习窗口启动失败。')})
  board?.once('exit',(code,signal)=>{
    if(!stopping){
      if(code===0&&!signal)finish()
      else fail('练习窗口异常退出。')
    }
  })
  function startPanel(permissionHint?:string){
    let registered=false
    const ui=panel=spawn(binary('Freedive'),['--assistant',key],{
      env:windows?env:{PATH:'/usr/bin:/bin',TMPDIR:process.env.TMPDIR,LANG:process.env.LANG,HOME:home},
      stdio:['pipe','pipe','pipe']})
    ui.stderr.resume()
    ui.stdin.on('error',()=>{if(!stopping)fail('面板通道已断开。')})
    ui.once('error',()=>fail('无法打开操作面板。'))
    ui.once('exit',()=>{if(!stopping)fail('面板已退出，正在撤销本轮授权。')})
    const input=createInterface({input:ui.stdout})
    input.on('line',line=>{
      if(stopping)return
      try{
        if(line.length>8192)throw Error()
        const item=JSON.parse(line)
        if(item.op==='quit'){managed?.report('closed');finish();return}
        if(item.op==='conflict'){fail(windows?'Ctrl + Alt + 空格已被占用。':'快捷键已被使用。请通过 --shortcut 选择其他组合。','conflict');return}
        if(item.op==='ready'){
          if(registered)throw Error()
          registered=true
          clearTimeout(boot)
          if(permissionHint){managed?.report('permission');return}
          managed?.report('ready')
          if(board)board.stdin.write('show\n')
          console.log((board?'Freedive 练习模式。只能操作「显示选项」。在练习窗口按 ':'Freedive 已就绪。切到目标窗口后按 ')+key+
            '。再次按下可停止并收起，终端按 Ctrl+C 退出。')
          console.log('本机审计目录 .build/freedive/'+basename(home))
          return
        }
        if(!registered)throw Error()
        if(permissionHint){
          // No scope, no task input, and no forwarded messages while blocked.
          if(item.op==='wake')ui.stdin.write(JSON.stringify({kind:'view',phase:'error',message:permissionHint})+'\n')
          return
        }
        if(!host.connected)throw Error()
        if(windows&&item.op==='wake')item.panel=ui.pid
        host.send(item,error=>{if(error&&!stopping)fail('宿主通道已断开。')})
      }catch{fail('面板连接无效，已请求停止。')}
    })
  }
  host.on('message',raw=>{
    if(stopping||!raw||typeof raw!=='object')return
    const m=raw as Record<string,unknown>
    if(m.kind==='failure'){fail('宿主自检失败。请检查版本、原生驱动和 PTC 配置。');return}
    if(m.kind==='host'&&!ready){
      ready=true
      console.log('DSH 0.3.0-rc.3 · NEXT 2.0.29-next · PTC 已挂载 · '+(m.pooled?'连接保留 20 秒':'沿用原连接配置'))
      const access=windows?(m.access==='ready'?'Windows UIA 助手已就绪。':'请检查 Windows 交互式桌面。'):m.access==='ready'?'辅助功能可用。':m.access==='locked'?'请在桌面解锁后启动。':'请检查「系统设置 › 隐私与安全性 › 辅助功能」后重新启动。'
      const state=m.access==='locked'?'locked':m.access==='ready'?'checked':'permission'
      if(check){
        managed?.report(state)
        console.log('启动检查完成。未请求模型、读取窗口或注册快捷键。'+access)
        if(m.access!=='ready')process.exitCode=2
        finish()
      }else if(m.access==='ready')startPanel()
      else if(managed&&!windows&&m.access==='permission')startPanel('请在「系统设置 › 隐私与安全性 › 辅助功能」中检查 NEXT 的权限，然后停用并重新启用 Freedive。')
      else fail(access,state)
    }
    if(m.kind==='view'&&panel)panel.stdin.write(JSON.stringify(m)+'\n')
  })
  host.on('error',()=>fail('无法启动独立 DSH 进程。'))
  host.once('exit',(code,signal)=>{
    exited=true
    if(!stopping||code!==0||signal)fail('宿主未正常结束。已派发的操作可能生效，请核对目标窗口。')
  })
  managed?.signal.addEventListener('abort',finish,{once:true})
  if(managed?.signal.aborted)finish()
  process.once('SIGINT',finish)
  process.once('SIGTERM',finish)
  process.once('SIGHUP',finish)
}
