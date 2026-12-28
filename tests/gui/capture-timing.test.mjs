import assert from 'node:assert/strict'
import {test} from 'node:test'
import {scoreTiming} from '../background/p5/timing.mjs'

function transcript(count) {
  const read={op:'readCanvas',driver:true,ok:true,phase:'complete',setupUs:1000,
    openingUs:2000,siblingsUs:3000,treeUs:4000,closingUs:5000,elapsedUs:5100}
  const ax=[{...read},{...read}], window=[]
  for (let seq=1;seq<=count;seq++) {
    if (seq!==4) ax.push({...read},{...read,op:'validateCanvas',leaseAgeUs:38000})
    const t=50000*(seq-1)
    const common={v:1,seq,result:'ok'}, proof={primeStartUs:t+1,primeEndUs:t+4000}
    const frame={requestUs:t+9000,ptsUs:t+24000}
    const check=n=>({axBeginUs:n+100,axEndUs:n+1800,checkedUs:n+2000})
    const third=seq===4 ? {thirdUs:frame.ptsUs-50000} : {}
    window.push({...common,op:'prime',...proof,...third,beginUs:t,...check(t),endUs:t+4100},
      {...common,op:seq===4?'review':'snap',...proof,...frame,...third,beginUs:t+4500,
        permissionUs:t+7000,identityUs:t+8000,preflightUs:t+9000,callUs:t+9001,
        receivedUs:t+29000,copiedUs:t+30000,...(seq===4 ? check(t+30000) : {}),endUs:t+33000},
      {...common,op:seq===4?'press':'frame',beginUs:t+34000,...check(t+34000),endUs:t+42000,
        ...(seq===4 ? {...third,reviewUs:frame.ptsUs,postUs:t+41000} : frame)})
  }
  return {ax,window}
}

test('an optional closing batch must fit within the live closing interval',()=>{
  const t=transcript(2)
  const score=()=>scoreTiming('adaptive-denied',t)
  assert.equal(score().confirmed,true)
  t.ax[3].closingBatchUs=1000
  assert.equal(score().ax[3].closingBatchUs,1000)
  assert.equal(score().confirmed,true)
  for (const value of [-1,1001,1.5,'500']) {
    t.ax[3].closingBatchUs=value
    assert.equal(score().confirmed,false)
  }
})

test('a stale approval only proves interference when the third native comparison saw a change',()=>{
  for (const scenario of ['adaptive-near','adaptive-structure']) {
    const t=transcript(3)
    t.window.at(-1).result='changed'
    assert.equal(scoreTiming(scenario,t).confirmed,true)
    t.window.pop()
    Object.assign(t.window.at(-1),{result:'expired',phase:'pts',reason:'prime-idle',
      primeEndUs:316320,ptsUs:377247,title:'sensitive',pixels:[42],addressUs:1234})
    const s=scoreTiming(scenario,t)
    assert.equal(s.confirmed,false)
    assert.equal(s.window.at(-1).ptsUs-s.window.at(-1).primeEndUs,60927)
    assert.equal(s.window.at(-1).reason,'prime-idle')
    assert.doesNotMatch(JSON.stringify(s),/sensitive|pixels|addressUs/)
    assert.equal(scoreTiming(scenario,{ax:[],window:[]}).confirmed,false)
  }
})

test('two slow first frames show the AX time left at entry and on return, including cleanup',()=>{
  // Historical microsecond offsets only. Driver and window clocks are independent.
  for (const [leaseAgeUs,setupUs,openingUs,elapsedUs,entry,exit,phaseElapsedUs] of [
    [92371,1554,11737,46118,27629,-18489,34381],
    [87751,1370,12761,47121,32249,-14872,34360],
  ]) {
    const t=transcript(1)
    t.ax[3]={driver:true,op:'validateCanvas',ok:false,phase:'siblings',
      setupUs,openingUs,leaseAgeUs,elapsedUs}
    const {confirmed,ax,summary}=scoreTiming('adaptive',t)
    assert.equal(confirmed,false)
    assert.equal(ax[3].entrySpareUs,entry)
    assert.equal(ax[3].exitSpareUs,exit)
    assert.equal(summary.minEntrySpareUs,entry)
    assert.equal(summary.minExitSpareUs,exit)
    assert.equal(summary.maxValidationUs,elapsedUs)
    assert.deepEqual(summary.failedAX,{op:'validateCanvas',phase:'siblings',phaseElapsedUs})
    assert.equal(summary.failedWindow,undefined)
  }
})

test('timing confirmation needs complete fresh native evidence even when every result claims success',()=>{
  for (const damage of [
    t=>delete t.ax[3].leaseAgeUs,
    t=>t.ax[3].leaseAgeUs=119000,
    t=>t.ax[3].phase='siblings',
    t=>t.ax[3].treeUs=500,
    t=>delete t.window[1].ptsUs,
    t=>t.window[2].ptsUs++,
    t=>t.window[3].beginUs=0,
    t=>t.window[5].result='changed',
    t=>t.window[9].thirdUs++,
    t=>t.window[11].postUs+=80000,
    t=>t.window[11].reviewUs++,
    t=>t.window[2].rootCheckedUs=t.window[2].axEndUs+1,
    t=>t.window.push({...t.window.at(-1),seq:14}),
  ]) {
    const t=transcript(9)
    damage(t)
    assert.equal(scoreTiming('adaptive',t).confirmed,false,String(damage))
  }
})

test('a changed verdict on a late or mismatched frame cannot mask an expired prime',()=>{
  const t=transcript(3)
  const snap=t.window.at(-2), frame=t.window.at(-1)
  frame.result='changed'
  // Move both timestamps and all subsequent checks together. The sequence
  // remains coherent but the media timestamp falls outside the 60 ms limit.
  for (const key of ['ptsUs','receivedUs','copiedUs','endUs']) snap[key]+=40927
  for (const key of ['ptsUs','beginUs','axBeginUs','axEndUs','checkedUs','endUs']) frame[key]+=40927
  const s=scoreTiming('adaptive-near',t)
  assert.equal(s.confirmed,false)
  assert.equal(s.summary.minPrimeSpareUs,-927)
  const u=transcript(3)
  Object.assign(u.window.at(-1),{result:'changed',phase:'pts',reason:'prime-idle'})
  assert.equal(scoreTiming('adaptive-structure',u).confirmed,false)
})

test('bounded per-batch metrics describe parallel reads without publishing unrelated fields',()=>{
  const t=transcript(2)
  const batch={siblingCount:4,siblingReads:5,siblingActionReads:2,siblingPeak:4,
    siblingReadMaxUs:400,siblingActionMaxUs:200,siblingElapsedUs:965}
  Object.assign(t.ax[3],batch,{siblingLabel:'sensitive',arbitraryUs:2500})
  t.window[0].rootCheckedUs=500
  const s=scoreTiming('adaptive-denied',t)
  assert.equal(s.confirmed,true)
  for (const [k,v] of Object.entries(batch)) assert.equal(s.ax[3][k],v)
  assert.equal(s.summary.maxSiblingBatchUs,965)
  assert.equal(s.window[0].rootCheckedUs,500)
  assert.doesNotMatch(JSON.stringify(s),/sensitive|arbitraryUs/)
  t.ax[3].siblingPeak=99
  assert.equal(scoreTiming('adaptive-denied',t).confirmed,false)
})

test('a missing, replayed or failed check cannot qualify a timed observation',()=>{
  for (const [name,count] of [['adaptive',9],['adaptive-denied',2],['adaptive-partial',5]]) {
    for (const damage of [t=>t.ax.pop(),t=>t.ax[2]={...t.ax[2],ok:false},
      t=>t.window[3].seq=1,t=>t.window[0].result='expired',t=>t.window.pop()]) {
      const t=transcript(count)
      assert.equal(scoreTiming(name,t).confirmed,true)
      damage(t)
      assert.equal(scoreTiming(name,t).confirmed,false)
    }
  }
})

test('two complete scans do not prove a valid decision if the source pair expired',()=>{
  for (const gap of [120000,120001,175611]) {
    const t=transcript(2)
    for (const row of t.window.slice(3))
      for (const key of Object.keys(row)) if (key.endsWith('Us')) row[key]+=gap-50000
    const {confirmed,summary}=scoreTiming('adaptive-denied',t)
    assert.equal(summary.initialFrameGapUs,gap)
    assert.equal(confirmed,gap===120000)
  }
})

function pairedTranscript(count) {
  const data=transcript(count)
  data.ax[3].nextCanvas=true
  data.ax.splice(4,1)
  for (const seq of [1,3]) {
    const [frame,prime,grab]=data.window.slice(3*seq-1)
    if (!frame) continue
    const proof={primeStartUs:frame.beginUs+1,primeEndUs:frame.checkedUs}
    Object.assign(frame,proof)
    if (!prime) continue // Interference stopped the trial on frame three.
    Object.assign(prime,proof)
    Object.assign(grab,proof)
    for (const key of ['axBeginUs','rootCheckedUs','axEndUs','checkedUs']) delete prime[key]
  }
  for (const r of data.window) {
    if (r.op==='snap') {
      r.permissionStartUs=r.primeEndUs+1
      r.permissionEndUs=r.permissionUs-1
    } else if (r.op==='review') {
      r.permissionStartUs=data.window[9].beginUs+100
      r.permissionEndUs=r.beginUs-100
      r.reviewCheckedUs=r.checkedUs+500
    } else if (r.op==='press') {
      r.postPermissionStartUs=r.beginUs+50
      r.postPermissionEndUs=r.beginUs+1200
      r.postPermissionJoinedUs=r.axEndUs+50
    }
  }
  if (count>=3) data.window[6].armAcceptedUs=data.window[6].beginUs-1000
  return data
}

test('a pending paired arm requires its own later third preflight',()=>{
  const t=pairedTranscript(9)
  const score=()=>scoreTiming('adaptive',t,true)
  assert.equal(score().confirmed,true)
  assert.equal(score().summary.armToPrimeUs,1000)
  for (const damage of [
    w=>delete w[6].armAcceptedUs,
    w=>w[6].armAcceptedUs=w[5].beginUs,
    w=>w[6].armAcceptedUs=w[6].beginUs+1,
    w=>w[6].armAcceptedUs='99999',
    w=>w[6].armAcceptedUs=NaN,
    w=>w[6].armAcceptedUs=1.2,
    w=>w[7].armAcceptedUs=w[6].armAcceptedUs,
    w=>w[9].armAcceptedUs=w[6].armAcceptedUs,
    w=>delete w[6].axEndUs,
  ]) {
    const r=pairedTranscript(9)
    damage(r.window)
    assert.equal(scoreTiming('adaptive',r,true).confirmed,false,String(damage))
  }
  t.window[6].armAcceptedUs=t.window[6].beginUs
  assert.equal(score().summary.armToPrimeUs,0)
  assert.equal(score().confirmed,true)
  const plain=transcript(9)
  plain.window[6].armAcceptedUs=95000
  assert.equal(scoreTiming('adaptive',plain).confirmed,false)
  assert.equal(scoreTiming('adaptive-denied',pairedTranscript(2),true).confirmed,true)
})

test('root worker limits describe completed reads only and preserve the separate review',()=>{
  const t=pairedTranscript(9)
  const batch={rootChildren:5,rootLanes:2,rootActionReads:1}
  Object.assign(t.window[8],batch)
  Object.assign(t.window[10],batch,{rootLanes:5})
  Object.assign(t.window[11],batch,{rootLanes:5})
  const score=()=>scoreTiming('adaptive',t,true)
  assert.equal(score().confirmed,true)
  assert.equal(score().summary.thirdRootLanes,2)
  assert.equal(score().window[10].rootLanes,5)
  for (const bad of [0,1,3,6,2.5,'2']) {
    t.window[8].rootLanes=bad
    assert.equal(score().confirmed,false,String(bad))
  }
  t.window[8].rootLanes=2
  t.window[10].rootLanes=2
  assert.equal(score().confirmed,false)
  t.window[10].rootLanes=5
  delete t.window[8].rootActionReads
  assert.equal(score().confirmed,false)
  Object.assign(t.window[8],batch)
  Object.assign(t.window[9],batch)
  assert.equal(score().confirmed,false)
})

const siblings={
  siblingCount:5,siblingReads:6,siblingActionReads:3,siblingPeak:4,
  siblingReadMaxUs:410,siblingActionMaxUs:230,siblingElapsedUs:925,
}
const lanes={siblingLastStartUs:350,siblingBusyUs:900,siblingWorkUs:2350,
  siblingJoinUs:10,siblingZoomUs:871}

test('paired timing separates the third AX batch from the largest batch and the window clock',()=>{
  const t=pairedTranscript(9)
  Object.assign(t.ax[3],siblings,{siblingElapsedUs:990})
  Object.assign(t.ax[6],siblings,lanes,{closingBatchUs:521,
    siblingJob:'sensitive',siblingAddressUs:123,siblingNames:['secret']})
  const s=scoreTiming('adaptive',t,true)
  assert.equal(s.confirmed,true)
  assert.equal(s.summary.maxSiblingBatchUs,990)
  assert.deepEqual(s.summary.thirdValidation,{...siblings,...lanes,
    elapsedUs:5100,leaseAgeUs:38000,entrySpareUs:82000,exitSpareUs:76900,
    closingBatchUs:521,siblingIdleUs:25,siblingOverlapUs:1450})
  assert.doesNotMatch(JSON.stringify(s),/sensitive|secret|siblingAddressUs/)
  assert.equal(scoreTiming('adaptive',transcript(9)).summary.thirdValidation,undefined)
  assert.equal(scoreTiming('adaptive-denied',pairedTranscript(2),true).summary.thirdValidation,undefined)
  delete t.ax[3].nextCanvas
  assert.equal(scoreTiming('adaptive',t,true).summary.thirdValidation,undefined)
})

test('an optional sibling breakdown is complete, physically bounded and rounded only once',()=>{
  const t=pairedTranscript(9)
  const score=()=>scoreTiming('adaptive',t,true)
  const original={...t.ax[6],...siblings}
  t.ax[6]=original
  assert.equal(score().confirmed,true)
  assert.equal(score().summary.thirdValidation.siblingBusyUs,undefined)
  for (const key of Object.keys(lanes)) {
    t.ax[6]={...original,...lanes}
    delete t.ax[6][key]
    assert.equal(score().confirmed,false,key)
    for (const value of [-1,0.5,'private',Number.MAX_SAFE_INTEGER+1]) {
      t.ax[6][key]=value
      const r=score()
      assert.equal(r.confirmed,false,key)
      assert.ok(!(key in r.ax[6]))
      assert.doesNotMatch(JSON.stringify(r),/private/)
    }
  }
  for (const patch of [
    {siblingElapsedUs:1001},{siblingLastStartUs:916},{siblingZoomUs:916},
    {siblingBusyUs:916},{siblingJoinUs:26},{siblingBusyUs:409},
    {siblingWorkUs:899},{siblingWorkUs:3604},{siblingActionReads:7},
    {siblingPeak:5},{siblingCount:3,siblingReads:3},{siblingReadMaxUs:100},
  ]) {
    t.ax[6]={...original,...lanes,...patch}
    assert.equal(score().confirmed,false,JSON.stringify(patch))
  }
  // Four overlapping calls can lose three microseconds by flooring the
  // union. No worker is required to have queried a zoom descendant.
  t.ax[6]={...original,...lanes,siblingReadMaxUs:550,siblingWorkUs:3603,siblingZoomUs:0}
  assert.equal(score().confirmed,true)
  t.ax[6].siblingWorkUs++
  assert.equal(score().confirmed,false)
})

test('interrupted third scans preserve observed times without inventing a completed join',()=>{
  const t=pairedTranscript(3)
  t.ax[6]={op:'validateCanvas',driver:true,ok:false,phase:'siblings',
    leaseAgeUs:110000,setupUs:900,openingUs:2000,elapsedUs:12001,
    siblingCount:5,siblingReads:3,siblingBusyUs:8000}
  const s=scoreTiming('adaptive',t,true)
  assert.equal(s.confirmed,false)
  assert.deepEqual(s.summary.failedAX,{op:'validateCanvas',phase:'siblings',phaseElapsedUs:10001})
  assert.deepEqual(s.summary.thirdValidation,{leaseAgeUs:110000,entrySpareUs:10000,
    elapsedUs:12001,exitSpareUs:-2001,siblingCount:5,siblingReads:3,siblingBusyUs:8000})
  t.ax.splice(4,1)
  assert.equal(scoreTiming('adaptive',t,true).summary.thirdValidation,undefined)
})

test('paired timing proves both checks at the same boundary without restarting either clock',()=>{
  for (const [name,count] of [['adaptive',9],['adaptive-denied',2],['adaptive-partial',5],['adaptive-near',3]]) {
    const t=pairedTranscript(count)
    if (count===3) t.window.at(-1).result='changed'
    const r=scoreTiming(name,t,true)
    assert.equal(r.confirmed,true)
    assert.equal(r.ax[3].nextCanvas,true)
    assert.equal(r.summary.initialFrameGapUs,50000)
    assert.equal(scoreTiming(name,t).confirmed,false)
    assert.equal(scoreTiming(name,transcript(count),true).confirmed,false)
  }
})

test('paired timing rejects an incomplete boundary, a moved clock or a missing independent scan',()=>{
  for (const damage of [
    t=>delete t.ax[3].nextCanvas,
    t=>t.ax[4].nextCanvas=true,
    t=>t.ax[3].nextCanvas=1,
    t=>t.ax.splice(5,1),
    t=>t.window[2].primeStartUs++,
    t=>t.window[2].primeEndUs--,
    t=>t.window[3].axBeginUs=50000,
    t=>t.window[3].primeEndUs++,
    t=>t.window[4].primeStartUs++,
    t=>delete t.window[1].permissionStartUs,
    t=>t.window[4].permissionStartUs=t.window[4].primeEndUs-1,
    t=>t.window[4].permissionEndUs=t.window[4].permissionUs+1,
    t=>t.window[13].permissionEndUs=t.window[13].permissionStartUs-1,
    t=>t.window[10].permissionStartUs=t.window[10].primeEndUs,
    t=>{for (const row of t.window.slice(2,5)) row.primeStartUs=0},
    t=>{for (const row of t.window.slice(3,5)) row.primeEndUs=56000},
    t=>{for (const row of t.window.slice(3)) for (const key of Object.keys(row))
      if (key.endsWith('Us') && !(row.seq===2 && key.startsWith('prime'))) row[key]+=25000},
  ]) {
    const t=pairedTranscript(9)
    damage(t)
    assert.equal(scoreTiming('adaptive',t,true).confirmed,false,String(damage))
  }
})

test('paired timing requires the original third check, live review and final press check',()=>{
  for (const damage of [
    t=>t.window.splice(8,3,...transcript(9).window.slice(8,11)), // P5.6 separate preflight
    t=>t.window[8].primeStartUs++,
    t=>delete t.window[8].primeEndUs,
    t=>t.window[9].axBeginUs=t.window[9].beginUs,
    t=>t.window[9].checkedUs='not a timestamp',
    t=>t.window[9].primeEndUs++,
    t=>t.window[9].thirdUs--,
    t=>t.window[10].primeStartUs++,
    t=>t.window[10].permissionStartUs=t.window[10].primeEndUs,
    t=>delete t.window[10].permissionUs,
    t=>delete t.window[10].axEndUs,
    t=>t.window[11].reviewUs--,
    t=>delete t.window[11].checkedUs,
    t=>t.window[11].postUs=t.window[11].checkedUs-1,
    t=>{for (const r of t.window.slice(8,11)) r.primeStartUs=t.window[8].axBeginUs+1},
    t=>{for (const r of t.window.slice(8,11)) r.primeEndUs++},
  ]) {
    const t=pairedTranscript(9)
    damage(t)
    assert.equal(scoreTiming('adaptive',t,true).confirmed,false,String(damage))
  }
  const t=pairedTranscript(3)
  t.window.at(-1).result='changed'
  delete t.window.at(-1).primeEndUs
  assert.equal(scoreTiming('adaptive-structure',t,true).confirmed,false)
})

test('paired timing charges the fourth frame to the third check without resetting its idle clock',()=>{
  for (const idle of [60000,60001]) {
    const t=pairedTranscript(9)
    const shift=t.window[8].checkedUs+idle-t.window[10].ptsUs
    for (const r of t.window.slice(9)) for (const key of Object.keys(r)) {
      if (key.endsWith('Us') && !(r.seq===4 && (key==='thirdUs' || key.startsWith('prime')))) r[key]+=shift
    }
    const s=scoreTiming('adaptive',t,true)
    assert.equal(s.summary.minPrimeSpareUs,60000-idle)
    assert.equal(s.confirmed,idle===60000)
  }
})

test('paired timing enforces both ages at the actual post, including a late final check',()=>{
  for (const delay of [0,20000]) for (const excess of [0,1]) {
    const t=pairedTranscript(9)
    const [third,,review,press]=t.window.slice(8)
    // Ten milliseconds of slack on the other clock in each case.
    review.ptsUs+=delay
    review.receivedUs+=delay
    for (const key of ['copiedUs','axBeginUs','axEndUs','checkedUs','reviewCheckedUs','endUs']) review[key]+=delay
    press.reviewUs=review.ptsUs
    const limit=Math.min(third.ptsUs+120000,review.ptsUs+60000)
    const shift=limit+excess-press.postUs
    for (const r of t.window.slice(11)) for (const key of Object.keys(r)) {
      if (key.endsWith('Us') && key!=='thirdUs' && key!=='reviewUs') r[key]+=shift
    }
    const {confirmed,summary}=scoreTiming('adaptive',t,true)
    assert.equal(confirmed,!excess)
    assert.equal(Math.min(summary.press.thirdSpareUs,summary.press.fourthSpareUs),excess?-1:0)
  }
})

test('review timing identifies the recorded Blender timeout without claiming a post',()=>{
  const t=pairedTranscript(4)
  const [third,prime,review]=t.window.slice(8)
  // P5.7 first supervised review, relative to frame three's source time.
  const base=third.ptsUs
  t.window.pop() // No press request was possible.
  for (const k of ['permissionStartUs','permissionEndUs','reviewCheckedUs']) delete review[k]
  Object.assign(review,{result:'expired',phase:'review-end',reason:'third-age',
    title:'private',pixels:[42],arbitraryUs:9})
  const offsets={beginUs:80634,permissionUs:88721,identityUs:89286,requestUs:90998,preflightUs:90998,
    callUs:90999,ptsUs:106662,receivedUs:115951,copiedUs:116139,axBeginUs:116676,
    rootCheckedUs:117135,axEndUs:133756,checkedUs:134725,endUs:134855}
  for (const [k,v] of Object.entries(offsets)) review[k]=base+v
  for (const r of [third,prime,review])
    Object.assign(r,{primeStartUs:base+8473,primeEndUs:base+50162})
  Object.assign(t.window[7],{receivedUs:base+7897,copiedUs:base+8206,endUs:base+8241})
  Object.assign(third,{beginUs:base+8470,axBeginUs:base+9461,rootCheckedUs:base+13837,
    axEndUs:base+49047,checkedUs:base+50162,endUs:base+51127})
  Object.assign(prime,{beginUs:base+53958,endUs:base+53972})
  const s=scoreTiming('adaptive',t,true)
  assert.equal(s.confirmed,false)
  assert.equal(s.summary.failedWindow.reason,'third-age')
  assert.equal(s.summary.press,undefined)
  assert.deepEqual(s.summary.review,{
    thirdToStartUs:80634,permissionWaitUs:8087,permissionToRequestUs:2277,
    requestToPtsUs:15664,ptsToReceiveUs:9289,requestToReceiveUs:24953,copyUs:188,
    axUs:17080,thirdToEndUs:134855,thirdSpareAtEndUs:-14855,fourthSpareAtEndUs:31807,
  })
  assert.doesNotMatch(JSON.stringify(s),/private|pixels|arbitraryUs/)
  // Only a measured native check may supply the precise review margins.
  Object.assign(review,{permissionStartUs:prime.beginUs+1,permissionEndUs:review.beginUs,
    reviewCheckedUs:base+134800})
  const expired=scoreTiming('adaptive',t,true)
  assert.equal(expired.confirmed,false)
  assert.equal(expired.summary.review.thirdSpareUs,-14800)
  assert.equal(expired.summary.review.fourthSpareUs,31862)
  assert.equal(expired.summary.review.checkedToEndUs,55)
})

test('press timing measures slack at the post separately from the review reply',()=>{
  const t=pairedTranscript(9)
  const {summary,confirmed}=scoreTiming('adaptive',t,true)
  assert.equal(confirmed,true)
  assert.equal(summary.review.thirdSpareUs,61500)
  assert.equal(summary.review.fourthSpareUs,51500)
  assert.equal(summary.review.thirdSpareAtEndUs,61000)
  assert.equal(summary.review.fourthSpareAtEndUs,51000)
  assert.equal(summary.review.permissionProbeUs,4300)
  assert.equal(summary.review.permissionBeforeStartUs,4300)
  assert.equal(summary.review.permissionWaitUs,2500)
  const prePost={reviewEndToStartUs:1000,axUs:1700,permissionProbeUs:1150,
    permissionAxOverlapUs:1100,joinedToCheckedUs:150}
  assert.deepEqual(summary.press,{...prePost,checkedToPostUs:5000,startToPostUs:7000,
    thirdSpareUs:53000,fourthSpareUs:43000})
  const press=t.window[11]
  delete press.postUs
  Object.assign(press,{result:'expired',reason:'review-age',phase:'post'})
  const stopped=scoreTiming('adaptive',t,true)
  assert.equal(stopped.confirmed,false)
  assert.deepEqual(stopped.summary.press,prePost)
})

test('paired review and press require fresh, correctly scoped permission probes',()=>{
  for (const damage of [
    (p,r)=>delete r.permissionStartUs,
    (p,r)=>delete r.permissionEndUs,
    (p,r)=>r.permissionStartUs=p.beginUs-1,
    (p,r)=>r.permissionEndUs=r.permissionStartUs-1,
    (p,r)=>r.permissionEndUs=r.permissionUs+1,
    (p,r)=>delete r.reviewCheckedUs,
    (p,r)=>r.reviewCheckedUs=r.checkedUs-1,
    (p,r)=>r.reviewCheckedUs=r.endUs+1,
    (p,r,a)=>delete a.postPermissionStartUs,
    (p,r,a)=>delete a.postPermissionEndUs,
    (p,r,a)=>delete a.postPermissionJoinedUs,
    (p,r,a)=>a.postPermissionStartUs=a.beginUs-1,
    (p,r,a)=>a.postPermissionEndUs=a.postPermissionStartUs-1,
    (p,r,a)=>a.postPermissionJoinedUs=a.postPermissionEndUs-1,
    (p,r,a)=>a.postPermissionJoinedUs=a.axEndUs-1,
    (p,r,a)=>a.postPermissionJoinedUs=a.checkedUs+1,
    (p,r,a)=>a.postPermissionJoinedUs='private',
    (p,r,a)=>r.postPermissionStartUs=a.postPermissionStartUs,
    (p,r,a)=>a.reviewCheckedUs=r.reviewCheckedUs,
    (p,r)=>p.reviewCheckedUs=r.reviewCheckedUs,
  ]) {
    const t=pairedTranscript(9)
    damage(...t.window.slice(9,12))
    const s=scoreTiming('adaptive',t,true)
    assert.equal(s.confirmed,false,String(damage))
    assert.doesNotMatch(JSON.stringify(s),/private/)
  }
  const t=pairedTranscript(9)
  const [prime,review,press]=t.window.slice(9)
  review.permissionStartUs=prime.beginUs
  review.permissionEndUs=review.permissionUs
  press.postPermissionStartUs=press.postPermissionEndUs=press.postPermissionJoinedUs=press.checkedUs
  const s=scoreTiming('adaptive',t,true)
  assert.equal(s.confirmed,true)
  assert.equal(s.summary.review.permissionBeforeStartUs,review.beginUs-prime.beginUs)
  assert.equal(s.summary.press.permissionProbeUs,0)
  assert.equal(s.summary.press.permissionAxOverlapUs,0)
  review.permissionStartUs=review.permissionUs
  const late=scoreTiming('adaptive',t,true)
  assert.equal(late.confirmed,true)
  assert.equal(late.summary.review.permissionBeforeStartUs,0)
})

test('zero, missing and mismatched fourth-frame evidence are distinct',()=>{
  const t=pairedTranscript(9)
  const score=()=>scoreTiming('adaptive',t,true)
  const review=t.window[10]
  review.permissionUs=review.beginUs
  assert.equal(score().summary.review.permissionWaitUs,0)
  delete review.permissionUs
  assert.equal(score().confirmed,false)
  assert.ok(!('permissionWaitUs' in score().summary.review))
  review.thirdUs++
  assert.equal(score().summary.review.thirdSpareUs,undefined)
  assert.equal(score().summary.press.thirdSpareUs,undefined)
  review.axEndUs=review.axBeginUs-1
  assert.equal(score().summary.review.axUs,undefined)
  t.window.push({...review})
  assert.equal(score().summary.review,undefined)
  assert.equal(scoreTiming('adaptive-denied',pairedTranscript(2),true).summary.review,undefined)
})

function overlapTranscript(count=9) {
  const t=pairedTranscript(count)
  if (count<4) return t
  const [capture,press]=t.window.slice(10)
  const review={v:1,seq:4,op:'review',result:'ok',beginUs:capture.copiedUs+50}
  for (const key of ['thirdUs','requestUs','ptsUs']) review[key]=capture[key]
  for (const key of ['axBeginUs','axEndUs','checkedUs','reviewCheckedUs','endUs']) {
    review[key]=capture[key]
    delete capture[key]
  }
  for (const row of [review,press]) {
    Object.assign(row,{rootChildren:4,rootActionReads:0,rootLanes:4,rootCheckedUs:row.axBeginUs+10})
  }
  capture.op='prefetch'
  capture.endUs=capture.copiedUs+10
  t.window.splice(11,0,review)
  return t
}

test('overlap separates prefetch and review while preserving paired decisions and the later readbacks',()=>{
  for (const [name,count] of [['adaptive',9],['adaptive-partial',5],['adaptive-denied',2],
    ['adaptive-structure',3],['adaptive-near',3]]) {
    const t=overlapTranscript(count)
    if (count===3) t.window.at(-1).result='changed'
    const {confirmed,summary,window}=scoreTiming(name,t,true,true)
    assert.equal(confirmed,true,name)
    assert.equal(window.length,count*3+Number(count>=4))
    if (count<4) {
      assert.equal(summary.prefetch,undefined)
      continue
    }
    assert.deepEqual(window.slice(9,14).map(r=>r.op),['prime','prefetch','review','press','prime'])
    assert.equal(summary.prefetch.thirdToStartUs,30500)
    assert.equal(summary.prefetch.permissionWaitUs,2500)
    assert.equal(summary.prefetch.primeToRequestUs,23000)
    assert.equal(summary.prefetch.primeIdleUs,38000)
    assert.equal(summary.prefetch.requestToPtsUs,15000)
    assert.equal(summary.prefetch.requestToReceiveUs,20000)
    assert.equal(summary.prefetch.copyUs,1000)
    assert.equal(summary.prefetch.endToReviewStartUs,40)
    assert.equal(summary.prefetch.thirdSpareAtEndUs,63990)
    assert.equal(summary.prefetch.fourthSpareAtEndUs,53990)
    assert.equal(summary.review.thirdToStartUs,56050)
    assert.equal(summary.review.fourthToStartUs,6050)
    assert.equal(summary.review.requestToPtsUs,undefined)
    assert.equal(summary.review.axUs,1700)
    assert.equal(summary.review.thirdSpareUs,61500)
    assert.equal(summary.review.fourthSpareUs,51500)
    assert.equal(summary.press.thirdSpareUs,53000)
    assert.equal(summary.press.fourthSpareUs,43000)
    assert.equal(scoreTiming(name,t,true).confirmed,false)
    assert.equal(scoreTiming(name,t,false,true).confirmed,false)
    assert.equal(scoreTiming(name,pairedTranscript(count),true,true).confirmed,false)
  }
})

test('overlap requires one authorized prefetch, the same buffered frame and two independent AX checks',()=>{
  for (const damage of [
    t=>t.ax[6].ok=false,
    t=>t.ax[6].leaseAgeUs=117000,
    t=>t.window.splice(10,1),
    t=>t.window.splice(10,0,{...t.window[10]}),
    t=>t.window.splice(11,1),
    t=>t.window[6].armAcceptedUs=t.window[5].endUs-1,
    t=>t.window[10].beginUs=t.window[9].endUs-1,
    t=>t.window[10].seq=5,
    t=>t.window[10].primeEndUs++,
    t=>t.window[10].permissionStartUs=t.window[9].beginUs-1,
    t=>delete t.window[10].permissionEndUs,
    t=>t.window[10].thirdUs++,
    t=>t.window[10].ptsUs++,
    t=>t.window[10].postUs=t.window[10].endUs,
    t=>t.window[10].axBeginUs=t.window[10].copiedUs,
    t=>t.window[11].beginUs=t.window[10].endUs-1,
    t=>t.window[11].thirdUs++,
    t=>t.window[11].requestUs++,
    t=>t.window[11].ptsUs++,
    t=>t.window[11].receivedUs=t.window[10].receivedUs,
    t=>t.window[11].axBeginUs=t.window[10].copiedUs,
    t=>delete t.window[11].rootCheckedUs,
    t=>delete t.window[11].axEndUs,
    t=>delete t.window[11].reviewCheckedUs,
    t=>t.window[12].beginUs=t.window[11].endUs-1,
    t=>t.window[12].postPermissionStartUs=t.window[11].endUs,
    t=>t.window[12].axBeginUs=t.window[11].axBeginUs,
    t=>delete t.window[12].checkedUs,
    t=>t.window[12].reviewUs++,
    t=>t.window[13].beginUs=t.window[12].endUs-1,
  ]) {
    const t=overlapTranscript()
    damage(t)
    assert.equal(scoreTiming('adaptive',t,true,true).confirmed,false,String(damage))
  }
})

test('only the third overlap frame lifts the five-child paired worker cap',()=>{
  const t=overlapTranscript()
  const score=()=>scoreTiming('adaptive',t,true,true)
  const rows=t.window.filter(r=>r.op==='frame')
  for (const row of rows)
    Object.assign(row,{rootChildren:5,rootActionReads:1,rootLanes:row.seq===3 ? 3 : 2})
  assert.equal(score().confirmed,true)
  assert.equal(score().summary.thirdRootLanes,3)
  for (const row of rows) {
    const old=row.rootLanes
    row.rootLanes=old===2 ? 3 : 2
    assert.equal(score().confirmed,false)
    if (row.seq===3) assert.equal(score().summary.thirdRootLanes,undefined)
    row.rootLanes=old
  }
  const paired=pairedTranscript(9)
  Object.assign(paired.window[8],rows[2])
  assert.equal(scoreTiming('adaptive',paired,true).confirmed,false)
  paired.window[8].rootLanes=2
  assert.equal(scoreTiming('adaptive',paired,true).confirmed,true)
})

test('overlap does not renew the inherited preflight or either age at review and posting',()=>{
  for (const excess of [0,1]) {
    const t=overlapTranscript()
    const [capture,review]=t.window.slice(10)
    const delta=60000+excess-(capture.ptsUs-capture.primeEndUs)
    for (const r of t.window.slice(9)) for (const key of Object.keys(r)) {
      if (key.endsWith('Us') && !(r.seq===4 && (key==='thirdUs' || key.startsWith('prime')))) r[key]+=delta
    }
    const s=scoreTiming('adaptive',t,true,true)
    assert.equal(s.summary.minPrimeSpareUs,0-excess)
    assert.equal(s.confirmed,!excess)
    assert.equal(review.ptsUs,capture.ptsUs)
    for (const delay of [0,20000]) {
      const u=overlapTranscript()
      const [c,r,p]=u.window.slice(10)
      for (const key of ['ptsUs','receivedUs','copiedUs','endUs']) c[key]+=delay
      for (const key of Object.keys(r)) if (key.endsWith('Us') &&
        key!=='thirdUs' && key!=='requestUs') r[key]+=delay
      p.reviewUs=c.ptsUs
      const shift=Math.min(c.thirdUs+120000,c.ptsUs+60000)+excess-p.postUs
      for (const row of u.window.slice(12)) for (const key of Object.keys(row)) {
        if (key.endsWith('Us') && key!=='thirdUs' && key!=='reviewUs') row[key]+=shift
      }
      const {confirmed,summary}=scoreTiming('adaptive',u,true,true)
      assert.equal(confirmed,!excess)
      assert.equal(Math.min(summary.press.thirdSpareUs,summary.press.fourthSpareUs),0-excess)
    }
  }
})

test('interrupted prefetch keeps only observed, bound intervals without fabricating a review or post',()=>{
  const t=overlapTranscript()
  t.window.splice(11)
  const capture=t.window.at(-1)
  Object.assign(capture,{result:'expired',reason:'prime-idle',phase:'pts',title:'private',pixels:[42]})
  const s=scoreTiming('adaptive',t,true,true)
  assert.equal(s.confirmed,false)
  assert.deepEqual(s.summary.failedWindow,{op:'prefetch',seq:4,result:'expired',reason:'prime-idle',phase:'pts'})
  assert.equal(s.summary.prefetch.requestToPtsUs,15000)
  assert.equal(s.summary.prefetch.endToReviewStartUs,undefined)
  assert.equal(s.summary.review,undefined)
  assert.equal(s.summary.press,undefined)
  assert.doesNotMatch(JSON.stringify(s),/private|pixels/)
  for (const damage of [
    w=>w[10].ptsUs++,
    w=>w[10].thirdUs++,
    w=>delete w[10].requestUs,
    w=>w.splice(10,0,{...w[10]}),
    w=>w.splice(10,1),
  ]) {
    const u=overlapTranscript()
    damage(u.window)
    const r=scoreTiming('adaptive',u,true,true)
    assert.equal(r.confirmed,false)
    assert.equal(r.summary.prefetch?.endToReviewStartUs,undefined)
    assert.equal(r.summary.review?.fourthSpareUs,undefined)
    assert.equal(r.summary.press?.fourthSpareUs,undefined)
  }
})

function boundaryTranscript() {
  const t=overlapTranscript()
  const [review,press]=t.window.slice(11)
  for (const r of [review,press]) {
    Object.assign(r,{
      identityStartUs:r.beginUs+20,
      displayEndUs:r.axBeginUs+6,
      appReadEndUs:r.axBeginUs+8,
      windowReadEndUs:r.axBeginUs+(r===review?5:9),
      rootBatchStartUs:r.rootCheckedUs+3,
      rootBatchEndUs:r.axEndUs-(r===review?10:20),
    })
  }
  press.postGateUs=press.postUs
  return t
}

test('review and press time their own identity, AX root, sibling batch and remaining checks',()=>{
  const t=boundaryTranscript()
  const score=()=>scoreTiming('adaptive',t,true,true)
  const {confirmed,summary:{review,press}}=score()
  assert.equal(confirmed,true)
  for (const [r,expected] of [[review,[50,30,5,1677,63950,53950,62000,52000]],
    [press,[100,80,9,1667,60000,50000,58000,48000]]]) {
    assert.deepEqual([r.startToAxUs,r.identityPrefixUs,r.axToWindowReadUs,r.rootBatchUs,
      r.thirdSpareAtStartUs,r.fourthSpareAtStartUs,r.thirdSpareAtCheckUs,r.fourthSpareAtCheckUs],expected)
    assert.equal(r.axToDisplayUs,6)
    assert.equal(r.identityUs,r.identityPrefixUs+6)
    assert.equal(r.axToAppReadUs,8)
    assert.equal(r.axRootUs,10)
    assert.equal(r.axChildrenUs,1690)
    assert.equal(r.axToCheckedUs,200)
  }
  assert.equal(review.checkedToReviewUs,500)
  assert.equal(press.checkedToGateUs,5000)
  assert.equal(press.thirdSpareAtGateUs,press.thirdSpareUs)
  assert.equal(press.fourthSpareAtGateUs,press.fourthSpareUs)
  // Either read can finish first in the concurrent review. Zero-duration
  // samples (including an empty child list) survive microsecond rounding.
  t.window[11].windowReadEndUs=t.window[11].rootCheckedUs
  t.window[12].displayEndUs=t.window[12].windowReadEndUs
  for (const r of t.window.slice(11,13))
    Object.assign(r,{rootChildren:0,rootLanes:0,rootActionReads:0,rootBatchEndUs:r.rootBatchStartUs})
  assert.equal(score().confirmed,true)
  assert.equal(score().summary.review.rootBatchUs,0)
})

test('overlap boundary probes must be complete, correctly scoped and independently ordered',()=>{
  for (const i of [11,12]) {
    for (const key of ['identityStartUs','displayEndUs','appReadEndUs','windowReadEndUs','rootBatchStartUs',
      'rootBatchEndUs',...(i===12?['postGateUs']:[])]) {
      for (const bad of [undefined,-1,1.5,'private',Number.MAX_SAFE_INTEGER+1]) {
        const t=boundaryTranscript()
        if (bad===undefined) delete t.window[i][key]
        else t.window[i][key]=bad
        const s=scoreTiming('adaptive',t,true,true)
        assert.equal(s.confirmed,false,i+' '+key+' '+bad)
        assert.doesNotMatch(JSON.stringify(s),/private/)
      }
    }
    for (const change of [
      r=>r.identityStartUs=r.beginUs-1,
      r=>r.identityStartUs=r.axBeginUs+1,
      r=>r.displayEndUs=r.axBeginUs-1,
      r=>r.displayEndUs=r.rootCheckedUs+1,
      r=>r.appReadEndUs=r.axBeginUs-1,
      r=>r.appReadEndUs=r.rootCheckedUs+1,
      r=>r.windowReadEndUs=r.axBeginUs-1,
      r=>r.windowReadEndUs=r.rootCheckedUs+1,
      r=>r.rootBatchStartUs=r.rootCheckedUs-1,
      r=>r.rootBatchEndUs=r.rootBatchStartUs-1,
      r=>r.rootBatchEndUs=r.axEndUs+1,
    ]) {
      const t=boundaryTranscript()
      change(t.window[i])
      assert.equal(scoreTiming('adaptive',t,true,true).confirmed,false,String(change))
    }
  }
  for (const change of [
    w=>w[8].identityStartUs=w[8].beginUs,
    w=>w[10].appReadEndUs=w[10].beginUs,
    w=>w[11].postGateUs=w[11].checkedUs,
    w=>w[12].postGateUs--,
    w=>w[12].windowReadEndUs=w[12].appReadEndUs-1,
    w=>w[12].displayEndUs=w[12].windowReadEndUs+1,
    w=>w[12].rootBatchStartUs=w[11].rootBatchStartUs,
    w=>w[11]=overlapTranscript().window[11],
    w=>w[12]=overlapTranscript().window[12],
  ]) {
    const t=boundaryTranscript()
    change(t.window)
    assert.equal(scoreTiming('adaptive',t,true,true).confirmed,false,String(change))
  }
  const paired=pairedTranscript(9)
  paired.window[11].postGateUs=paired.window[11].postUs
  assert.equal(scoreTiming('adaptive',paired,true).confirmed,false)
})

test('a failed final gate preserves its own negative margins but never proves an actual post',()=>{
  const t=boundaryTranscript()
  t.window.splice(13)
  const p=t.window[12]
  delete p.postUs
  Object.assign(p,{result:'expired',phase:'post',reason:'third-age',
    postGateUs:p.thirdUs+120001,endUs:p.thirdUs+120010})
  const score=()=>scoreTiming('adaptive',t,true,true)
  const {confirmed,summary:{press}}=score()
  assert.equal(confirmed,false)
  assert.equal(press.thirdSpareAtGateUs,-1)
  assert.equal(press.fourthSpareAtGateUs,-10001)
  assert.equal(press.thirdSpareUs,undefined)
  assert.equal(press.checkedToPostUs,undefined)
  for (const v of [p.endUs+1,p.checkedUs-1,undefined]) {
    p.postGateUs=v
    assert.equal(score().summary.press.thirdSpareAtGateUs,undefined)
  }
  p.postGateUs=p.endUs-1
  p.reviewUs++
  assert.equal(score().summary.press?.fourthSpareAtGateUs,undefined)
})

test('legacy overlap timing keeps measured child and final-check spans without inferring a batch or gate',()=>{
  const t=overlapTranscript()
  const {confirmed,summary:{review,press}}=scoreTiming('adaptive',t,true,true)
  assert.equal(confirmed,true)
  for (const stage of [review,press]) {
    assert.equal(stage.axRootUs,10)
    assert.equal(stage.axChildrenUs,1690)
    assert.equal(stage.identityUs,undefined)
    assert.equal(stage.rootBatchUs,undefined)
  }
  assert.equal(press.thirdSpareAtCheckUs,58000)
  assert.equal(press.fourthSpareAtCheckUs,48000)
  assert.equal(press.thirdSpareAtGateUs,undefined)
})

test('only detailed overlap checks use two lanes for five children with one action read',()=>{
  for (const [make,n,a,lanes] of [
    [boundaryTranscript,5,1,2],[overlapTranscript,5,1,5],
    [boundaryTranscript,5,0,5],[boundaryTranscript,5,2,5],
    [boundaryTranscript,4,1,4],[boundaryTranscript,6,1,3],
  ]) {
    const t=make()
    const checks=t.window.slice(11,13)
    for (const row of checks) Object.assign(row,{rootChildren:n,rootActionReads:a,rootLanes:lanes})
    const score=()=>scoreTiming('adaptive',t,true,true)
    assert.equal(score().confirmed,true)
    for (const row of checks) {
      row.rootLanes=lanes===2?5:2
      assert.equal(score().confirmed,false,row.op)
      row.rootLanes=lanes
    }
  }
})

function axStopTranscript(op) {
  const t=boundaryTranscript()
  const reviewing=op==='review'
  t.window.splice(reviewing?12:13)
  const r=t.window.at(-1)
  for (const k of ['rootBatchEndUs','rootChildren','rootActionReads','rootLanes','axEndUs',
    'checkedUs','reviewCheckedUs','postGateUs','postUs']) delete r[k]
  Object.assign(r,{result:'expired',phase:reviewing?'review-ax':'post-ax',
    reason:reviewing?'review-age':'third-age',axStopUs:r.thirdUs+(reviewing?110001:120001)})
  r.endUs=r.axStopUs+500 // Joining workers does not move the deadline observation.
  if (!reviewing) r.postPermissionJoinedUs=r.axStopUs+150
  return t
}

test('an interrupted fourth AX pass reports only the observed stop, never a gate or successful post',()=>{
  for (const op of ['review','press']) {
    const t=axStopTranscript(op)
    const row=t.window.at(-1)
    const score=()=>scoreTiming('adaptive',t,true,true)
    const {confirmed,summary}=score()
    assert.equal(confirmed,false)
    assert.equal(summary.failedWindow.phase,row.phase)
    assert.equal(summary[op].thirdSpareAtAxStopUs,op==='review'?9999:-1)
    assert.equal(summary[op].fourthSpareAtAxStopUs,op==='review'?-1:-10001)
    for (const k of ['axUs','rootBatchUs','thirdSpareAtCheckUs','thirdSpareAtGateUs','thirdSpareUs',
      'fourthSpareAtCheckUs','fourthSpareAtGateUs','fourthSpareUs','checkedToPostUs'])
      assert.equal(summary[op][k],undefined,k)
    delete row.axStopUs
    assert.equal(score().summary.failedWindow.phase,row.phase)
    assert.equal(score().summary[op].thirdSpareAtAxStopUs,undefined)
  }
})

test('AX stops reject the wrong phase, mismatched clocks, conflicting completion or an early timestamp',()=>{
  for (const op of ['review','press']) {
    const t=boundaryTranscript()
    const row=t.window.find(r=>r.op===op)
    row.axStopUs=row.axEndUs
    assert.equal(scoreTiming('adaptive',t,true,true).confirmed,false)
    for (const change of [
      r=>r.axStopUs=r.endUs+1,
      r=>r.axStopUs=r.axBeginUs-1,
      r=>r.axStopUs=r.rootBatchStartUs+5,
      r=>r.axStopUs='private',
      r=>r.thirdUs++,
      r=>r.result='ok',
      r=>r.phase=op==='review'?'post-ax':'review-ax',
      r=>r.reason=op==='review'?'third-age':'review-age',
      r=>r.postGateUs=r.axStopUs,
      r=>r.checkedUs=r.axStopUs,
    ]) {
      const u=axStopTranscript(op)
      change(u.window.at(-1))
      const s=scoreTiming('adaptive',u,true,true)
      assert.equal(s.confirmed,false)
      assert.equal(s.summary[op]?.thirdSpareAtAxStopUs,undefined,String(change))
      assert.equal(s.summary[op]?.fourthSpareAtAxStopUs,undefined,String(change))
      assert.doesNotMatch(JSON.stringify(s),/private/)
    }
  }
})

function concurrentComparison() {
  const t=overlapTranscript()
  for (const i of [8,11]) {
    const r=t.window[i]
    Object.assign(r,{compareStartUs:r.axBeginUs-10,compareEndUs:r.axEndUs,compareJoinUs:r.checkedUs})
  }
  return t
}

test('a third or fourth comparison can finish before or after AX without renewing the source',()=>{
  for (const endsLate of [false,true]) {
    const t=concurrentComparison()
    if (endsLate) for (const i of [8,11]) {
      const r=t.window[i]
      r.compareStartUs=r.axEndUs
      r.compareJoinUs=r.compareEndUs=r.checkedUs+1
    }
    const d=scoreTiming('adaptive',t,true,true,true)
    assert.ok(d.confirmed)
    for (const [i,key] of [[8,'thirdComparison'],[11,'fourthComparison']]) {
      const r=t.window[i]
      assert.equal(d.summary[key].axOverlapUs,endsLate?0:r.axEndUs-r.axBeginUs)
      assert.equal(d.summary[key].afterCheckUs,Number(endsLate))
    }
  }
})

test('timing rejects partial, misplaced, backdated and unjoined pixel work',()=>{
  for (const i of [8,11]) for (const fault of [
    (r,t)=>{ t.window[i-1].compareEndUs=r.compareEndUs },
    r=>{ delete r.compareStartUs },
    r=>{ r.compareStartUs=r.beginUs-1 },
    r=>{ r.compareEndUs=r.compareStartUs-1 },
    r=>{ r.compareJoinUs=r.checkedUs-1 },
    r=>{ r.compareJoinUs=(r.reviewCheckedUs??r.endUs)+1 },
    r=>{ r.compareEndUs=r.compareJoinUs+1 },
    r=>{ r.compareEndUs=NaN },
  ]) {
    const t=concurrentComparison()
    fault(t.window[i],t)
    assert.equal(scoreTiming('adaptive',t,true,true).confirmed,false)
  }
  assert.equal(scoreTiming('adaptive',overlapTranscript(),true,true,true).confirmed,false)
  assert.equal(scoreTiming('adaptive',overlapTranscript(),true,true).confirmed,true)
  assert.equal(scoreTiming('adaptive-denied',overlapTranscript(2),true,true,true).confirmed,true)
})

test('only the five-child third frame with one action list may widen in P5.13',()=>{
  const t=concurrentComparison()
  const check=()=>scoreTiming('adaptive',t,true,true,true)
  const third=t.window[8]
  Object.assign(third,{rootChildren:5,rootActionReads:1,rootLanes:5})
  assert.ok(check().confirmed)
  assert.equal(check().summary.thirdRootLanes,5)
  for (const [k,value] of [['rootLanes',3],['rootChildren',6],['rootActionReads',2]]) {
    const saved=third[k]
    third[k]=value
    assert.equal(check().confirmed,false,k)
    third[k]=saved
  }
  Object.assign(t.window[5],{rootChildren:5,rootActionReads:1,rootLanes:5})
  assert.equal(check().confirmed,false)
})
