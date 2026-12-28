import {createKernel, type InteractionPort, type Kernel, type Operation, type ViewRef} from '@freedive/core'
import {canvasPixels,referencePixels,type CanvasPatterns} from './canvas-pixels.js'
import {connection} from './session.js'
import {plain, requireDesktop, type Snapshot, type Target} from './protocol.js'
import {name} from './effects.js'
import {reusableLabel} from './task.js'
import {validPlane, type Box, type VisualFrame, type VisualTemplate} from './visual.js'
import type {DesktopHostOptions} from './index.js'

/** Only passed to the trusted adapter. Coordinates are in local frame pixels,
 * never screen coordinates. Ignore any other commands or coordinate sources. */
export type CanvasPress = Readonly<{
  id:string, pid:number, window:string, epoch:string, seq:number, atMs:number,
  width:number, height:number, x:number, y:number
}>
export type CanvasReceipt = Readonly<{id:string, seq:number, delivered:true}>
type ReadStage='preflight'|'snap'|'frame'|'pixels'|'validation'|'freshness'
type EffectFailure=Readonly<{at:'dispatch',stage:'review'|'press'}>|Readonly<{
  at:'receipt'|'verification'|'confirmation'
  stage:ReadStage
  reason?:string
  phase?:string
}>
export type CanvasEffectReport = Readonly<{
  action:'canvasPress', verdict:'success'|'ineffective'|'unknown', reads:number
  /** Paired mode only. Never a receipt, retry instruction or raw OS error. */
  failure?:EffectFailure
}>
export type CanvasKernelOptions = CanvasPatterns &
  Pick<DesktopHostOptions,'session'|'window'|'authorize'|'approve'|'audit'|'invalidated'|'timeoutMs'|'approvalLanguage'> &
  Readonly<{
    mode:'host'
    /** Exact instruction for this one binding. A different goal requires a new host decision. */
    goal:string
    epoch:string
    clock?:()=>number
    capture:(target:Target, signal:AbortSignal)=>Promise<VisualFrame>
    /** A window-owned, one-shot receiver. Recheck the frame and the grant
     * at delivery. Never forward to a PID, the system pointer or the keyboard. */
    press:(command:CanvasPress, signal:AbortSignal)=>Promise<CanvasReceipt>
    onEffect?:(report:CanvasEffectReport)=>void
  }>

// Internal window adapter. A process-directed post has no delivery receipt.
// It must supply an additional independent observation before readback.
export type ExternalChannel = {
  readonly foreground:boolean
  readonly motion:boolean
  readonly adaptive:boolean
  readonly stages?:{
    readonly paced:boolean
    readonly balanced:boolean
    readonly paired:boolean
    readonly expiry?:Readonly<{reason:string,phase:string}>
    readonly postStage?:'review'|'press'
    prime(signal:AbortSignal):Promise<void>
    snap(signal:AbortSignal):Promise<{seq:number,atMs:number}>
    readonly overlap?:{
      prefetch(signal:AbortSignal,fresh:()=>boolean):Promise<void>
      current():boolean
    }
  }
  prepare(target:Target,signal:AbortSignal):Promise<{width:number,height:number}>
  warm(signal:AbortSignal):Promise<void>
  describe():string
  arm(id:string,box:Box,marker:Box,signal:AbortSignal):Promise<void>
  post(command:CanvasPress,signal:AbortSignal,review:(frame:VisualFrame)=>boolean):Promise<void>
  close():Promise<void>
}
type ExternalBinding = Omit<CanvasKernelOptions,'mode'|'press'> & {mode:'external',channel:ExternalChannel,
  buttonAfter?:VisualTemplate,referenceFrames?:Readonly<{before:VisualTemplate,after:VisualTemplate}>}

type Guard = NonNullable<Snapshot['canvas']>
type Observation = {snapshot:Snapshot,observedAt:number}
type Sample = {
  seq:number, atMs:number, width:number, height:number, box:Box, marker:Box,
  revision:number, state:'before'|'after', observedAt:number
  next?:Observation
  reviewPrime?:Promise<boolean>
}

const budget = 120
const delays = [0,35,85,150,200]

// Only delay the *start* of the read-only window check. The native 60 ms
// proof begins to age as soon as that check finishes. The driver stamps
// its own observation independently. Neither clock can be restarted here.
const maxLead = 30
async function headStart(read:Promise<unknown>,ms:number,signal:AbortSignal) {
  const stop=new AbortController()
  try {
    await Promise.race([read,wait(ms,AbortSignal.any([signal,stop.signal]))])
  } finally {
    stop.abort()
  }
}

function fit(width:number,height:number,guard:Guard) {
  const sx = width/guard.width, sy = height/guard.height
  return Math.min(sx,sy)>=1 && Math.max(sx,sy)<=4 &&
    Math.abs(sx-sy)<=.5/guard.width+.5/guard.height
}

function wait(ms:number,signal:AbortSignal) {
  return new Promise<void>((resolve,reject)=>{
    signal.throwIfAborted()
    const abort=()=>{clearTimeout(timer);reject(signal.reason)}
    const timer=setTimeout(()=>{signal.removeEventListener('abort',abort);resolve()},ms)
    signal.addEventListener('abort',abort,{once:true})
  })
}

/** A single host-declared, reversible canvas change. The shared kernel still
 * owns all approvals, cancellation, counts and the final confirmation. No
 * agent can turn an observation or a pair of numbers into a device command. */
export function createCanvasKernel(input:CanvasKernelOptions):Kernel {
  requireDesktop(input?.mode==='host','invalid')
  return bindCanvas(input)
}

export function bindCanvas(input:CanvasKernelOptions|ExternalBinding):Kernel {
  const peer=input.mode==='external' ? input.channel : undefined
  const press=input.mode==='host' ? input.press : undefined
  const {goal,session,window,authorize,epoch,invalidated,capture,approve,audit,onEffect,
    clock=()=>performance.now(),timeoutMs,approvalLanguage}=input
  requireDesktop(plain(goal,4096) && goal.trim() &&
    (timeoutMs===undefined || Number.isSafeInteger(timeoutMs) && timeoutMs>=1 && timeoutMs<=1800000) &&
    typeof capture==='function' && (!!peer || typeof press==='function') &&
    typeof clock==='function' && typeof authorize==='function' && typeof approve==='function' &&
    typeof audit==='function' && (onEffect===undefined || typeof onEffect==='function') &&
    (invalidated===undefined || invalidated instanceof AbortSignal) &&
    (approvalLanguage===undefined || approvalLanguage==='en' || approvalLanguage==='zh') &&
    plain(epoch,128) && epoch.trim() && !('model' in input || 'planner' in input || 'actions' in input ||
      'x' in input || 'y' in input || 'point' in input),'invalid')
  const labels=[input.button?.label,input.before?.label,input.after?.label]
  requireDesktop(labels.every(v=>plain(v,96) && reusableLabel(v)) && new Set(labels.map(name)).size===3,'invalid')
  const [label,from,to]=labels
  const link=connection(session)
  requireDesktop(!link.uncertain,'unverified')
  const reference=input.mode==='external' ? input.referenceFrames : undefined
  const toggle=input.mode==='external' ? input.buttonAfter : undefined
  requireDesktop(reference===undefined ? !peer?.adaptive : peer?.motion===true,'invalid')
  const pixels=reference===undefined ? canvasPixels(input,toggle,peer?.motion) :
    referencePixels(input,toggle,reference,peer?.adaptive)
  const target=link.bind(session,window)
  const scope=crypto.randomUUID()
  const retired=new AbortController()
  const lifetime=AbortSignal.any([link.revoked.signal,retired.signal,...(invalidated?[invalidated]:[])])
  let pinned:Guard|undefined, view:ViewRef|undefined, offeredSample:Sample|undefined
  let prepared=false
  let lead=0, redrawLead=0, approvalAdvance=0
  let lastSeq=-1, lastAt=-1, lastClock=-1, lastRevision=0, reads=0
  let lease:{operation:Operation,sample:Sample}|undefined
  let sentRun:string|undefined
  let sent=false, verified=false, finishing=false, offered=false, ineffective=false
  let failure:EffectFailure|undefined
  let sawEffect=false

  function live() {
    if (lifetime.aborted) return false
    try {return authorize(target)===true && !lifetime.aborted}
    catch {return false}
  }
  function now() {
    const n=clock()
    if (!Number.isFinite(n) || n<0 || n<lastClock) return NaN
    return lastClock=n
  }
  function current(ref:ViewRef) {
    if (!view || view.revision!==ref.revision || view.step!==ref.step ||
        view.runId!==ref.runId || ref.scope!==scope || !live()) return false
    if (sent && ref.step>1 && !finishing) return false
    if (!lease || sent) return true
    const {atMs,observedAt}=lease.sample
    return now()-atMs<=budget && live() && performance.now()-observedAt<=budget && !lifetime.aborted
  }

  // A frame provider is trusted to capture the requested window only. It
  // cannot mint window guards, action approvals or application results.
  async function sample(phase:'before'|'after', signal:AbortSignal, first?:Sample):Promise<Sample|undefined> {
    const early=lastSeq===2 && phase==='before' && peer?.stages?.overlap ? new AbortController() : undefined
    const active=()=>!signal.aborted && !early?.signal.aborted && live() && !signal.aborted
    if (!active()) return
    let stage:ReadStage='preflight'
    let complete=false
    try {
      const until=peer ? AbortSignal.any(early ? [signal,lifetime,early.signal] : [signal,lifetime]) : signal
      const stages=prepared && peer?.stages
      // Independently bracket each capture on both pipes. A prime does
      // not capture. No snap is sent until both current guards are valid.
      // Keep the original AX arrival time even if the window preflight
      // finishes later. Joining the pipes must never extend a lease.
      const started=performance.now()
      // One complete scan *after* image 1 supplies both its closing guard
      // and the opening guard for image 2. Neither may cross an approval.
      const paired=!!stages && stages.paired
      const boundary=paired && first ? first.next : undefined
      if (paired && first && (!boundary || boundary.snapshot.revision!==first.revision+1 ||
          boundary.observedAt<first.observedAt || boundary.observedAt-first.observedAt>budget ||
          started-boundary.observedAt>budget)) return
      const read=boundary ? Promise.resolve(boundary) : link.read(target,active,false,{canvas:true})
        .then(snapshot=>({snapshot,observedAt:performance.now()}))
      // A click can trigger a long first redraw even when the warm scan
      // was cheap. Race the read against the cap, never sleep past a reply.
      const balanced=stages && stages.balanced
      const redraw=phase==='after' && reads===1
      const ahead=boundary ? 0 : redraw && stages ? (stages.paced ? maxLead : redrawLead) :
        paired && lastSeq===2 && phase==='before' ? lead-approvalAdvance : lead
      if (stages && ahead) {
        await headStart(read,ahead,until)
        if (!active()) return
      }
      const primeStart=balanced ? performance.now() : 0
      const [{snapshot,observedAt},primedAt]=await Promise.all([
        read, stages && stages.prime(until).then(()=>performance.now()),
      ])
      if (stages && stages.paced && typeof primedAt==='number') {
        // Correct half of the completion skew. Don't train the next pair
        // on the one-off allowance for a post-click redraw.
        const offset=Math.min(lead,observedAt-started)+(observedAt-primedAt)/2
        lead=offset<4 ? 0 : Math.min(maxLead,Math.round(offset))
      }
      const guard=snapshot.canvas
      if (!guard || snapshot.panel || snapshot.controls.length || !active()) return
      if (pinned && (guard.ref!==pinned.ref || guard.width!==pinned.width ||
          guard.height!==pinned.height || guard.foreground!==pinned.foreground)) return
      if (peer && peer.foreground!==guard.foreground) return
      if (peer && !prepared) {
        // Resolve metadata first. Re-read the exact AX guard after binding
        // and again after warming before accepting any decision frames.
        if (!pinned) {
          pinned=guard
          const size=await peer.prepare(target,until)
          if (size.width!==guard.width || size.height!==guard.height) return
        } else {
          if (peer.stages?.paced || peer.stages?.balanced) {
            // Only the hot scan after bind is representative. Small reads
            // stay fully concurrent. Ignore cold start and discarded pixels.
            const hot=observedAt-started
            lead=hot<20 ? 0 : Math.min(maxLead,Math.floor(hot/2))
            // Before we have a measured pair, reserve a 60 ms capture
            // and one hot AX scan. Spend at most half the rest on skew.
            if (peer.stages.balanced)
              lead=Math.min(lead,Math.max(0,Math.floor((budget-60-hot)/2)))
          }
          await peer.warm(until)
          prepared=true
        }
        return sample(phase,signal)
      }
      pinned??=guard
      const requestedAt=now()
      if (!Number.isFinite(requestedAt) || !active() || performance.now()-observedAt>budget) return
      // Each scan can be fresh by itself but too far from the first scan.
      // Stop before another capture if even the earliest legal PTS is late.
      if (balanced && first && (observedAt-first.observedAt>budget || requestedAt-first.atMs>budget)) return
      const fresh=(atMs:number)=>!signal.aborted && !lifetime.aborted && now()-atMs<=budget &&
        lastClock>=atMs && performance.now()-observedAt<=budget
      const validTime=(seq:number,atMs:number)=>Number.isSafeInteger(seq) && seq>=0 &&
        (lastSeq<0 || seq===lastSeq+1) && Number.isFinite(atMs) && atMs>=requestedAt &&
        atMs>lastAt && fresh(atMs)
      type Region={box:Box,marker:Box,width:number,height:number}
      const check=(r:Region,atMs:number,advance=false)=>link.send({
        op:'validateCanvas',window,ref:guard.ref,revision:snapshot.revision,
        frameWidth:r.width,frameHeight:r.height,box:r.box,resultBox:r.marker,
        ...(advance ? {nextCanvas:true as const} : {}),
      },()=>active() && fresh(atMs) && active())

      const match=async(ticket?:{seq:number,atMs:number})=>{
        stage='frame'
        const frame=await capture(target,until)
        if (!active()) return
        const {pid,window:win,epoch:source,seq,atMs,format,discontinuity,width,height}=frame
        if (pid!==target.pid || win!==window || source!==epoch || format!=='bgra8' ||
            discontinuity!==undefined && discontinuity!==false ||
            !validTime(seq,atMs) || !fit(width,height,guard) || !active()) return
        const plane={width,height,pixels:frame.pixels}
        if (!validPlane(plane,16384) || !active()) return
        // Start only the fourth permission probe. The adapter has already
        // compared the exact native stamps. The image and AX checks remain
        // independent, and no capture is requested until a full pixel match.
        let probe:Promise<void>|undefined
        if (early && stages && stages.overlap && seq===3) {
          const proof=pixels.projection
          if (!ticket || seq!==ticket.seq || atMs!==ticket.atMs || !proof ||
              width!==proof.width || height!==proof.height || !fresh(atMs) || !active()) return
          probe=stages.prime(until)
          // A bad image can return immediately and leave no consumer.
          void probe.catch(()=>early.abort())
        }
        stage='pixels'
        const hit=pixels.observe(plane,phase,()=>fresh(atMs))
        if (!hit || !active() || !fresh(atMs)) return
        // The preflight owns no pixels or grant. In paired mode it can
        // finish independently of the third AX check. Observe rejection
        // immediately, even if AX fails and nobody consumes this sample.
        if (stages && seq===3 && phase==='before') {
          let prime=probe??stages.prime(until)
          const overlap=stages.overlap
          if (overlap && early) {
            // Only reserve an image in the helper. Neither a new AX guard
            // nor a review or write can be produced by this promise.
            prime=prime.then(()=>overlap.prefetch(until,()=>active() && fresh(atMs)))
          }
          if (paired) return {...hit,seq,atMs,width,height,revision:snapshot.revision,observedAt,
            reviewPrime:prime.then(()=>true,()=>false)}
          await prime
        }
        return {...hit,seq,atMs,width,height,revision:snapshot.revision,observedAt}
      }

      let hit:Sample|undefined, valid:Record<string,unknown>, next:Observation|undefined
      if (stages) {
        if (!pixels.projection || !fit(pixels.projection.width,pixels.projection.height,guard)) return
        const proof=pixels.projection
        stage='snap'
        const ticket=await stages.snap(until)
        if (!active() || !validTime(ticket.seq,ticket.atMs)) return
        if (balanced && first && ticket.atMs-first.atMs>budget) return
        // The source has already captured the image. No pre-capture AX
        // result can count as the post-check, even on a confirmation read.
        // The AX connection is serialized by a promise queue. Give that
        // queue one microtask to start, without waiting for the scan.
        const advance=paired && ticket.seq===1 && lastSeq<0 && phase==='before' && !first && !sent
        const pending=advance ? check(proof,ticket.atMs,true).then(result=>{
          next=link.advanceCanvas(result,snapshot.revision)
          return result
        }) : early ? check(proof,ticket.atMs).then(result=>{
          // A negative reply can precede the window reply or interrupt an
          // outstanding read. It must never start a subsequent capture.
          if (result.valid!==true || Object.keys(result).length!==3) early.abort()
          return result
        }) : balanced ? check(proof,ticket.atMs) : undefined
        const pair=await Promise.all([
          pending ? Promise.resolve().then(()=>active() && fresh(ticket.atMs) ? match(ticket) : undefined) : match(ticket),
          pending ?? check(proof,ticket.atMs),
        ])
        hit=pair[0]
        valid=pair[1]
        if (!hit || hit.seq!==ticket.seq || hit.atMs!==ticket.atMs ||
            hit.width!==proof.width || hit.height!==proof.height ||
            hit.box!==proof.box || hit.marker!==proof.marker) return
      } else {
        hit=await match()
        if (!hit) return
        valid=await check(hit,hit.atMs)
      }
      stage='validation'
      if (valid.valid!==true || Object.keys(valid).length!==(next ? 4 : 3)) return
      stage='freshness'
      if (!active() || !fresh(hit.atMs) || !active()) return
      if (next) {
        const g=next.snapshot.canvas
        if (!g || g.ref!==guard.ref || g.width!==guard.width || g.height!==guard.height ||
            g.foreground!==guard.foreground) return
        hit.next=next
      }
      if (balanced && typeof primedAt==='number' && !redraw && !boundary) {
        // Learn only from complete samples on this binding. Source-relative
        // elapsed time and SDK-relative durations have different origins.
        const skew=observedAt-primedAt
        const windowLeft=Math.min(60,budget-(primedAt-primeStart))-
          Math.max(0,skew)-(hit.atMs-requestedAt)
        const axLeft=budget-(performance.now()-observedAt)
        // Correct half the arrival gap, or more when the earlier proof
        // has little time left. Use the actual lead if a reply beat the timer.
        const room=Math.max(0,skew>0 ? windowLeft : axLeft)
        const actual=Math.min(maxLead,primeStart-started,observedAt-started)
        const next=actual+skew-Math.sign(skew)*Math.min(Math.abs(skew),room)/2
        lead=next<4 ? 0 : Math.min(maxLead,Math.round(next))
        // The first sample measures both pipes without a shared boundary.
        // Only the third must also survive release and dispatch journaling.
        // Spend at most a quarter of measured window slack starting that
        // preflight earlier. Never defer an AX read or extend either clock.
        if (paired && hit.seq===1)
          approvalAdvance=Math.min(lead,Math.floor(Math.max(0,windowLeft)/4))
        // Only the first read after posting can have a larger head start.
        // Race the AX reply, keep a quarter of the measured spare, and
        // never spend any of the observation's lifetime waiting for a timer.
        redrawLead=paired ? Math.min(60,lead+Math.floor(Math.max(0,axLeft)*.75)) :
          Math.min(maxLead,lead+Math.floor(Math.max(0,axLeft)/2))
      }
      lastSeq=hit.seq
      lastAt=hit.atMs
      lastRevision=hit.revision
      complete=true
      return hit
    } catch { return }
    finally {
      if (!complete) early?.abort()
      if (!complete && phase==='after' && peer?.stages?.paired && (!signal.aborted || link.failure)) {
        // Preserve the stage of the first failed sample, independently of
        // the application outcome. Never retry an ambiguous observation.
        failure??=Object.freeze({
          at:verified?'confirmation':sawEffect?'verification':'receipt',
          stage:link.failure && stage!=='preflight' ? 'validation' : stage,...peer.stages.expiry,
        })
      }
    }
  }

  function detail(s:Sample) {
    const {x,y,width,height}=s.box
    const identity='PID '+target.pid+' · '+JSON.stringify(target.title)+' ['+window+'] · '
    const proof=' → '+JSON.stringify(from)+' → '+JSON.stringify(to)
    const point=' ('+(x+width/2)+', '+(y+height/2)+') / '+s.width+'×'+s.height+' px'
    return identity+(peer?.describe()??'')+(approvalLanguage==='zh'
      ? '画布 '+JSON.stringify(label)+point+proof+' · 仅在此窗口单击一次'
      : 'Canvas '+JSON.stringify(label)+point+proof+' · one local click')+
      (peer?.adaptive ? approvalLanguage==='zh' ? ' · 双参考画面，自适应背景复核' : ' · paired references, adaptive background checks'
        : reference ? approvalLanguage==='zh' ? ' · 精确核对预先声明的两张完整窗口画面' : ' · exact full-window references'
        : peer?.motion ? approvalLanguage==='zh' ? ' · 允许有限的背景变化' : ' · bounded background changes' : '')
  }

  const port:InteractionPort<Sample>={
    current,
    async observe(step,instruction,signal) {
      let found:Sample|undefined
      if (instruction===goal && !sent && !offered && !link.uncertain) {
        const a=await sample('before',signal)
        const b=a && await sample('before',signal,a)
        // Measure spacing between captures. The second native check has its
        // own deadline and must not be counted as time between source frames.
        if (a && b && b.atMs-a.atMs<=budget && b.observedAt-a.observedAt<=budget) found=b
      } else if (sent && verified) {
        const final=await sample('after',signal)
        finishing=final?.state==='after'
      }
      offeredSample=found
      offered=!!found
      view={...step,scope,revision:lastRevision}
      return {...view,invalidated:lifetime,candidates:found ?
        [{key:'canvas',label:'Canvas '+label,detail:detail(found)}] : []}
    },
    async revalidate(operation,signal) {
      if (!current(operation) || sent || !offered || link.uncertain || signal.aborted) return false
      if (peer) {
        if (!offeredSample) return false
        const b=offeredSample.box
        try {
          await peer.arm(operation.id,b,offeredSample.marker,AbortSignal.any([signal,lifetime]))
        } catch {return false}
        if (signal.aborted || !current(operation)) return false
      }
      const s=await sample('before',signal)
      if (!s || !current(operation) || signal.aborted) return false
      lease={operation,sample:s}
      return current(operation) && !signal.aborted
    },
    async dispatch(operation,signal,withdraw) {
      const ready=lease
      if (!ready || ready.operation!==operation) throw Error('missing-canvas-lease')
      const {box,seq,atMs,width,height}=ready.sample
      if (peer?.stages?.paired) {
        // Join only this lease's preflight, before sending anything to the
        // writer. A failed preflight is still a provable pre-send withdrawal.
        // The queue rechecks both original clocks and the live authorization.
        const stop=new AbortController()
        const until=AbortSignal.any([signal,lifetime,stop.signal])
        const left=budget-(performance.now()-ready.sample.observedAt)
        let valid=false
        try {
          if (left>=0 && ready.sample.reviewPrime && !until.aborted)
            valid=await Promise.race([ready.sample.reviewPrime,wait(left,until).then(()=>false,()=>false)])
        } finally {stop.abort()}
        if (!valid) {
          withdraw?.()
          throw Error('missing-review-preflight')
        }
      }
      const command:CanvasPress=Object.freeze({id:operation.id,pid:target.pid,window,epoch,seq,atMs,
        width,height,x:box.x+box.width/2,y:box.y+box.height/2})
      await link.enqueue(true,()=>!sent && !signal.aborted && !link.uncertain &&
        current(operation) && (!peer?.stages?.overlap || peer.stages.overlap.current()) &&
        !signal.aborted && !lifetime.aborted, async deadline=>{
        sentRun=operation.runId
        sent=true
        link.uncertain=true
        const until=AbortSignal.any([deadline,signal,lifetime])
        if (peer) return peer.post(command,until,frame=>{
          // The native helper holds the original grant and repeats its AX
          // and compositor checks. A review never supplies a new action.
          const fresh=()=>!until.aborted && now()-frame.atMs<=60 && lastClock>=frame.atMs &&
            lastClock-command.atMs<=budget
          if (!peer.motion || frame.seq!==lastSeq+1 || frame.atMs<=lastAt ||
              frame.width!==width || frame.height!==height || !live() || !fresh()) return false
          const hit=pixels.observe(frame,'before',fresh)
          if (!hit || hit.state!=='before' || !live() || !fresh()) return false
          lastSeq=frame.seq
          lastAt=frame.atMs
          return true
        })
        const receipt=await press!(command,until)
        requireDesktop(receipt && receipt.id===operation.id && receipt.seq===seq &&
          receipt.delivered===true && Object.keys(receipt).length===3)
      },withdraw).catch(error=>{
        // The request may already have reached the child. A missing answer
        // never proves that input did (or did not) occur. Do not retry.
        const stage=peer?.stages?.postStage
        if (stage && !invalidated?.aborted && !retired.signal.aborted && (!signal.aborted || link.failure))
          failure??=Object.freeze({at:'dispatch',stage})
        throw error
      })
      if (peer) {
        // Posting alone is inconclusive. Leave the one-writer queue before
        // observing again. No other binding can claim this uncertain session.
        const until=AbortSignal.any([signal,lifetime])
        for (const delay of delays) {
          if (delay) await wait(delay,until)
          reads++
          const observed=await sample('after',until)
          if (!observed) break
          if (observed.state==='after') {
            sawEffect=true
            return {id:operation.id,delivered:true,receipt:ready.sample}
          }
          ineffective=reads===delays.length
        }
        throw Error('external-delivery-unconfirmed')
      }
      return {id:operation.id,delivered:true,receipt:ready.sample}
    },
    async readback(operation,receipt,signal) {
      if (!sent || !link.uncertain || lease?.operation!==operation || lease.sample!==receipt)
        throw Error('invalid-canvas-receipt')
      let previous:Sample|undefined
      for (const delay of delays) {
        if (delay) await wait(delay,signal)
        reads++
        const next=await sample('after',signal)
        if (!next) break
        if (next.state==='after' && previous?.state==='after') {
          verified=true
          return {id:operation.id,scope,revision:next.revision,verified:true}
        }
        // Once an external post has produced its first effect, a reversal
        // invalidates the result even if it changes back again later.
        if (peer && next.state!=='after') break
        previous=next
        ineffective=reads===delays.length && next.state==='before'
      }
      throw Error('canvas-unverified')
    },
  }

  const kernel=createKernel({port,limit:1,timeoutMs,watchContext:()=>lifetime,
    // This selector is local and deterministic. The host has declared exactly
    // one possible effect. A miss at either end must not ask to finish.
    model:async ({choices})=>offered && choices.length===1 ? '1:1' : finishing ? 'done' : 'blocked',
    async approve(question,signal) {
      if (question.kind==='action') return approve(question,signal)
      const reject={id:question.id,outcome:'rejected'} as const
      if (!verified || !finishing || signal.aborted || !current(question)) return reject
      const decision=await approve(question,signal)
      if (decision?.id!==question.id || decision.outcome!=='allowed-once') return decision
      if (signal.aborted || !current(question)) return reject
      const end=await sample('after',signal)
      finishing=end?.state==='after'
      return finishing && !signal.aborted && current(question) ? decision : reject
    },
    audit(event) {
      if (sentRun!==event.runId ||
          event.phase!=='verified' && event.phase!=='finished') return audit(event)
      const verdict=verified && (event.phase==='verified' || event.status==='done') ?
        'success' : ineffective ? 'ineffective' : 'unknown'
      return audit(Object.freeze({...event,verdict}))
    },
  })

  function retire() {
    retired.abort()
    pixels.close()
    lease=offeredSample=undefined
    return peer?.close()
  }
  let closing:Promise<void>|undefined
  const owner:Kernel=Object.freeze({
    get busy() {return kernel.busy},
    submit(goal:string) {
      const run=kernel.submit(goal)
      return run.then(result=>{
        if (sent && result.dispatched===1) {
          const success=result.status==='done' && result.verified===1 && verified && finishing && !lifetime.aborted
          if (success) link.uncertain=false
          try {
            const report=onEffect?.(Object.freeze({action:'canvasPress',reads,
              ...(!success && failure ? {failure} : {}),
              verdict:success?'success':ineffective?'ineffective':'unknown'}))
            void Promise.resolve(report).catch(()=>{})
          } catch { /* Reports are advisory. */ }
        }
        return result
      }).finally(retire)
    },
    replace(goal:string) {
      void retire()
      return kernel.replace(goal)
    },
    stop:kernel.stop,
    close() {
      const drain=retire()
      return closing??=kernel.close().finally(async()=>{
        try {await drain} finally {link.occupied=false}
      })
    },
  })
  link.occupied=true
  return owner
}
