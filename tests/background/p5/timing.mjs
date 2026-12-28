import {readFileSync,renameSync,writeFileSync} from 'node:fs'

// Test builds only, under verify.mjs's private, disposable directory. exec
// keeps the same parent. No changes to the production bridge or either pipe.
export function instrument(driver,peer) {
  const paths=[driver,peer]
  for (const path of paths) {
    renameSync(path,path+'.bin')
    writeFileSync(path,'#!/bin/sh\numask 077\nexec "$0.bin" "$@" 2>> "$0.timing"\n',
      {flag:'wx',mode:0o700})
  }
  return {
    reset() {
      for (const path of paths) writeFileSync(path+'.timing','',{mode:0o600})
    },
    read() {
      const [ax,window]=paths.map(path=>{
        const out=[]
        for (const line of readFileSync(path+'.timing','utf8').split('\n')) {
          // Never include unrelated system messages in a test report.
          if (!line.startsWith('{') || line.length>2048) continue
          try { out.push(JSON.parse(line)) } catch {}
        }
        return out
      })
      return {ax,window}
    },
  }
}

const postPermissionTimes=['postPermissionStartUs','postPermissionEndUs','postPermissionJoinedUs']
const primeTimes=['primeStartUs','primeEndUs']
const captureTimes=['permissionStartUs','permissionEndUs','permissionUs','identityUs',
  'preflightUs','callUs','receivedUs','copiedUs']
const windowCheck=['rootChildren','rootActionReads','rootLanes','axBeginUs','rootCheckedUs','axEndUs','checkedUs']
const boundaryTimes=['identityStartUs','displayEndUs','appReadEndUs','windowReadEndUs',
  'rootBatchStartUs','rootBatchEndUs']
const boundaryMetrics=[...boundaryTimes,'postGateUs','axStopUs']
const hasBoundary=r=>boundaryMetrics.some(k=>k in r)
const comparison=['compareStartUs','compareEndUs','compareJoinUs']
const hasComparison=r=>comparison.some(k=>k in r)
const windowMetrics=[...comparison,'armAcceptedUs','beginUs','endUs',...primeTimes,'requestUs','ptsUs',
  ...captureTimes,...windowCheck,...boundaryMetrics,'thirdUs','reviewUs','reviewCheckedUs',...postPermissionTimes,'postUs']
// Only the new split protocol has a fixed, mandatory timing schema. A
// prefetch has no AX verdict or input grant. A review consumes the same
// pixels and must not include evidence of a second capture.
const fourthStages={
  prime:primeTimes,
  prefetch:[...primeTimes,...captureTimes,'requestUs','ptsUs'],
  review:['requestUs','ptsUs',...windowCheck,'reviewCheckedUs'],
  press:[...windowCheck,'reviewUs',...postPermissionTimes,'postUs'],
}
const scans=['setup','opening','siblings','tree','closing','complete']
const axTimes=['elapsedUs','leaseAgeUs','setupUs','openingUs','siblingsUs','treeUs','closingUs','closingBatchUs']
const lanes={siblingLastStartUs:1500000,siblingBusyUs:1500000,siblingWorkUs:6000000,
  siblingJoinUs:1500000,siblingZoomUs:1500000}
const batch={siblingCount:127,siblingReads:128,siblingActionReads:128,siblingPeak:4,
  siblingReadMaxUs:1500000,siblingActionMaxUs:1500000,siblingElapsedUs:1500000,...lanes}
const times=(r,keys)=>Object.fromEntries(keys.filter(k=>Number.isSafeInteger(r[k])).map(k=>[k,r[k]]))
const ops=['prime','snap','frame','prefetch','review','press']
const axStopPhases=['review-ax','post-ax']
const hasAxStop=r=>'axStopUs' in r || axStopPhases.includes(r.phase)
const phases=['take','prime-start',
  'prime-end','sample','request','pts','image','review-start','review-end','press-start',
  ...axStopPhases,'post','before-check','after-check','copy','permission','release']
const reasons=['prime-clock','prime-idle','prime-age','frame-clock','frame-age','third-age',
  'review-age','review-clock','invalid-pts','cached-pts','future-pts','sample-age']
const results=['ok','invalid','unavailable','inactive','permission','stale','ambiguous','blocked',
  'capture','expired','changed']

const ordered=(...t)=>t.every((v,i)=>Number.isSafeInteger(v) && v>=0 && (!i || v>=t[i-1]))

// Scan offsets start afresh in the driver, independent of the window clock.
// A failure's elapsedUs includes the join of any workers already in flight.
function scan(r) {
  const s={op:r.op,phase:scans.includes(r.phase)?r.phase:undefined,ok:r.ok===true,...times(r,axTimes)}
  if (r.nextCanvas===true) s.nextCanvas=true
  for (const [k,max] of Object.entries(batch)) {
    if (Number.isSafeInteger(r[k]) && r[k]>=0 && r[k]<=max) s[k]=r[k]
  }
  if (s.op==='validateCanvas' && s.leaseAgeUs>=0) {
    s.entrySpareUs=120000-s.leaseAgeUs
    if (s.elapsedUs>=0) s.exitSpareUs=s.entrySpareUs-s.elapsedUs
  }
  return s
}

function consistentLanes(r) {
  const {siblingBusyUs:busy,siblingWorkUs:work,siblingJoinUs:join,siblingElapsedUs:elapsed,
    siblingReadMaxUs:read,siblingActionMaxUs:action,siblingPeak:peak}=r
  // Native totals are accumulated in ns and then floored to us. Four
  // simultaneous queries can contribute up to three extra us to the sum.
  return ordered(Math.max(read,action),busy,work) && work>=read+action &&
    work<peak*(busy+1) && work<r.siblingReads*(read+1)+r.siblingActionReads*(action+1) &&
    Math.max(r.siblingLastStartUs,r.siblingZoomUs,busy)+join<=elapsed
}

function completeScan(r,raw) {
  if (!r.ok || r.phase!=='complete' || !ordered(r.setupUs,r.openingUs,r.siblingsUs,
    r.treeUs,r.closingUs,r.elapsedUs) || r.elapsedUs>=1500000) return false
  if (r.op==='validateCanvas' ? !(r.exitSpareUs>=0) : raw.leaseAgeUs!==undefined) return false
  if ('closingBatchUs' in raw && !ordered(0,r.closingBatchUs,r.closingUs-r.treeUs)) return false
  // Older builds omit the entire optional sibling batch. Partial or
  // contradictory metrics cannot demonstrate a completed parallel scan.
  if (!Object.keys(batch).some(k=>k in raw)) return true
  return r.siblingCount>=1 && r.siblingReads>=r.siblingCount && r.siblingReads<=r.siblingCount+1 &&
    r.siblingActionReads<=r.siblingReads && r.siblingPeak>=1 && r.siblingPeak<=r.siblingCount &&
    (r.siblingActionReads>0 || r.siblingActionMaxUs===0) &&
    ordered(Math.max(r.siblingReadMaxUs,r.siblingActionMaxUs),r.siblingElapsedUs,r.siblingsUs-r.openingUs) &&
    (!Object.keys(lanes).some(k=>k in raw) || consistentLanes(r))
}

function checked(r,start,end) {
  return ordered(start,r.axBeginUs,r.rootCheckedUs??r.axBeginUs,r.axEndUs,r.checkedUs,end)
}

// Pinned reads can return in any order during review. The posting pass
// needs both the live application and display before reading its window.
function boundaryOrdered(r) {
  return ordered(r.beginUs,r.identityStartUs,r.axBeginUs,r.appReadEndUs,r.rootCheckedUs,
    r.rootBatchStartUs,r.rootBatchEndUs,r.axEndUs,r.checkedUs,r.endUs) &&
    ordered(r.axBeginUs,r.displayEndUs,r.rootCheckedUs) &&
    ordered(r.op==='press'?Math.max(r.appReadEndUs,r.displayEndUs):r.axBeginUs,r.windowReadEndUs,r.rootCheckedUs)
}

// Workers can still be joining after a deadline. Only the failing probe
// dates that stop. The native third-frame gate takes precedence, and a
// sub-microsecond overrun can be rounded to zero in the diagnostic clock.
function validAxStop(r,third,fourth) {
  if (r.result!=='expired' || r.phase!==(r.op==='review'?'review-ax':'post-ax') ||
      ['checkedUs','reviewCheckedUs','postGateUs','postUs'].some(k=>k in r) ||
      !ordered(third,fourth,r.beginUs,r.axBeginUs,r.axStopUs,r.endUs)) return false
  const age=r.axStopUs-third
  return r.reason==='third-age' ? age>=120000 :
    r.reason==='review-age' && age<=120000 && r.axStopUs-fourth>=60000
}

// Only a completed window AX pass can describe its root batch. The
// driver's observed peak and this helper's lane cap are different metrics.
function validRoot(r,paired,overlap,wideThird=false) {
  const {rootChildren:n,rootActionReads:a,rootLanes:lanes}=r
  if (n===undefined && a===undefined && lanes===undefined) return true
  if (!ordered(0,a,n,127) || !checked(r,r.beginUs,r.endUs)) return false
  const review=paired && (r.op==='review' || r.op==='press')
  if (review && overlap && hasBoundary(r) && n===5 && a===1) return lanes===2
  if (overlap && wideThird && r.op==='frame' && r.seq===3 && n===5 && a===1) return lanes===5
  const cap=review && (n===4 || n===5) ? n :
    paired && r.op==='frame' && n===5 && a===1 && !(overlap && r.seq===3) ? 2 : Math.min(3,n)
  return lanes===cap
}

// Correlate the preflight, captured sample and actual comparison. Emission
// times include IPC, so bound freshness at the checks, not at stderr flush.
function completeFrame(rows,seq,paired,overlap) {
  const i=3*(seq-1)+Number(overlap && seq>4)
  const review=seq===4, split=review && overlap
  const prime=rows[i], grab=rows[i+1], check=split?rows[i+2]:grab, last=rows[i+(split?3:2)]
  if (prime.seq!==seq || grab.seq!==seq || last.seq!==seq || prime.op!=='prime' ||
      grab.op!==(split?'prefetch':review?'review':'snap') || last.op!==(review?'press':'frame')) return false
  if (split) {
    if (check.op!=='review' || check.seq!==4 || check.thirdUs!==grab.thirdUs ||
        check.ptsUs!==grab.ptsUs || check.requestUs!==grab.requestUs ||
        !ordered(grab.endUs,check.beginUs,check.endUs,last.beginUs)) return false
    // Older overlap builds omitted all of these probes. Never combine
    // legacy and detailed samples, or borrow a batch from the other check.
    const detailed=hasBoundary(check) || hasBoundary(last)
    for (const r of [prime,grab,check,last]) {
      const fields=['beginUs','endUs','thirdUs',...fourthStages[r.op]]
      if (r===check && hasComparison(check)) fields.push(...comparison)
      if (detailed && (r===check || r===last)) {
        if (!boundaryOrdered(r)) return false
        fields.push(...boundaryTimes)
        if (r===last) {
          if (r.postGateUs!==r.postUs) return false
          fields.push('postGateUs')
        }
      }
      if (windowMetrics.some(k=>fields.includes(k)!==(k in r))) return false
    }
  }
  if (paired && seq===3) {
    if (!ordered(rows[i-1].endUs,prime.armAcceptedUs,prime.beginUs)) return false
  } else if ('armAcceptedUs' in prime) return false
  if ('armAcceptedUs' in grab || 'armAcceptedUs' in last) return false
  // Paired helpers carry the exact post-check of frames 1 and 3 into the
  // next prime. Review still needs its own permission, image and final check.
  if (paired && (seq===2 || review)) {
    const boundary=rows[i-1]
    if (prime.primeStartUs!==boundary.primeStartUs || prime.primeEndUs!==boundary.primeEndUs ||
        ['axBeginUs','rootCheckedUs','axEndUs','checkedUs'].some(k=>k in prime)) return false
  } else if (!ordered(prime.beginUs,prime.primeStartUs,prime.primeEndUs,prime.endUs) ||
      !checked(prime,prime.primeStartUs,prime.primeEndUs)) return false
  if (paired && (seq===1 || seq===3)) {
    if (last.primeEndUs!==last.checkedUs ||
        !ordered(last.beginUs,last.primeStartUs,last.axBeginUs,last.checkedUs,last.endUs)) return false
  } else if ('primeStartUs' in last || 'primeEndUs' in last) return false
  if (paired) {
    // Frame four inherits the third check, but not its permission probe.
    const from=review?prime.beginUs:prime.primeEndUs
    if (!ordered(from,grab.permissionStartUs,grab.permissionEndUs,grab.permissionUs)) return false
  } else if ('permissionStartUs' in grab || 'permissionEndUs' in grab) return false
  if ([prime,last].some(r=>'permissionStartUs' in r || 'permissionEndUs' in r)) return false
  for (const row of [prime,grab,last]) {
    if ('reviewCheckedUs' in row && !(paired && review && row===grab)) return false
    if (postPermissionTimes.some(k=>k in row) && !(paired && review && row===last)) return false
  }
  if (!ordered(i===0?0:rows[i-1].endUs,prime.beginUs,prime.endUs,
        grab.beginUs,grab.permissionUs,grab.identityUs,grab.preflightUs,grab.callUs,
        grab.receivedUs,grab.copiedUs,grab.endUs,last.beginUs,last.endUs) ||
      grab.primeStartUs!==prime.primeStartUs || grab.primeEndUs!==prime.primeEndUs ||
      grab.requestUs!==grab.preflightUs || !ordered(grab.requestUs,grab.ptsUs,grab.receivedUs) ||
      grab.ptsUs-grab.primeEndUs>60000 || grab.ptsUs-grab.primeStartUs>120000 ||
      grab.copiedUs-grab.requestUs>120000) return false
  if (!review) return last.requestUs===grab.requestUs && last.ptsUs===grab.ptsUs &&
    checked(last,last.beginUs,last.endUs) && last.checkedUs-last.requestUs<=120000
  const third=rows[i-1].ptsUs
  if (paired && (!ordered(check.checkedUs,check.reviewCheckedUs,check.endUs) ||
      !ordered(last.axEndUs,last.postPermissionJoinedUs) ||
      !ordered(last.beginUs,last.postPermissionStartUs,last.postPermissionEndUs,
        last.postPermissionJoinedUs,last.checkedUs,last.postUs))) return false
  return prime.thirdUs===third && grab.thirdUs===third && last.thirdUs===third &&
    last.reviewUs===grab.ptsUs && grab.ptsUs>third && checked(check,split?check.beginUs:grab.copiedUs,check.endUs) &&
    checked(last,last.beginUs,last.postUs) && last.postUs<=last.endUs &&
    last.postUs-third<=120000 && last.postUs-last.reviewUs<=60000
}

// Diagnostics include interrupted transactions. Never substitute an IPC end
// for the native review or down event. All offsets use the same window clock.
function reviewTiming(summary,rows,overlap) {
  const unique=(op,seq=4)=>{
    const found=rows.filter(r=>r.op===op && r.seq===seq)
    return found.length===1?found[0]:undefined
  }
  const r=unique('review'), grab=overlap?unique('prefetch'):r
  const prime=unique('prime')
  const third=grab && grab.thirdUs===unique('snap',3)?.ptsUs && grab.thirdUs===unique('frame',3)?.ptsUs &&
    grab.thirdUs===prime?.thirdUs ? grab.thirdUs : undefined
  // A missing or backwards endpoint is unknown. Real zero durations and
  // negative margins are both useful, including on an expired review.
  const measure=(out,key,start,end,budget)=>{
    if (ordered(start,end)) out[key]=budget===undefined?end-start:budget-(end-start)
  }
  // A deadline can expire after both AX passes. Keep the last observed
  // margins on each original clock, without inferring a post from a gate.
  const boundary=(out,row)=>{
    const margins=(suffix,at)=>{
      if (!ordered(row.beginUs,at,row.endUs)) return
      measure(out,'thirdSpareAt'+suffix+'Us',third,at,120000)
      measure(out,'fourthSpareAt'+suffix+'Us',r.ptsUs,at,60000)
    }
    margins('Start',row.beginUs)
    if (hasAxStop(row)) {
      if (validAxStop(row,third,r.ptsUs)) margins('AxStop',row.axStopUs)
      return
    }
    if (!checked(row,row.beginUs,row.endUs)) return
    margins('Check',row.checkedUs)
    measure(out,'startToAxUs',row.beginUs,row.axBeginUs)
    measure(out,'axRootUs',row.axBeginUs,row.rootCheckedUs)
    // This includes descendants and validation. Only explicit batch
    // endpoints identify the direct siblings' elapsed time.
    measure(out,'axChildrenUs',row.rootCheckedUs,row.axEndUs)
    measure(out,'axToCheckedUs',row.axEndUs,row.checkedUs)
    if (row.op==='review') measure(out,'checkedToReviewUs',row.checkedUs,row.reviewCheckedUs)
    if (!boundaryOrdered(row)) return
    // Display and application reads run concurrently. Their offsets share
    // an origin and must not be summed as consecutive call durations.
    measure(out,'identityPrefixUs',row.identityStartUs,row.axBeginUs)
    measure(out,'identityUs',row.identityStartUs,row.displayEndUs)
    measure(out,'axToDisplayUs',row.axBeginUs,row.displayEndUs)
    measure(out,'axToAppReadUs',row.axBeginUs,row.appReadEndUs)
    measure(out,'axToWindowReadUs',row.axBeginUs,row.windowReadEndUs)
    measure(out,'rootBatchUs',row.rootBatchStartUs,row.rootBatchEndUs)
    if (row.op==='press' && ordered(row.checkedUs,row.postGateUs,row.endUs) &&
        (row.result==='ok' ? row.postGateUs===row.postUs :
          row.result==='expired' && row.phase==='post' && !('postUs' in row))) {
      measure(out,'checkedToGateUs',row.checkedUs,row.postGateUs)
      margins('Gate',row.postGateUs)
    }
  }
  if (grab) {
    const out=overlap ? (summary.prefetch={}) : (summary.review={})
    measure(out,'thirdToStartUs',third,grab.beginUs)
    measure(out,'permissionProbeUs',grab.permissionStartUs,grab.permissionEndUs)
    // The read-only permission probe may finish before the capture command.
    if ('permissionProbeUs' in out && ordered(grab.beginUs))
      out.permissionBeforeStartUs=Math.max(0,Math.min(grab.beginUs,grab.permissionEndUs)-grab.permissionStartUs)
    measure(out,'permissionWaitUs',grab.beginUs,grab.permissionUs)
    measure(out,'permissionToRequestUs',grab.permissionUs,grab.requestUs)
    measure(out,'requestToPtsUs',grab.requestUs,grab.ptsUs)
    measure(out,'ptsToReceiveUs',grab.ptsUs,grab.receivedUs)
    measure(out,'requestToReceiveUs',grab.requestUs,grab.receivedUs)
    measure(out,'copyUs',grab.receivedUs,grab.copiedUs)
    if (overlap) {
      if (grab.primeEndUs===prime?.primeEndUs && grab.primeEndUs===unique('frame',3)?.checkedUs) {
        measure(out,'primeToRequestUs',grab.primeEndUs,grab.requestUs)
        measure(out,'primeIdleUs',grab.primeEndUs,grab.ptsUs)
      }
      measure(out,'thirdSpareAtEndUs',third,grab.endUs,120000)
      measure(out,'fourthSpareAtEndUs',grab.ptsUs,grab.endUs,60000)
    }
  }
  if (!r) return
  const review=summary.review??={}
  if (overlap) {
    // An unbound or ambiguous handoff must never supply apparent slack.
    if (third===undefined || third!==r.thirdUs || !ordered(grab.requestUs,grab.ptsUs) ||
        grab.requestUs!==r.requestUs || grab.ptsUs!==r.ptsUs || !ordered(grab.endUs,r.beginUs)) return
    measure(summary.prefetch,'endToReviewStartUs',grab.endUs,r.beginUs)
    measure(review,'thirdToStartUs',third,r.beginUs)
    measure(review,'fourthToStartUs',r.ptsUs,r.beginUs)
    boundary(review,r)
    if (hasAxStop(r)) return
  }
  measure(review,'axUs',r.axBeginUs,r.axEndUs)
  measure(review,'thirdToEndUs',third,r.endUs)
  measure(review,'thirdSpareAtEndUs',third,r.endUs,120000)
  measure(review,'fourthSpareAtEndUs',r.ptsUs,r.endUs,60000)
  measure(review,'thirdSpareUs',third,r.reviewCheckedUs,120000)
  measure(review,'fourthSpareUs',r.ptsUs,r.reviewCheckedUs,60000)
  measure(review,'checkedToEndUs',r.reviewCheckedUs,r.endUs)
  const p=unique('press')
  if (!p) return
  const press=summary.press={}
  if (overlap) {
    if (r.result!=='ok' || p.thirdUs!==third || p.reviewUs!==r.ptsUs || !ordered(r.endUs,p.beginUs)) return
    boundary(press,p)
    if (hasAxStop(p)) return
  }
  measure(press,'reviewEndToStartUs',r.endUs,p.beginUs)
  measure(press,'axUs',p.axBeginUs,p.axEndUs)
  measure(press,'permissionProbeUs',p.postPermissionStartUs,p.postPermissionEndUs)
  if ('permissionProbeUs' in press && 'axUs' in press) {
    press.permissionAxOverlapUs=Math.max(0,Math.min(p.postPermissionEndUs,p.axEndUs)-
      Math.max(p.postPermissionStartUs,p.axBeginUs))
  }
  measure(press,'joinedToCheckedUs',p.postPermissionJoinedUs,p.checkedUs)
  if (p.result!=='ok') return
  measure(press,'checkedToPostUs',p.checkedUs,p.postUs)
  measure(press,'startToPostUs',p.beginUs,p.postUs)
  if (p.thirdUs===third) measure(press,'thirdSpareUs',third,p.postUs,120000)
  if (p.reviewUs===r.ptsUs) measure(press,'fourthSpareUs',r.ptsUs,p.postUs,60000)
}

function summarize(ax,window,paired,overlap,wideThird) {
  const summary={}
  reviewTiming(summary,window,overlap)
  if (overlap) for (const r of window) {
    if (!hasComparison(r) || !comparisonOrder(r,true) || !ordered(r.axBeginUs,r.axEndUs,r.checkedUs)) continue
    const key=r.seq===3?'thirdComparison':'fourthComparison'
    summary[key]={elapsedUs:r.compareEndUs-r.compareStartUs,
      axOverlapUs:Math.max(0,Math.min(r.compareEndUs,r.axEndUs)-Math.max(r.compareStartUs,r.axBeginUs)),
      afterCheckUs:r.compareJoinUs-r.checkedUs}
  }
  const prime=window[6],frame=window[8]
  if (paired && prime?.op==='prime' && prime.seq===3 &&
      ordered(window[5].endUs,prime.armAcceptedUs,prime.beginUs)) {
    summary.armToPrimeUs=prime.beginUs-prime.armAcceptedUs
    if (frame?.op==='frame' && frame.seq===3 && 'rootLanes' in frame && validRoot(frame,true,overlap,wideThird))
      summary.thirdRootLanes=frame.rootLanes
  }
  // Only a matching paired prefix identifies the third validation. Retain
  // measured parts on failure without filling gaps from a different scan.
  const prefix=['readCanvas','readCanvas','readCanvas','validateCanvas','validateCanvas','readCanvas','validateCanvas']
  if (paired && prefix.every((op,i)=>ax[i]?.op===op && ax[i].nextCanvas===(i===3?true:undefined))) {
    const r=ax[6]
    const third=summary.thirdValidation=times(r,
      ['elapsedUs','leaseAgeUs','entrySpareUs','exitSpareUs','closingBatchUs',...Object.keys(batch)])
    if (consistentLanes(r)) {
      // Idle includes the join. Overlap counts extra worker time, so
      // three or more simultaneous calls can exceed the wall duration.
      third.siblingIdleUs=r.siblingElapsedUs-r.siblingBusyUs
      third.siblingOverlapUs=r.siblingWorkUs-r.siblingBusyUs
    }
  }
  const a=window[1], b=window[4]
  if (a?.op==='snap' && a.seq===1 && b?.op==='snap' && b.seq===2 && ordered(a.ptsUs,b.ptsUs))
    summary.initialFrameGapUs=b.ptsUs-a.ptsUs
  const checks=ax.filter(r=>r.op==='validateCanvas')
  const limit=(key,values,op=Math.min)=>{
    const samples=values.filter(Number.isSafeInteger)
    if (samples.length) summary[key]=op(...samples)
  }
  limit('minEntrySpareUs',checks.map(r=>r.entrySpareUs))
  limit('minExitSpareUs',checks.map(r=>r.exitSpareUs))
  limit('maxValidationUs',checks.map(r=>r.elapsedUs),Math.max)
  limit('maxSiblingBatchUs',checks.map(r=>r.siblingElapsedUs),Math.max)
  limit('minPrimeSpareUs',window.filter(r=>r.op==='snap'||r.op===(overlap?'prefetch':'review'))
    .map(r=>Math.min(60000-(r.ptsUs-r.primeEndUs),120000-(r.ptsUs-r.primeStartUs))))
  const stopped=ax.find(r=>!r.ok || r.phase!=='complete' || r.exitSpareUs<0)
  if (stopped) {
    const {op,phase,elapsedUs}=stopped
    const start=phase==='setup'?0:stopped[scans[scans.indexOf(phase)-1]+'Us']
    summary.failedAX={op,phase,...(ordered(start,elapsedUs)?{phaseElapsedUs:elapsedUs-start}:{})}
  }
  const failed=window.find(r=>r.result!=='ok' && r.result!=='changed')
  if (failed) {
    const {op,seq,result,phase,reason}=failed
    summary.failedWindow={op,seq,result,phase,reason}
  }
  return summary
}

// Legacy traces contain neither comparison. In the new path, the work
// can start or finish on either side of AX but both must join before
// release. Failed comparisons throw without a success timestamp.
function comparisonOrder(r,enabled) {
  if (!enabled || r.result!=='ok' || !(r.seq===3 && r.op==='frame' || r.seq===4 && r.op==='review'))
    return !hasComparison(r)
  return ordered(r.beginUs,r.compareStartUs,r.compareEndUs,r.compareJoinUs,
    r.seq===4?r.reviewCheckedUs:r.endUs) && ordered(r.checkedUs,r.compareJoinUs)
}

export function scoreTiming(name,records,paired=false,overlap=false,requireComparison=false) {
  const ax=records.ax.filter(r=>r?.driver===true && ['readCanvas','validateCanvas'].includes(r.op)).map(scan)
  const window=records.window.filter(r=>r?.v===1 && ops.includes(r.op) && Number.isInteger(r.seq) &&
    r.seq>=1 && r.seq<=13).map(r=>({op:r.op,seq:r.seq,...times(r,windowMetrics),
      result:results.includes(r.result)?r.result:'unknown',
      phase:phases.includes(r.phase)?r.phase:undefined,reason:reasons.includes(r.reason)?r.reason:undefined}))
  // A late frame and an actual change can both surface as a stale approval.
  // Require the native guard to have seen the intended change on frame 3.
  const interference=['adaptive-near','adaptive-structure'].includes(name)
  const last=window.at(-1)
  const summary=summarize(ax,window,paired && ax.length===records.ax.length,overlap,requireComparison)
  const comparisons=requireComparison || window.some(hasComparison)
  const valid=last && (!comparisons || overlap) && (!overlap || paired) && summary.initialFrameGapUs>0 && summary.initialFrameGapUs<=120000 &&
    records.ax.length===ax.length && records.window.length===window.length &&
    ax.length===2*(last.seq+(last.seq<4 ? 1 : 0))-Number(paired) &&
    ax.every((r,i)=>{
      // The second sample does not issue another read. Its independent
      // validateCanvas is still mandatory, as are all later checks.
      const j=paired && i>=4 ? i+1 : i
      return records.ax[i].nextCanvas===(paired && i===3 ? true : undefined) &&
        r.op===(j<2 || j%2===0?'readCanvas':'validateCanvas') && completeScan(r,records.ax[i])
    }) &&
    window.length===3*last.seq+Number(overlap && last.seq>=4) && window.every((r,i)=>
      records.window[i].reason===undefined && records.window[i].phase===undefined &&
      (!hasBoundary(r) || (overlap && r.seq===4 && (r.op==='review' || r.op==='press'))) &&
      windowMetrics.every(k=>!(k in records.window[i]) || k in r) && comparisonOrder(r,comparisons) &&
      validRoot(r,paired,overlap,requireComparison) &&
      (r===last || r.result==='ok')) &&
    Array.from({length:last.seq},(_,i)=>i+1).every(seq=>completeFrame(window,seq,paired,overlap))
  const confirmed=valid && (interference ?
    last.op==='frame' && last.seq===3 && last.result==='changed' :
    last.op==='frame' && last.result==='ok' &&
      (name==='adaptive-denied' ? last.seq===2 : name==='adaptive-partial' ? last.seq===5 :
        name==='adaptive' && last.seq>=9))
  return {confirmed:!!confirmed,summary,ax,window}
}
