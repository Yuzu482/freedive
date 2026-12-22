import type {SessionEvent} from '@deepseek-ai/dsh-session'
import type {ToolCallId} from '@deepseek-ai/dsh-llm/types'
import {confirmedButton,type ButtonEffect} from '../host/button-effect.js'
import {actions,readName} from '../host/light-commands.js'
import {localPress} from '../host/early-binding.js'
import type {ButtonPreview,Reconciliation} from './button-audit.js'

type Write={id:ToolCallId,local:boolean,ask?:string,approved?:boolean,closed?:boolean,ok?:boolean}
type Final={effect:ButtonEffect,after:ToolCallId}
type Preview=ButtonPreview & {samples:number}
type Proof={id:ToolCallId,root:ToolCallId}

// Only executor events from one explicitly ordered command enter this
// reducer. Neither an AX callback nor the top-level model reply is a seal.
export function buttonStepAudit(){
  let invalid=false,prepared=false,sent=false,confirmed=false,stopped=false
  let pin:ToolCallId|undefined,pre:Proof|undefined
  let first:Write|undefined,second:Write|undefined,after:ToolCallId|undefined,last:ToolCallId|undefined
  let preview:Preview|undefined,final:Final|undefined
  const live=()=>first?.approved===true&&!first.closed
  const claim=(id:ToolCallId,local:boolean):Write=>({id,local})
  function observe(e:SessionEvent):ButtonPreview|undefined{
    switch(e.type){
      case 'freedive/pinned-read':
        pin=e.data.status==='ok'&&e.data.readback===!!first?e.data.callId:undefined
        break
      case 'tool/ptc-dispatch-start':{
        const d=e.data
        if(d.name!==actions[0])break
        if(!pre||pre.root!==d.rootCallId||pre.id===d.subCallId||second)invalid=true
        else if(!first)first=claim(d.subCallId,false)
        else if(!first.ok||!after||prepared||stopped||preview?.invalidated||d.subCallId===first.id)invalid=true
        else second=claim(d.subCallId,false)
        break
      }
      case 'tool/ptc-dispatch':{
        const d=e.data
        if(d.name===readName){
          const id=!d.isError&&pin===d.subCallId?pin:undefined
          pin=undefined
          if(!first)pre=id?{id,root:d.rootCallId}:undefined
          else if(id){
            if(d.rootCallId!==pre?.root||!first.ok||id===pre.id||id===first.id)invalid=true
            else if(!after)after=id
            else if(second?.ok&&!second.local&&!last&&after!==id&&second.id!==id)last=id
            else invalid=true
          }
        }
        if(d.name===actions[0]){
          const item=second&&!second.local?second:first
          if(!item||d.rootCallId!==pre?.root||item.id!==d.subCallId||item.closed)invalid=true
          else{
            item.closed=true
            item.ok=!d.isError && item.approved===true
            if(!d.isError&&!item.ok)invalid=true
          }
        }
        break
      }
      case 'approval/asked':{
        const d=e.data,item=second??first
        if(!item||item.ask||item.closed||d.callId!==item.id||d.toolName!==(item.local?localPress:actions[0]))invalid=true
        else item.ask=d.id
        break
      }
      case 'approval/decided':{
        const item=second??first
        if(!item||!item.ask||item.ask!==e.data.id||item.closed||item.approved!==undefined)invalid=true
        else item.approved=e.data.outcome==='allowed-once'
        break
      }
      case 'freedive/button-preview':{
        const d=e.data
        if(!live()||!first||d.click!==first.id||!pre||d.before!==pre.id||d.rootCallId!==pre.root||
           (d.samples!==2&&d.samples!==3)||!confirmedButton(d.effect))invalid=true
        else if(!preview&&d.phase==='observed')preview={effect:d.effect,invalidated:false,samples:d.samples}
        else if(d.phase==='invalidated'&&preview&&!preview.invalidated&&d.effect===preview.effect&&d.samples===preview.samples)
          preview.invalidated=true
        else invalid=true
        if(!invalid&&preview)return {effect:preview.effect,invalidated:preview.invalidated}
        break
      }
      case 'freedive/button-step':{
        const d=e.data
        if(!live()||!preview||!first||d.click!==first.id||d.rootCallId!==pre?.root||stopped||
           !['linked-state','button-state'].includes(preview.effect))invalid=true
        else if(d.phase==='stopped')stopped=true
        else if(preview.invalidated)invalid=true
        else if(d.phase==='prepared'&&!prepared&&!second)prepared=true
        else if(d.phase==='dispatch'&&second?.local&&second.approved&&!second.closed&&!sent)sent=true
        else if(d.phase==='confirmed'&&sent&&!confirmed&&!second?.closed)confirmed=true
        else invalid=true
        break
      }
      case 'freedive/ax-start':{
        const d=e.data
        if(!live()||!prepared||stopped||!first||second||d.ownerCallId!==first.id||d.callId===first.id||
           d.rootCallId!==pre?.root||d.ordinal!==2||preview?.invalidated)invalid=true
        else second=claim(d.callId,true)
        break
      }
      case 'freedive/ax-end':{
        const d=e.data
        if(!live()||!second?.local||second.id!==d.callId||second.closed||d.rootCallId!==pre?.root||
           d.approved!==(second.approved===true)||d.confirmed!==confirmed||
           (d.ok&&(!sent||!confirmed||!d.entered||!d.approved)))invalid=true
        else{second.closed=true;second.ok=d.ok}
        break
      }
      case 'freedive/button-effect':{
        const d=e.data
        if(!first?.ok||!after||!pre||final||d.rootCallId!==pre.root||d.before!==pre.id||d.click!==first.id||
           d.after!==(last??after)||d.initial!==(last?after:undefined)||
           d.second!==(last?second?.id:undefined))invalid=true
        else final={effect:d.effect,after:d.after}
        break
      }
    }
  }
  function seal(ok:boolean):Reconciliation|undefined{
    if(invalid||first&&!first.closed||second&&!second.closed||
       ok&&(!first?.ok||!second?.ok||!final||stopped||preview?.invalidated||
         !['linked-state','button-state'].includes(final.effect)||
         (preview&&final.effect!==preview.effect)||
         (second.local?(!sent||!confirmed||!preview||!!last):!last)))throw Error('audit-inconsistent')
    if(!preview||!pre||!first)return
    return {rootCallId:pre.root,click:first.id,before:pre.id,early:preview.effect,
      outcome:ok?'matched':'withdrawn',...(final?{final:final.effect,after:final.after}:{})}
  }
  return {observe,seal}
}
