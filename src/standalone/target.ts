import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { binary } from './runtime.js'
import { validObservation } from '../host/next-observer.js'
import { fingerprints } from '../host/checkbox-tracking.js'
import { startFocus, type FocusSource, type FocusTarget } from '../host/focus.js'
import type { Destination } from '../host/desktop-task.js'

export type Lease = {
  target:Destination
  practice?:boolean
  focus:FocusSource
  ticket:FocusTarget
  lost:AbortSignal
  close():void|Promise<void>
}

const text=(s:unknown):s is string=>typeof s==='string' && s.length>0 && s.length<=160 &&
  !!s.trim() && !/[\p{Cc}\p{Cf}\p{Cs}\p{Zl}\p{Zp}]/u.test(s)
export function validTarget(o:unknown):o is Destination {
  if(!o||typeof o!=='object')return false
  const t=o as Destination
  return text(t.title)&&text(t.bundle)&&text(t.name)&&
    [t.pid,t.window_id].every(v=>Number.isSafeInteger(v)&&v>0&&v<=0xffffffff)
}
export function sameTarget(a:Destination,b:Destination){
  return a.pid===b.pid && a.window_id===b.window_id && a.title===b.title && a.bundle===b.bundle
}
export function practiceTarget(row:Destination,pid:string){
  return validTarget(row) && String(row.pid)===pid &&
    row.bundle==='local.freedive.practice' && row.title==='显示选项'
}
// A lost window can never be reacquired with this panel's ticket, including
// while an in-flight command is draining ahead of a queued replacement.
const revoked=new WeakSet<Lease>()
export function current(lease:Lease){
  const {ticket,target}=lease
  return !revoked.has(lease) && !lease.lost.aborted && ticket.pid===target.pid && ticket.window_id===target.window_id &&
    ticket.title===target.title && lease.focus.current()===ticket
}
export type ReadStatus='ok'|'expired'|'window'|'snapshot'|'token'
// One set per command, including the predictive read. Retain non-executable
// fingerprints only. Neither a receipt nor a cached preview proves a new view.
export function pinnedObservations(lease:Lease){
  const snapshots=new Set<string>(),tokens=new Set<string>()
  const reject=(reason:ReadStatus)=>{
    revoked.add(lease)
    return reason
  }
  return async(value:unknown,readback:boolean):Promise<ReadStatus>=>{
    if(!current(lease))return reject('expired')
    const w=lease.target
    if(!validObservation(value)||value.pid!==w.pid||value.window_id!==w.window_id||
      !('window_title' in value)||value.window_title!==w.title)return reject('window')
    const ids=fingerprints(value)
    if(snapshots.has(ids.snapshot))return reject('snapshot')
    snapshots.add(ids.snapshot)
    for(const token of ids.tokens){
      if(tokens.has(token))return reject('token')
      tokens.add(token)
    }
    if(readback){
      try{
        if(!await lease.focus.confirm(lease.ticket)||!current(lease))return reject('expired')
      }catch{return reject('expired')}
    }
    return 'ok'
  }
}

const exec=promisify(execFile)
async function query(option:string,signal?:AbortSignal,practicePID?:string){
  const {stdout}=await exec(binary('FreediveFocus'),practicePID===undefined?[option]:[option,practicePID],{signal,timeout:2400,maxBuffer:8192,
    windowsHide:true,env:process.platform==='win32'?process.env:{PATH:'/usr/bin:/bin',HOME:process.env.HOME,TMPDIR:process.env.TMPDIR}})
  return stdout.trim()
}
export const permission=()=>query('--permission')

/** No calls before wake. A new observation after a switch cannot revive the old lease. */
export async function capture(signal:AbortSignal):Promise<Lease>{
  const practice=process.env.FREEDIVE_PRACTICE_PID
  if(practice!==undefined&&!/^[1-9]\d{0,9}$/.test(practice))throw Error('invalid-practice')
  const row=JSON.parse(await query(practice===undefined?'--current-window':'--practice-window',signal,practice))
  signal.throwIfAborted()
  const launched=row.launched
  if(!validTarget(row)||!Number.isFinite(launched))throw Error('invalid-window')
  if(practice!==undefined&&!practiceTarget(row,practice))throw Error('outside-practice')
  const target=Object.freeze(row)
  const invalid=new AbortController()
  let done!:()=>void
  const ready=new Promise<void>(resolve=>{done=resolve})
  let selected=false,closed=false
  const steps=process.env.FREEDIVE_BUTTON_STEPS==='1'
  const focus=startFocus(binary(steps?'FreediveButtonFocus':'FreediveFocus'),[target],event=>{
    if(event==='observed'){selected=true;done()}
    if(event==='lost'||event==='unknown'||(selected && event==='identity')){
      invalid.abort()
      done()
    }
  },launched,steps)
  function close(){
    if(closed)return
    closed=true
    signal.removeEventListener('abort',close)
    invalid.abort()
    done()
    focus.close()
  }
  signal.addEventListener('abort',close,{once:true})
  const timeout=setTimeout(close,2600)
  try{
    await ready
    const ticket=focus.current()
    if(!ticket || invalid.signal.aborted || !await focus.confirm(ticket))throw Error('unconfirmed-window')
    const lease={target,focus,ticket,lost:invalid.signal,close,practice:practice!==undefined}
    if(!current(lease))throw Error('expired-window')
    return lease
  }catch(error){close();throw error}
  finally{clearTimeout(timeout)}
}

export async function activate(from:Lease,to:{bundle:string,title:string},signal:AbortSignal){
  if(from.practice||!current(from)||signal.aborted||process.env.FREEDIVE_PRACTICE_PID!==undefined)
    throw Error('invalid-source')
  const text=await new Promise<string>((resolve,reject)=>{
    const child=execFile(binary('FreediveSwitch'),['--switch'],{
      signal,timeout:3300,maxBuffer:8192,encoding:'utf8',
      env:{PATH:'/usr/bin:/bin',HOME:process.env.HOME,TMPDIR:process.env.TMPDIR}
    },(err,out)=>err?reject(err):resolve(out))
    child.stdin?.on('error',reject)
    child.stdin?.end(JSON.stringify({...to,source:from.target})+'\n')
  })
  const row=JSON.parse(text)
  const launched=row.launched
  if(!validTarget(row)||!Number.isFinite(launched)||launched<=0)throw Error('invalid-destination')
  return (fresh:Lease)=>sameTarget(row,fresh.target)&&'launched' in fresh.target&&fresh.target.launched===launched
}
