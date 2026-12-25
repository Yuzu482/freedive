import test from 'node:test'
import assert from 'node:assert/strict'
import { VisualTracker } from '../../experiments/visual-p1/tracker.ts'
import { Sequence, image, outline, square } from './samples.mjs'

function play(count, make, options = {}) {
  const tracker=new VisualTracker(options)
  const q=new Sequence(options.width,options.height)
  const reports=[]
  for (let i=0; i<count; i++) {
    const frame=q.send(make(i))
    if (frame) reports.push(tracker.accept(frame))
  }
  return {tracker,reports,shifts:reports.filter(r=>r.structure)}
}

test('8x8 gradual colour ramps survive reference refresh and never prove motion', () => {
  for (const levels of [[0,16,32,48,64,80,96],[100,105,110,115,120,125,130]]) {
    const make=i=>square(levels[i])
    const {reports,shifts}=play(levels.length,make,{width:64,height:64})
    assert.equal(reports.at(-1).appearance.delta,levels.at(-1)-levels[0])
    assert.equal(shifts.length,0)
    assert.equal(play(levels.length,make,{width:64,height:64,mode:'previous'}).reports.some(r=>r.appearance),false)
  }
})

test('deforming at 0.2 px per frame across tile seams retains cumulative 2D displacement', () => {
  for (const axis of ['x','y']) for (const sign of [-1,1]) {
    const {shifts,reports} = play(31,i=>outline({shift:sign*i*0.2,center:63.5,axis,bulge:true}))
    assert.ok(shifts.length>0)
    const end=reports.at(-1).structure
    assert.equal(end.axis,axis)
    assert.ok(end.support>=3)
    assert.equal(end.fromSample,1)
    assert.ok(Math.abs(end.pixels-6*sign)<0.5, JSON.stringify(end))
    assert.ok(shifts[0].source.displayUs<=300_000)
  }
})

test('event anchor outlives short and long refreshes while a neighbouring patch blinks', () => {
  const {reports,shifts}=play(225,i=>{
    const pixels=outline({shift:i*0.01,center:62})
    pixels[0]=i%2?255:0
    return pixels
  })
  assert.ok(shifts[0].source.sample>60)
  const end=reports.at(-1).structure
  assert.equal(end.scale,'anchor')
  assert.equal(end.fromSample,1)
  assert.ok(Math.abs(end.pixels-2.24)<0.08)
})

test('global brightness, gain and clipping on a stationary edge are appearance, not movement', () => {
  for(const change of [(v,i)=>v+i*2, (v,i)=>v*(1-i/100), (v,i)=>i<3?v:v-60]) {
    const {reports,shifts}=play(44,i=>outline({illuminate:v=>change(v,i),slope:0.05}))
    assert.ok(reports.some(r=>r.appearance?.widespread))
    assert.equal(shifts.length,0)
  }
})

test('a single flash, jitter and ambiguous repeating stripes do not confirm a moving contour', () => {
  for(const fn of [
    i=>outline({shift:i===6?2:0}),
    i=>outline({shift:0.24*(i%2?1:-1)}),
    i=>image(128,96,x=>((x+i)%6)<3?180:20),
  ]) {
    const {reports,shifts}=play(24,fn)
    assert.ok(reports.length>1)
    assert.equal(shifts.length,0)
  }
})

test('a clipped ramp cannot turn loss of one side of a gradient into a moving edge', () => {
  for(const blur of [2.5,3,3.5,4,5]) {
    const {reports,shifts}=play(33,i=>outline({blur,contrast:168,background:65,illuminate:v=>v+3.5*i}))
    assert.ok(reports.some(r=>r.appearance?.widespread))
    assert.equal(shifts.length,0,'blur '+blur)
  }
})

test('a one-frame movement landing on a short or long refresh cannot fake a sustained reversal', () => {
  for(const flash of [8,60]) {
    const {shifts}=play(75,i=>{
      const p=outline({shift:i===flash?2:0})
      p[0]=i%2
      return p
    })
    assert.equal(shifts.length,0)
  }
})

test('long unchanged runs and configured low frame rates do not look like capture interruptions', () => {
  for (const fps of [1,2,15,30]) {
    const q=new Sequence(64,64), t=new VisualTracker({fps})
    t.accept(q.send(square(0),{at:0}))
    for(let i=1;i<25;i++) assert.equal(q.send(square(0),{at:Math.round(i*1e6/fps)}),undefined)
    const r=t.accept(q.send(square(30),{at:Math.round(25e6/fps)}))
    assert.equal(r.coverage.gap,false)
    assert.equal(r.coverage.unchanged,24)
    assert.equal(r.appearance.delta,30)
    assert.equal(t.accept(q.send(square(60),{at:Math.round(26e6/fps)})).coverage.gap,false)
  }
})

test('weak coherent gradients survive and texture or occlusion stays inconclusive', () => {
  const bend=play(61,i=>outline({contrast:25,blur:2.5,bulge:true,shift:i*0.05}))
  assert.ok(bend.shifts.some(r=>r.structure.pixels>2.5))
  for (const fn of [
    i=>image(128,96,x=>((x+i)%6)<3?180:20),
    i=>outline({illuminate:(v,x)=>i>0&&x>45&&x<89?110:v})
  ]) {
    const {reports,shifts}=play(12,fn)
    assert.ok(reports.some(r=>r.reason==='ambiguous'))
    assert.equal(shifts.length,0)
  }
})

test('faint isolated ramps need coherent profiles, random noise cannot supply an edge', () => {
  const visible=play(61,i=>outline({shift:i*0.05,contrast:12,blur:3,bulge:true,noise:1,seed:i}))
  assert.ok(visible.shifts.some(r=>r.structure.pixels>2.5))
  const fixed=play(61,i=>outline({contrast:12,blur:3,noise:1,seed:i,illuminate:v=>v+i}))
  assert.equal(fixed.shifts.length,0)
  const noise=play(61,i=>outline({contrast:0,noise:3,seed:i}))
  assert.equal(noise.shifts.length,0)
})

test('coherent sub-floor evidence stays unknown, without inventing a motion or colour alert', () => {
  const {reports,shifts}=play(31,i=>outline({shift:i*0.2,contrast:6,blur:2,bulge:true}))
  assert.equal(shifts.length,0)
  assert.equal(reports.at(-1).appearance,undefined)
  assert.equal(reports.at(-1).reason,'ambiguous')
})

test('a gap cancels pending confirmation but later comparisons retain its provenance', () => {
  const q=new Sequence(), tracker=new VisualTracker()
  const push=(shift,skip=0)=>tracker.accept(q.send(outline({shift}),{skip}))
  push(0)
  assert.equal(push(1).reason,'confirming')
  const gap=push(1.5,1)
  assert.equal(gap.reason,'gap')
  assert.equal(gap.structure,undefined)
  assert.equal(push(1.7).structure,undefined)
  const post=push(2)
  assert.equal(post.structure.fromSample,1)
  assert.equal(post.structure.spansGap,true)
  assert.ok(!post.coverage.gap)
  assert.equal(tracker.since().events.filter(e=>e.kind==='edge-shift').length,1)
})

test('independent observers cannot share event cursors, references or the stop lifecycle', () => {
  const a=new Sequence(64,64,'a'), b=new Sequence(64,64,'b')
  const left=new VisualTracker(),right=new VisualTracker()
  left.accept(a.send(square(0)))
  right.accept(b.send(square(160)))
  left.accept(a.send(square(160)))
  assert.equal(left.since().events.length,1)
  assert.equal(right.since().events.length,0)
  left.stop()
  assert.equal(right.accept(b.send(square(164))).appearance,undefined)
  assert.equal(right.accept(b.send(square(196))).appearance.delta,36)
  assert.equal(right.since().events[0].id,1)
  assert.equal(right.read().source.epoch,'b')
})

test('gaps are attributed independently of seq, suppressed duplicates are not missing frames', () => {
  const q=new Sequence(64,64), tracker=new VisualTracker()
  tracker.accept(q.send(square(0)))
  assert.equal(q.send(square(0)),undefined)
  const repeat=tracker.accept(q.send(square(1)))
  assert.equal(repeat.coverage.unchanged,1)
  assert.equal(repeat.coverage.gap,false)
  q.send(square(2),{skip:2,readerSkip:true})
  const gap=tracker.accept(q.send(square(3),{skip:1}))
  assert.equal(gap.coverage.readerSkipped,1)
  assert.equal(gap.coverage.nativeSkipped,3)
  assert.equal(gap.coverage.unchanged,0)
  assert.ok(gap.uncertain)
  const hidden=tracker.accept(q.send(square(3),{skip:1}))
  assert.ok(hidden.coverage.gap)
  assert.equal(hidden.coverage.readerSkipped,0)
  assert.equal(hidden.structure,undefined)
  assert.equal(tracker.since().events.length,2)
})

test('long gaps, missing or reversed display time and capture interruptions cannot bridge anchors', () => {
  const q=new Sequence(64,64), tracker=new VisualTracker()
  const play=(level,options)=>tracker.accept(q.send(square(level),options))
  assert.equal(play(0).coverage.reset,'first')
  assert.equal(play(120,{at:6e5}).coverage.reset,'long-gap')
  assert.equal(play(10,{at:601000,interrupt:true}).coverage.reset,'interrupted')
  assert.equal(play(120,{at:null}).coverage.reset,'untimed')
  assert.equal(play(10,{at:900000}).coverage.reset,'clock')
  assert.equal(play(170,{at:800000}).coverage.reset,'clock')
  assert.ok(tracker.since().events.every(e=>e.kind==='gap' && !e.evidence.appearance && !e.evidence.structure))
})

test('a confirmed stable patch rearms locally and events survive later updates, with a bounded history', () => {
  const q=new Sequence(64,64), tracker=new VisualTracker()
  const send=(i,level)=>{
    const p=square(level)
    p[p.length-2]=i%2
    return tracker.accept(q.send(p))
  }
  send(0,0)
  for(let i=1;i<13;i++) send(i,96)
  const events=tracker.since().events
  assert.deepEqual(events.map(e=>e.kind),['appearance','settled'])
  assert.equal(tracker.read().appearance,undefined)
  assert.equal(send(13,0).appearance.delta,96)
  assert.deepEqual(tracker.since(2).events.map(e=>e.kind),['appearance'])
  assert.ok(Object.isFrozen(events[0].evidence.appearance))
  for(let i=0;i<80;i++) tracker.accept(q.send(square(0),{skip:1}))
  assert.equal(tracker.since().events.length,64)
  assert.ok(tracker.since().lost>=16)
  assert.ok(!JSON.stringify(tracker.since()).match(/"tiles"|"token"|"data"|"ref"|"window_id"/))
  assert.equal(tracker.read(performance.now()+800),undefined)
  tracker.stop()
  assert.equal(tracker.read(),undefined)
  assert.equal(tracker.since().events.length,0)
  assert.throws(()=>tracker.accept(q.send(square(255))),/Closed/)
})

test('stale, cross-stream and partial resync frames cannot reuse an old region reference', () => {
  const a=new Sequence(), b=new Sequence(128,96,'other'), tracker=new VisualTracker()
  const first=a.send(outline())
  assert.throws(()=>tracker.accept({...first,source:undefined}),/source/i)
  tracker.accept(first)
  assert.throws(()=>tracker.accept(first),/Stale/)
  assert.throws(()=>tracker.accept(b.send(outline())),/Stale/)
  a.send(outline({shift:1}))
  assert.throws(()=>tracker.accept(a.send(outline({shift:2}))),/incomplete/)
  const recovered=tracker.accept(a.cache.snapshot())
  assert.equal(recovered.coverage.readerSkipped,1)
  assert.equal(recovered.structure,undefined)
  assert.equal(new VisualTracker().accept(a.cache.snapshot()).coverage.reset,'first')
})
