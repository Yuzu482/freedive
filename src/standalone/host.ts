import {captureWindows} from './windows.js'
import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-cmdline'
import { isMainThread } from 'node:worker_threads'
import { join } from 'node:path'
import { modelConnectionsActive } from '../host/model-connections.js'
import { driver } from './driver.js'
import { activate,capture,permission } from './target.js'
import { resident } from './resident.js'

export const name='freedive-resident'
export const inject=['commands','agents','llm','sessions','sessionPersistence','approval','computerUse','freediveDesktop',
  'freedivePtc','ptcRuntime','tools','systemPrompt','agentDefaultModel',
  ...(process.env.FREEDIVE_BUTTON_STEPS==='1'?['freediveAxRegistry']:[])]

export function apply(ctx:Context){
  if(process.platform!=='win32')return mount(ctx,capture)
  let panel=0,hwnd=0
  const bind=(raw:unknown)=>{
    const m=raw as {op?:string,panel?:number,hwnd?:number}
    if(m?.op==='wake'){panel=m.panel??0;hwnd=m.hwnd??0}
  }
  process.on('message',bind)
  ctx.effect(()=>()=>{process.off('message',bind)})
  mount(ctx,signal=>captureWindows(signal,panel,hwnd))
}

export function mount(ctx:Context,observe:typeof capture,transition?:Parameters<typeof resident>[4]){
  const ready=ctx.get('appReady'), exit=ctx.get('appExit')
  const mode=process.env.FREEDIVE_RESIDENT, home=process.env.DSH_HOME
  if(!isMainThread||process.versions.electron||!ready||!exit||!process.send||!process.connected||
     !home||home!==process.env.HOME||process.cwd()!==join(home,'work')||
     process.argv[2]!=='headless'||process.env.FREEDIVE_DEDICATED_HOST!=='1'||(mode!=='check'&&mode!=='panel'))
    throw Error('private-headless-process-required')
  let host:Awaited<ReturnType<typeof driver>>|undefined
  let service:ReturnType<typeof resident>|undefined
  let shutdown:Promise<void>|undefined
  let starting:Promise<void>|undefined
  const send=(message:object)=>{
    if(!process.connected)return
    try{process.send?.(message,error=>{if(error)void close(1)})}catch{void close(1)}
  }
  function close(code:number){
    return shutdown??=Promise.resolve().then(async()=>{
      await service?.close()
      await starting?.catch(()=>{})
      await host?.close()
    }).then(()=>exit!(code),()=>exit!(1))
  }
  const receive=(message:unknown)=>{
    if((message as {op?:string})?.op==='quit'){void close(0);return}
    if(mode==='panel' && !shutdown)service?.receive(message)
  }
  const disconnect=()=>{void close(0)}
  const cancel=ready.onReady(()=>{
    starting=(async()=>{
      if(shutdown)return
      host=await driver(ctx)
      await host.checkBindings()
      if(shutdown)return
      const access=await permission()
      if(!['ready','locked','permission'].includes(access))throw Error('helper-version')
      if(shutdown)return
      if(mode==='panel'&&access==='ready')service=resident(observe,host.execute,send,host.journal,observe===capture?activate:transition)
      send({kind:'host',access,pooled:modelConnectionsActive(),mode})
    })()
    void starting.catch(error=>{
      // Do not forward driver output, user inputs, SDK paths or credentials.
      const problems=['unexpected-model','native-provider-required','missing-ptc-bindings','helper-version']
      const reason=error instanceof Error && problems.includes(error.message)?error.message:'host-startup'
      send({kind:'failure',reason})
      void close(1)
    })
  })
  process.on('message',receive)
  process.once('disconnect',disconnect)
  process.once('SIGTERM',disconnect)
  process.once('SIGINT',disconnect)
  ctx.effect(()=>()=>{
    cancel()
    process.off('message',receive)
    process.off('disconnect',disconnect)
    process.off('SIGTERM',disconnect)
    process.off('SIGINT',disconnect)
    return service?.close()
  })
}
