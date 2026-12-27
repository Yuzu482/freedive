import {corroborationMs} from './feedback-confidence.js'
import {samePartition,type Partition,type Selection} from './preference-context.js'
import type {VerifiedAction} from './locations.js'

/** Opaque identity is scoped to a single memory owner. Neither it nor the
 * window binding is serialized, exposed to a model, or accepted from one. */
export type SessionToken={id:symbol,closed:boolean}
export type PreferenceRoute=Readonly<{
  key:Partition,scope:string,session:SessionToken,group:number,
  intent:number,prefix:readonly VerifiedAction[]
}>
type Choice=Pick<VerifiedAction,'action'|'cell'>
type Override=PreferenceRoute & Choice & {blocked:boolean,at:number}
type Ballot=Pick<PreferenceRoute,'key'|'intent'|'prefix'|'group'> & Choice & {
  at:number,voters:Map<symbol,boolean>
}
export type Endorsement='named'|'undo'|'direct'|'supporting'
export const shortTermMs=5*60*1000
const capacity=64
const equalPath=(a:readonly VerifiedAction[],b:readonly VerifiedAction[])=>a.length===b.length&&
  a.every((step,i)=>step.action===b[i].action)
const sameCells=(a:readonly VerifiedAction[],b:readonly VerifiedAction[])=>a.every((step,i)=>step.cell===b[i].cell)

/** Volatile overlay and uncommitted votes are separate from durable rows.
 * A read never refreshes a deadline. A promotion is published only after
 * the caller's storage transaction succeeds. */
export function preferenceLayers(){
  let recent:Override[]=[],ballots:Ballot[]=[],last=0
  function clear(filter?:Selection){
    recent=filter?recent.filter(r=>!filter(r.key)):[]
    ballots=filter?ballots.filter(r=>!filter(r.key)):[]
  }
  function prune(now:number){
    const rollback=now<last
    last=now
    if(rollback)clear()
    if(recent.length)recent=recent.filter(r=>now-r.at<shortTermMs)
    if(ballots.length)ballots=ballots.filter(r=>now-r.at<corroborationMs)
    return rollback
  }
  function close(session:SessionToken){
    session.closed=true
    recent=recent.filter(r=>r.session!==session)
  }
  function retract(session:SessionToken,key:Partition,scope:string,group:number,path:readonly VerifiedAction[]){
    const last=path.at(-1)!,prefix=path.slice(0,-1)
    recent=recent.filter(r=>r.session!==session||r.scope!==scope||r.group!==group||r.blocked||
      r.intent!==last.intent||r.action!==last.action||!samePartition(r.key,key)||!equalPath(r.prefix,prefix))
  }
  function record(route:PreferenceRoute,target:Choice,kind:Endorsement,now:number,promote:()=>void){
    const {session,scope,key,intent,group,prefix}=route
    if(session.closed)throw Error('closed-experience-session')
    const same=(r:Ballot|Override)=>samePartition(r.key,key)&&r.intent===intent&&r.group===group&&equalPath(r.prefix,prefix)
    const old=ballots.find(same)
    const compatible=old&&old.action===target.action&&old.cell===target.cell&&sameCells(old.prefix,prefix)
    let next:Ballot|undefined,promoted=false
    if(kind==='direct'||kind==='supporting'){
      const voters=new Map(compatible?old.voters:[])
      // An explicit correction can strengthen this session's existing
      // endorsement, but another run in that session is never another vote.
      voters.set(session.id,kind==='direct'||voters.get(session.id)===true)
      next={key,intent,group,prefix,action:target.action,cell:target.cell,at:compatible?old.at:now,voters}
      promoted=voters.size>=3||[...voters.values()].filter(Boolean).length>=2
      if(promoted)promote()
      ballots=ballots.filter(r=>!same(r))
      if(!promoted)ballots=[next,...ballots].slice(0,capacity)
    }else if(kind==='undo'&&compatible)ballots=ballots.filter(r=>r!==old)
    recent=recent.filter(r=>r.session!==session||r.scope!==scope||!same(r))
    if(!promoted)recent=[{...route,action:target.action,cell:target.cell,blocked:kind==='undo',at:now},
      ...recent].slice(0,capacity)
    return {promoted,confirmations:kind==='undo'||kind==='named'?0:next!.voters.size}
  }
  function lookup(session:SessionToken,key:Partition,scope:string,intent:number,
    prefix:readonly VerifiedAction[],now:number,visible:(group:number)=>boolean){
    if(session.closed||now<last||!recent.length)return
    const rows=recent.filter(r=>r.session===session&&r.scope===scope&&samePartition(r.key,key)&&
      r.intent===intent&&equalPath(r.prefix,prefix)&&now>=r.at&&now-r.at<shortTermMs&&visible(r.group))
    if(rows.length>1)return null
    const row=rows[0]
    if(!row)return
    return {action:row.action,group:row.group,cell:row.cell,blocked:row.blocked,
      aligned:sameCells(row.prefix,prefix)}
  }
  return {clear,close,prune,record,lookup,retract}
}
