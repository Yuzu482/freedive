import {MessageChannel,receiveMessageOnPort,type MessagePort} from 'node:worker_threads'
import type {Spool} from '../visual-ingress/spool.ts'

// Optional carrier for an immutable, independently retained upstream
// buffer. A slot number is never a pixel reference. A subscriber must
// actually receive the corresponding handle from the producer.
// Each physical page has one unacknowledged message per subscriber at
// most. A stalled reader cannot accumulate the rest of a recording.
const ISSUED=0,ACTIVE=1,ACCEPTED=2,STRIDE=4
type Bus={ledger:Int32Array;ports:[MessagePort,MessagePort]}
type Frame={page:number;ticket:number;bytes:Uint8Array}
type Side=0|1
type Source={depth:number;control:Int32Array;pixels:Uint8Array}

export function pipes(s:Spool){
  const ledger=new Int32Array(new SharedArrayBuffer(STRIDE*(s.depth+2)*4))
  const [[a,b],[c,d]]=[[new MessageChannel(),new MessageChannel()],[new MessageChannel(),new MessageChannel()]]
  const link=(x:MessagePort,y:MessagePort):Bus=>({ledger,ports:[x,y]})
  return {ledger,senders:[link(a.port1,b.port1),link(c.port1,d.port1)],
    readers:[link(a.port2,c.port2),link(b.port2,d.port2)]}
}

function check(bus:Bus,s:Source){
  if(!(bus.ledger.buffer instanceof SharedArrayBuffer)||bus.ledger.length!==STRIDE*(s.depth+2)||
     bus.ports.length!==2||bus.ports[0]===bus.ports[1])throw Error('Invalid lease channel')
  return s.pixels.length/s.depth
}
const valid=(bytes:Uint8Array,n:number)=>bytes instanceof Uint8Array&&bytes.byteLength===n&&
  bytes.buffer instanceof SharedArrayBuffer&&bytes.byteOffset===0&&bytes.buffer.byteLength===n
function position(page:number,s:Source){
  if(!Number.isSafeInteger(page)||page<0||page>=s.depth+2)throw Error('Invalid leased page')
  return page*STRIDE
}

// Only bind this to a source that guarantees byte stability for the
// lifetime of each received handle. A mutable source must use copying.
export function lender(bus:Bus,s:Source){
  const n=check(bus,s),{ledger,ports}=bus
  let sent=0,blocked=0,privateCopies=0,closed=false
  return {
    offer(page:number,bytes:Uint8Array){
      if(closed)throw Error('Closed lender')
      const k=position(page,s),last=Atomics.load(ledger,k+ISSUED)
      const pending=Atomics.load(ledger,k+ACCEPTED)!==last||Atomics.load(ledger,k+ACCEPTED+1)!==last
      if(pending||!valid(bytes,n)){
        Atomics.store(ledger,k+ACTIVE,0)
        if(pending)blocked++
        else privateCopies++
        return false
      }
      if(last===0x7fffffff)throw Error('Lease counter exhausted')
      const ticket=last+1
      Atomics.store(ledger,k+ISSUED,ticket)
      for(const port of ports)port.postMessage({page,ticket,bytes})
      Atomics.store(ledger,k+ACTIVE,ticket)
      sent++
      return true
    },
    stop(){
      closed=true
      for(const p of ports)p.close()
      return {sent,blocked,privateCopies}
    }
  }
}

type Endpoint={get:(page:number)=>Uint8Array|undefined}
const recipients=new WeakMap<Int32Array,Endpoint>()

// Reader instances on the same worker share a directory. They still
// copy the chosen immutable surface to private scratch and validate the
// logical generation again after that copy. No tape index or source
// callback is available in this adapter.
export function subscribe(bus:Bus,s:Source,side:Side){
  if(recipients.has(s.control)||!(side===0||side===1))throw Error('Duplicate subscriber')
  const n=check(bus,s),{ledger,ports}=bus
  const handles:Array<Frame|undefined>=Array(s.depth+2)
  let received=0,read=0,fallback=0,closed=false
  function accept(frame:Frame){
    const {page,ticket,bytes}=frame
    const k=position(page,s),ack=k+ACCEPTED+side
    if(closed||!valid(bytes,n)||ticket!==Atomics.load(ledger,k+ISSUED)||
       ticket!==Atomics.load(ledger,ack)+1)throw Error('Wrong buffer generation')
    handles[page]=frame
    Atomics.store(ledger,ack,ticket)
    received++
  }
  for(const p of ports)p.on('message',accept)
  function get(page:number){
    if(closed)throw Error('Closed subscriber')
    const k=position(page,s),ticket=Atomics.load(ledger,k+ACTIVE)
    if(!ticket){fallback++;return}
    if(handles[page]?.ticket!==ticket){
      // Publication may beat the asynchronous JS message listener.
      // The two port queues have bounded outstanding credits.
      for(const p of ports){
        for(let i=0;i<handles.length&&handles[page]?.ticket!==ticket;i++){
          const packet=receiveMessageOnPort(p)
          if(!packet)break
          accept(packet.message)
        }
      }
    }
    const entry=handles[page]
    if(entry?.ticket!==ticket){
      // A concurrent overwrite is rejected by the outer serial test.
      if(Atomics.load(ledger,k+ACTIVE)!==ticket)return
      throw Error('Published lease unavailable')
    }
    read++
    return entry.bytes
  }
  recipients.set(s.control,{get})
  return ()=>{
    closed=true
    recipients.delete(s.control)
    for(const p of ports){p.off('message',accept);p.close()}
    handles.fill(undefined)
    return {received,read,fallback}
  }
}
export function surface(s:Source,cells:Uint8Array[],page:number){
  const subscriber=recipients.get(s.control)
  if(!subscriber)throw Error('Unbound lease reader')
  return subscriber.get(page)??cells[page]
}
