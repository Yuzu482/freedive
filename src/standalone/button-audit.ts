import type { SessionEvent } from '@deepseek-ai/dsh-session'
import type { ToolCallId } from '@deepseek-ai/dsh-llm/types'
import {confirmedButton,type ButtonChange,type ButtonEffect} from '../host/button-effect.js'
import {actions,readName} from '../host/light-commands.js'

type Link={rootCallId:ToolCallId,before:ToolCallId,click:ToolCallId}
export type ButtonPreview={effect:ButtonChange,invalidated:boolean}
export type Reconciliation=Link & {
  early:ButtonChange
  outcome:'matched'|'withdrawn'
  final?:ButtonEffect
  after?:ToolCallId
}

// Input is restricted to the current command's executor session. Correlate
// the observation with a live PTC click AND a decided one-shot approval.
// Retain only IDs and states, never parameters or AX text.
export function buttonAudit(){
  let pinned:ToolCallId|undefined,before:ToolCallId|undefined,after:ToolCallId|undefined
  let beforeRoot:ToolCallId|undefined
  let click:ToolCallId|undefined,root:ToolCallId|undefined,question:string|undefined
  let open=false,allowed=false,invalid=false,delivered=false
  let preview:(ButtonPreview & Link & {samples:number})|undefined
  let final:{effect:ButtonEffect,after:ToolCallId}|undefined
  const linked=(d:Link)=>preview && d.rootCallId===preview.rootCallId && d.before===preview.before && d.click===preview.click
  function observe(e:SessionEvent):ButtonPreview|undefined{
    switch(e.type){
      case 'freedive/pinned-read':
        pinned=e.data.status==='ok' && e.data.readback===delivered ? e.data.callId : undefined
        break
      case 'tool/ptc-dispatch-start':
        if(e.data.name===actions[0]){
          if(preview)invalid=true
          root=e.data.rootCallId
          click=e.data.subCallId
          question=undefined
          allowed=delivered=false
          open=true
        }
        break
      case 'approval/asked':
        if(open&&e.data.callId===click&&e.data.toolName===actions[0])question=e.data.id
        break
      case 'approval/decided':
        if(open&&question&&question===e.data.id)allowed=e.data.outcome==='allowed-once'
        break
      case 'tool/ptc-dispatch':
        if(e.data.name===readName){
          const id=!e.data.isError && pinned===e.data.subCallId ? pinned : undefined
          pinned=undefined
          if(!open&&!delivered){before=id;beforeRoot=e.data.rootCallId}
          else if(delivered && e.data.rootCallId===root)after=id
          else if(preview)invalid=true
        }
        if(e.data.subCallId===click){
          open=false
          delivered=!e.data.isError && e.data.name===actions[0] && e.data.rootCallId===root
        }
        break
      case 'freedive/button-preview':{
        const d=e.data
        if(!open||!allowed||!root||!click||d.rootCallId!==root||d.click!==click||
           !d.before||before!==d.before||beforeRoot!==root||d.before===click||!confirmedButton(d.effect)||
           (d.samples!==2&&d.samples!==3))invalid=true
        else if(d.phase==='observed'&&!preview)
          preview={rootCallId:root,click,before:d.before,effect:d.effect,samples:d.samples,invalidated:false}
        else if(d.phase==='invalidated'&&preview&&!preview.invalidated&&linked(d)&&
                d.effect===preview.effect&&d.samples===preview.samples)preview.invalidated=true
        else invalid=true
        if(!invalid&&preview)return {effect:preview.effect,invalidated:preview.invalidated}
        break
      }
      case 'freedive/button-effect':{
        if(!preview)break
        const d=e.data
        if(!delivered||open||final||!linked(d)||!after||d.after!==after||
           d.after===d.before||d.after===click)invalid=true
        else final={effect:d.effect,after:d.after}
      }
    }
  }
  function seal(ok:boolean):Reconciliation|undefined{
    if(invalid)throw Error('audit-inconsistent')
    if(!preview)return
    const {rootCallId,click,before,effect:early,invalidated}=preview
    if(open||!allowed||(ok&&(!delivered||invalidated||final?.effect!==early)))throw Error('audit-inconsistent')
    return {rootCallId,click,before,early,outcome:ok?'matched':'withdrawn',
      ...(final?{final:final.effect,after:final.after}:{})}
  }
  return {observe,seal}
}
