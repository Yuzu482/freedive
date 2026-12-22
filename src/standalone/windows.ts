// Windows desktop adapter. NEXT owns observations, writes and receipts.
// The local UIA helper is read-only and can veto, never dispatch, a write.
import {spawn} from 'node:child_process'
import {createInterface} from 'node:readline'
import {validObservation} from '../host/next-observer.js'
import {binary} from './runtime.js'
import {validTarget,type Lease} from './target.js'

const roles=new Map(Object.entries({
  Text:'AXStaticText',Window:'AXWindow',Group:'AXGroup',Pane:'AXGroup',List:'AXList',
  ListItem:'AXRow',Menu:'AXMenu',MenuBar:'AXMenuBar',MenuItem:'AXMenuItem',ScrollBar:'AXScrollBar',
  RadioButton:'AXRadioButton',ComboBox:'AXComboBox',Table:'AXTable',Document:'AXGroup'
}))

export function fromUIA(raw:unknown){
  if(!validObservation(raw)||'degraded' in raw&&raw.degraded)return
  const elements=raw.elements.map(e=>{
    const actions=e.actions??[]
    const invoke=actions.includes('invoke')
    const toggle=e.role==='CheckBox'&&actions.includes('toggle')&&typeof e.selected==='boolean'
    const edit=e.role==='Edit'&&actions.includes('set_value')
    const role=toggle?'AXCheckBox':edit?'AXTextField':e.role==='Button'&&invoke?'AXButton':
      roles.get(e.role)??'AXUnknown'
    // No state inferred from a label or an indeterminate TogglePattern.
    const value=toggle?(e.selected?'1':'0'):e.value
    return {...e,role,...(value===undefined?{}:{value}),actions:toggle||invoke?['AXPress']:[]}
  })
  return {...raw,elements}
}

export function captureWindows(signal:AbortSignal,panel:number,hwnd:number):Promise<Lease>{
  signal.throwIfAborted()
  if(![panel,hwnd].every(n=>Number.isSafeInteger(n)&&n>0&&n<=0xffffffff))throw Error('invalid-window')
  const practice=process.env.FREEDIVE_PRACTICE_PID
  if(practice!==undefined&&!/^[1-9]\d{0,9}$/.test(practice))throw Error('invalid-practice')
  const child=spawn(binary('FreediveFocus'),['--watch',String(panel),String(hwnd),practice??'0'],{
    windowsHide:true,stdio:['pipe','pipe','ignore']})
  return windowsLease(signal,panel,hwnd,practice,child)
}

type Witness=Pick<ReturnType<typeof spawn>,'once'|'kill'|'exitCode'> & {
  stdin:NodeJS.WritableStream
  stdout:NodeJS.ReadableStream
}

export function windowsLease(signal:AbortSignal,panel:number,hwnd:number,practice:string|undefined,child:Witness):Promise<Lease>{
  const lost=new AbortController()
  let version=0,seq=0,lease:Lease|undefined
  const pending=new Map<number,(ok:boolean)=>void>()
  const listeners=new Set<()=>void>()
  return new Promise((resolve,reject)=>{
    const startup=setTimeout(close,5000)
    function close(){
      if(lost.signal.aborted)return
      clearTimeout(startup)
      signal.removeEventListener('abort',close)
      lost.abort()
      for(const finish of pending.values())finish(false)
      child.stdin.end()
      if(child.exitCode===null)child.kill()
      reject(Error('windows-lease-ended'))
    }
    function query(args:object){
      if(lost.signal.aborted)return Promise.resolve(false)
      return new Promise<boolean>(done=>{
        const id=++seq
        const timer=setTimeout(close,2600)
        pending.set(id,ok=>{clearTimeout(timer);pending.delete(id);done(ok)})
        child.stdin.write(JSON.stringify({...args,id})+'\n')
      })
    }
    signal.addEventListener('abort',close,{once:true})
    child.once('error',close).once('exit',close)
    child.stdin.on('error',close)
    if(signal.aborted)return close()
    child.stdout.on('error',close)
    createInterface({input:child.stdout}).once('close',close).on('line',line=>{
      if(lost.signal.aborted)return
      try{
        if(line.length>4096)return close()
        const row=JSON.parse(line)
        if(row.changed===true){
          version++
          for(const fn of listeners)fn()
          return
        }
        if(lease){
          const finish=pending.get(row.id)
          if(!finish||typeof row.ok!=='boolean')return close()
          if(!row.ok)return close()
          finish(true)
          return
        }
        if(!validTarget(row)||row.window_id!==hwnd||row.pid===panel)return close()
        if(practice!==undefined&&(String(row.pid)!==practice||row.bundle!=='Freedive.exe'||row.title!=='显示选项'))return close()
        clearTimeout(startup)
        const target=Object.freeze(row)
        const matches=(pid:number,id:number)=>!lost.signal.aborted&&pid===target.pid&&id===hwnd
        lease={target,practice:practice!==undefined,ticket:target,lost:lost.signal,close,focus:{
          current:()=>lost.signal.aborted?undefined:target,
          revision:(pid,id)=>matches(pid,id)?version:undefined,
          subscribe(fn){listeners.add(fn);return ()=>listeners.delete(fn)},
          confirm:async t=>t===target&&query({op:'confirm'}),
          probe:async(pid,id,c,verify)=>matches(pid,id)&&query({op:'probe',control:c,verify})
        }}
        resolve(lease)
      }catch{close()}
    })
  })
}
