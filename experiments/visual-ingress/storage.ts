import {identity,MAX_FRAMES,type Domain} from '../visual-evidence/inbox.ts'

// A separate single-writer, bounded BGRA store. Serial numbers belong to
// the store, not to the display. They never fill gaps in the source clock.
// A negative generation means a cell is in flight, a positive one is final.
// No waiting for readers, per-frame pixel allocation or classification.
const FIELDS=7
const FIRST_CELL=3

export function spool(d:Domain,depth=MAX_FRAMES){
  const domain=identity(d,d.epoch)
  if(!Number.isSafeInteger(depth)||depth<2||depth>MAX_FRAMES)throw RangeError('Invalid spool depth')
  const bytes=d.width*d.height*4
  return {domain,depth,control:new Int32Array(new SharedArrayBuffer((FIRST_CELL+depth)*4)),
    meta:new Float64Array(new SharedArrayBuffer(depth*FIELDS*8)),
    pixels:new Uint8Array(new SharedArrayBuffer(depth*bytes))}
}
export type Spool=ReturnType<typeof spool>
export function validate(s:Spool){
  const {domain:d,depth,control,meta,pixels}=s
  const domain=identity(d,d.epoch)
  if(!Number.isInteger(depth)||depth<2||depth>MAX_FRAMES||
    !(control instanceof Int32Array)||control.length!==FIRST_CELL+depth||
    !(meta instanceof Float64Array)||meta.length!==depth*FIELDS||
    !(pixels instanceof Uint8Array)||pixels.byteLength!==d.width*d.height*4*depth||
    new Set([control.buffer,meta.buffer,pixels.buffer]).size!==3||
    ![control,meta,pixels].every(v=>v.buffer instanceof SharedArrayBuffer))
    throw Error('Invalid shared frame store')
  return Object.freeze({...s,domain})
}
