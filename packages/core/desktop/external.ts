import type {Kernel} from '@freedive/core'
import {windowTransport} from '#desktop-native'
import {bindCanvas,type CanvasKernelOptions,type CanvasPress} from './canvas.js'
import {connection} from './session.js'
import type {Box,VisualFrame,VisualTemplate} from './visual.js'
import {plain,requireDesktop,type Target} from './protocol.js'

declare const process: {platform:string,hrtime:{bigint:()=>bigint}}

export type ExternalCanvasOptions = Omit<CanvasKernelOptions,'mode'|'capture'|'press'|'epoch'|'clock'> & Readonly<{
  /** Allow bounded changes away from the target and its independent indicator.
   * Disabled by default. Requires a matching helper with review support. */
  motion?:boolean
  /** Learn a bounded background allowance from the two initial samples.
   * Requires motion review and both trusted references. Off by default. */
  adaptive?:boolean
  /** Parallel read-only window and AX guards for calibrated adaptive
   * captures. 'paced' gives a slower AX pipe a bounded head start.
   * 'balanced' also budgets time for the post-capture AX check.
   * 'paired' shares the initial boundary, then uses the third frame's
   * window post-check for review preflight. 'overlap' also lets the helper
   * reserve frame four during AX validation. Requires matching macOS helpers. */
  staged?:boolean|'paced'|'balanced'|'paired'|'overlap'
  /** For reproducible, large redraws only. Two trusted, complete captures,
   * exact by default. Requires motion review, scales:[1] and both faces. */
  referenceFrames?:Readonly<{before:VisualTemplate,after:VisualTemplate}>
  /** Optional alternate face for a toggle. An independent indicator is still required. */
  buttonAfter?:VisualTemplate
  /** Absolute path to the matching, trusted FreediveWindow executable. */
  executable:string
  bundle:string
  /** Pin a known CGWindowID or resolve one unique window of the exact child. */
  number?:number
  /** Dispatch is restricted to a disposable direct child of this host. */
  disposable:true
} & ({scope:'offscreen-child'} | {scope:'isolated-front',dedicatedDesktop:true})>

type Pipe=ReturnType<typeof windowTransport>
type Reply=Record<string,unknown>
type Source={open:()=>Pipe,clock:()=>number}
const idNumber=(n:unknown):n is number=>typeof n==='number' && Number.isInteger(n) && n>0 && n<0xffffffff
const dimension=(n:unknown):n is number=>idNumber(n) && n<=16384

/** macOS only, explicit opt-in. Never attaches to an existing user app.
 * A process-directed event cannot guarantee window delivery. Use an isolated
 * disposable desktop for a foreground target, even for a harmless action. */
export function createExternalCanvasKernel(options:ExternalCanvasOptions):Kernel {
  const {executable,session}=options
  requireDesktop(process.platform==='darwin' && connection(session).native &&
    plain(executable,4096) && executable.startsWith('/'),'invalid')
  return externalBinding(options,{open:()=>windowTransport(executable),
    clock:()=>Number(process.hrtime.bigint())/1e6})
}

// Private test seam, omitted from the public package exports. The public API
// always uses a native AX session, monotonic uptime and a separate private pipe.
export function externalBinding(options:ExternalCanvasOptions,source:Source):Kernel {
  const {session,window,scope,bundle,number=0,authorize,approvalLanguage}=options
  const {motion=false,adaptive=false}=options
  const {staged:policy=false}=options
  const overlap=policy==='overlap', paired=policy==='paired' || overlap
  const paced=policy==='paced', balanced=policy==='balanced' || paired
  const staged=policy===true || paced || balanced
  requireDesktop((typeof policy==='boolean' || paced || balanced) && (!staged || adaptive===true) &&
    typeof adaptive==='boolean' && (!adaptive || motion===true) &&
    typeof motion==='boolean' && options.disposable===true && (scope==='offscreen-child' ||
    scope==='isolated-front' && options.dedicatedDesktop===true) &&
    typeof bundle==='string' && /^[a-zA-Z0-9-]+(?:\.[a-zA-Z0-9-]+)+$/.test(bundle) && bundle.length<=255 &&
    (options.number===undefined || idNumber(number)) &&
    !['capture','press','epoch','clock','channel','transport','mode'].some(k=>k in options),'invalid')
  const link=connection(session)
  const epoch=crypto.randomUUID()
  let pipe:Pipe|undefined, closed:Promise<void>|undefined
  let n=0, assigned=0, width=0, height=0, seq=0, stamp=''
  let expiry:{reason:string,phase:string}|undefined
  let postStage:'review'|'press'|undefined
  let owner:Target|undefined
  const active=(signal:AbortSignal)=>{
    requireDesktop(!closed && !signal.aborted && owner && authorize(owner)===true &&
      !signal.aborted && !closed,'stale')
  }
  function close() {
    return closed??=pipe?.close().catch(()=>{})??Promise.resolve()
  }
  async function call(signal:AbortSignal,body:Record<string,unknown>,keys:string[],beforeRequest?:()=>void):Promise<Reply> {
    active(signal)
    const limit=AbortSignal.any([signal,AbortSignal.timeout(link.timeout)])
    const message=Object.freeze({...body,n:++n})
    if (paired && (body.op==='review' || body.op==='press')) postStage=body.op
    beforeRequest?.()
    const r=await (pipe??=source.open()).request(message,limit) as Reply
    active(limit)
    if (paired && seq>=4 && r?.ok===false && r.n===message.n && r.error==='expired' &&
        Object.keys(r).length===5 && typeof r.reason==='string' && typeof r.phase==='string' &&
        ['prime-clock','prime-idle','prime-age','invalid-pts','cached-pts','future-pts',
         'sample-age','frame-clock','frame-age'].includes(r.reason) &&
        ['prime-end','take','request','sample','pts','copy','before-check','after-check',
         'permission','release'].includes(r.phase)) {
      expiry={reason:r.reason,phase:r.phase}
    }
    requireDesktop(r && r.ok===true && r.n===message.n &&
      Object.keys(r).length===keys.length+2 && keys.every(k=>Object.hasOwn(r,k)))
    return r
  }

  function readFrame(r:Reply):VisualFrame {
    requireDesktop(r.seq===seq+1 && typeof r.at==='string' && /^[1-9]\d{0,19}$/.test(r.at))
    const pixels=r.pixels
    requireDesktop(pixels instanceof Uint8Array && pixels.byteLength===width*height*4)
    stamp=r.at
    return {pid:session.pid,window,epoch,seq:++seq,atMs:Number(stamp)/1e6,width,height,
      format:'bgra8',pixels}
  }

  // Stage headers can only reserve one read. No pixels, action coordinates
  // or permissions can be supplied by a header. Bind the payload to the
  // exact nanosecond string, even when two times round to the same JS number.
  let sealed:string|undefined
  // An early header is not a delivered frame. In particular seq and stamp
  // still identify the approved third frame when the writer asks for review.
  let reserved=false
  let held:{third:string,at:string,start:number,received:number}|undefined
  function currentHeader() {
    if (!held || seq!==3 || held.third!==stamp) return false
    const now=source.clock()
    return now>=held.received && now-Number(held.at)/1e6<=60 && now-Number(stamp)/1e6<=120
  }
  const reservation=overlap ? {
    async prefetch(signal:AbortSignal,fresh:()=>boolean) {
      requireDesktop(assigned && seq===3 && !sealed && !reserved,'stale')
      reserved=true
      const third=stamp
      let start=NaN
      const r=await call(signal,{op:'prefetch'},['seq','at'],()=>{
        requireDesktop(fresh() && !signal.aborted,'stale')
        start=source.clock()
        requireDesktop(start>=Number(third)/1e6 && start-Number(third)/1e6<=120,'stale')
      })
      const received=source.clock()
      requireDesktop(seq===3 && stamp===third && r.seq===4 && typeof r.at==='string' &&
        /^[1-9]\d{0,19}$/.test(r.at) && BigInt(r.at)>BigInt(third) &&
        BigInt(r.at)-BigInt(third)<=120000000n && Number(r.at)/1e6>=start &&
        Number(r.at)/1e6<=received && received-Number(r.at)/1e6<=60 &&
        received-Number(third)/1e6<=120 && !signal.aborted && !closed,'stale')
      held={third,at:r.at,start,received}
    },
    current:currentHeader,
  } : undefined
  const stages=staged ? {
    paced,balanced,paired,overlap:reservation,
    get expiry() {return expiry},
    get postStage() {return postStage},
    async prime(signal:AbortSignal) {
      requireDesktop(assigned && !sealed,'stale')
      const r=await call(signal,{op:'prime'},['seq'])
      requireDesktop(r.seq===seq+1,'stale')
    },
    async snap(signal:AbortSignal) {
      requireDesktop(assigned && !sealed && seq!==3,'stale')
      const r=await call(signal,{op:'snap'},['seq','at'])
      requireDesktop(r.seq===seq+1 && typeof r.at==='string' && /^[1-9]\d{0,19}$/.test(r.at) &&
        (!stamp || BigInt(r.at)>BigInt(stamp)),'stale')
      // A long uptime can round away a one-nanosecond overrun in atMs.
      if (paired && seq===1) requireDesktop(BigInt(r.at)-BigInt(stamp)<=120000000n,'stale')
      sealed=r.at
      return {seq:seq+1,atMs:Number(sealed)/1e6}
    },
  } : undefined
  const front=scope==='isolated-front'
  const channel={
    close,foreground:front,motion,adaptive,stages,
    async prepare(target:Target,signal:AbortSignal) {
      owner??=target
      requireDesktop(owner===target,'stale')
      if (!assigned) {
        const r=await call(signal,{op:'bind',pid:target.pid,number,title:target.title,
          bundle,window,epoch,scope,disposable:true,dedicatedDesktop:front,
          ...(motion?{motion}:{}),...(adaptive?{adaptive}:{}),...(staged?{staged}:{}),...(paired?{paired}:{}),
          ...(overlap?{overlap}:{})},['number','width','height'])
        requireDesktop(idNumber(r.number) && (!number || number===r.number) &&
          dimension(r.width) && dimension(r.height) && r.width*r.height<=4096*2160)
        assigned=r.number
        width=r.width
        height=r.height
      }
      return {width,height}
    },
    async warm(signal:AbortSignal) {
      await call(signal,{op:'warm'},[])
    },
    describe() {
      return approvalLanguage==='zh'
        ? (front ? '专用桌面前台' : '屏幕外')+'隔离子进程 '+bundle+' · 窗口 #'+assigned+' · 进程投递，需画面确认 · '
        : (front ? 'Dedicated foreground' : 'Offscreen')+' disposable child '+bundle+' · window #'+assigned+' · process post, visual confirmation required · '
    },
    async arm(id:string,box:Box,marker:Box,signal:AbortSignal) {
      requireDesktop(assigned && seq===2,'stale')
      const x=box.x+box.width/2, y=box.y+box.height/2
      await call(signal,{op:'arm',id,x,y,...(motion?{box,marker}:{})},[])
    },
    async post(c:CanvasPress,signal:AbortSignal,review:(frame:VisualFrame)=>boolean) {
      const {id,x,y}=c
      requireDesktop(assigned && c.window===window && c.pid===session.pid && c.epoch===epoch &&
        c.width===width && c.height===height && c.seq===3 && c.seq===seq &&
        c.atMs===Number(stamp)/1e6,'stale')
      if (motion) {
        const header=held
        const start=header?.start ?? source.clock()
        const reply=await call(signal,{op:'review',id,x,y,seq,at:stamp},['seq','at','pixels'],overlap ? ()=>{
          requireDesktop(header && header===held && currentHeader(),'stale')
          held=undefined
        } : undefined)
        requireDesktop(!overlap || reply.at===header?.at,'stale')
        const last=readFrame(reply)
        requireDesktop(last.atMs>=start && last.atMs>c.atMs && review(last),'stale')
        active(signal)
        const end=source.clock()
        requireDesktop(end>=last.atMs && end-last.atMs<=60 && end-c.atMs<=120,'stale')
      }
      const r=await call(signal,{op:'press',id,x,y,seq,at:stamp},['id','seq','posted'])
      requireDesktop(r.id===id && r.seq===seq && r.posted===true)
      postStage=undefined
    },
  }
  return bindCanvas({...options,mode:'external',epoch,clock:source.clock,channel,
    async capture(target,signal) {
      requireDesktop(assigned && owner===target && (!staged || sealed),'stale')
      const stamp=sealed
      sealed=undefined
      const r=await call(signal,{op:'frame'},['seq','at','pixels'])
      requireDesktop(!staged || r.at===stamp,'stale')
      return readFrame(r)
    },
  })
}
