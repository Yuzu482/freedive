import assert from 'node:assert/strict'
import {test} from 'node:test'
import {measureMotion,measureRaw} from '../src/core/motion.ts'

const grid=[160,90,10,6]
const motion=(a,b)=>measureMotion(a,b,...grid)
function scene(dx=0,dy=0,light=0,seed=17){
  return Uint8Array.from({length:160*90},(_,p)=>{
    const x=p%160-dx,y=Math.floor(p/160)-dy
    const n=Math.imul(y,821)+x+seed*113
    const bits=Math.imul(n^(n>>>12),0x9e3779b1)
    return Math.min(255,Math.max(0,36+((bits^(bits>>>16))&127)+light))
  })
}
function draw(a,x,y,w,h,color){
  for(let j=y;j<y+h;j++)a.fill(color,j*160+x,j*160+x+w)
}

test('camera search covers fast diagonal and axial shifts without border wrap',()=>{
  const a=scene()
  for(const [dx,dy] of [[24,-14],[-19,11],[0,8],[3,0],[-1,-1]]){
    const b=scene(dx,dy,25)
    const m=motion(a,b)
    assert.deepEqual([m.kind,m.dx,m.dy],['pan',dx,dy])
    assert.ok(m.confidence>.7&&m.confidence<=1)
    assert.deepEqual(m.raw,measureRaw(a,b,...grid))
    assert.ok(m.raw.every(x=>x>.25&&x<=1))
    assert.equal(Math.max(...m.local,...m.residual),0)
  }
})

test('screen-space, compensated and fixed-overlay channels tell different stories',()=>{
  const a=scene(),b=scene(8,4)
  draw(a,36,20,8,7,220)
  draw(b,36,20,8,7,220)
  const stationary=motion(a,b)
  assert.equal(stationary.kind,'pan')
  assert.ok(stationary.residual[12]>.25)
  assert.equal(Math.max(...stationary.local),0)
  draw(b,36,20,8,7,0)
  const alert=motion(a,b)
  assert.ok(alert.local[12]>.25)
  // When the entire panel changes, the old overlay has no stationary
  // anchor. A weaker response on the revealed background is possible.
  assert.ok(alert.local.every((x,i)=>i===12||x<alert.local[12]))
})

test('a small independent target survives camera motion, exposure and block noise',()=>{
  const a=scene(),b=scene(-7,5,30)
  for(let i=0;i<b.length;i++)b[i]+=((i>>2)%7)-3
  draw(b,87,39,2,2,255)
  const m=motion(a,b)
  assert.deepEqual([m.kind,m.dx,m.dy],['pan',-7,5])
  assert.ok(m.local[25]>.25&&m.residual[25]>.25)
  assert.ok(m.local.every((x,i)=>i===25||x===0))
})

test('exposure shifts including clipped highlights do not become a local event',()=>{
  const a=scene()
  for(const light of [0,32,-45,104]){
    const m=motion(a,scene(0,0,light))
    assert.equal(m.kind,'still')
    assert.equal(Math.max(...m.local,...m.residual),0)
    if(light)assert.ok(m.raw.every(x=>x>.25))
  }
})

test('ties in repeating textures remain uncertain and an unrelated scene resets motion',()=>{
  const stripes=phase=>Uint8Array.from({length:14400},(_,i)=>((i+phase)%8)*30)
  const m=motion(stripes(0),stripes(3))
  assert.deepEqual([m.kind,m.dx,m.dy,m.confidence],['unknown',0,0,0])
  assert.deepEqual(m.raw,m.local)
  const other=Uint8Array.from({length:14400},(_,i)=>Math.imul(i^0x123a5134,0xadb2335d)>>>24)
  const cut=motion(scene(),other)
  assert.deepEqual([cut.kind,cut.dx,cut.dy],['cut',0,0])
  assert.ok(cut.confidence>0&&cut.confidence<=1)
})

test('non-divisible grids cover exactly the changed cell and damp single hot pixels',()=>{
  const a=new Uint8Array(17*13),b=a.slice()
  b[b.length-1]=255
  const m=measureMotion(a,b,17,13,5,4)
  assert.equal(m.local.length,20)
  assert.ok(m.local[19]>0&&m.local[19]<.25)
  assert.ok(m.local.slice(0,-1).every(x=>x===0))
  m.raw.fill(1)
  assert.ok(Math.max(...m.residual)<.25)
})

test('invalid or oversized thumbnails are rejected before grid allocation',()=>{
  const a=scene()
  for(const args of [[160,90,0,6],[160,90,10.5,6],[160,90,10,91],
    [160,89,10,6],[160,90,Infinity,6],[160,90,10,NaN]]){
    assert.throws(()=>measureMotion(a,a,...args),/invalid-motion-grid/)
  }
  const b=new Uint8Array(257*256)
  assert.throws(()=>measureRaw(b,b,257,256,1,1),/invalid-motion-grid/)
  assert.throws(()=>motion(a,a.subarray(1)),/invalid-motion-grid/)
})

test('overlap disambiguates noisy block boundaries where the sparse probes nearly tie',()=>{
  const world=(x,y)=>{
    const z=Math.imul((x>>3)+67*(y>>3),0x45712135)
    return 65+((z^(z>>>14))&127)
  }
  const a=new Uint8Array(14400),b=a.slice()
  for(let i=0;i<a.length;i++){
    const x=i%160,y=Math.floor(i/160)
    a[i]=world(x,y)
    b[i]=world(x-5,y-2)+((Math.imul(i,0x995117bc)>>>20)%15)-7
  }
  const m=motion(a,b)
  assert.deepEqual([m.kind,m.dx,m.dy],['pan',5,2])
  assert.ok(m.local.every(v=>v<.25))
})

test('an unstable compressed edge is damped without losing a strong nearby cue',()=>{
  const a=scene(),b=scene(6,3)
  for(let i=0;i<b.length;i+=4)b[i]+=10
  let moved=0
  for(let y=30;y<45;y++)for(let x=80;x<96;x++){
    const p=y*160+x,q=p-3*160-6,d=Math.abs(a[q]-a[q+1])
    if(d>=40&&d<=72&&Math.abs(a[p]-a[q+1])>=40&&moved<14){
      moved++
      b[p]=a[q+1]
    }
  }
  assert.equal(moved,14)
  const noisy=motion(a,b)
  assert.equal(noisy.kind,'pan')
  assert.ok(noisy.residual[25]>.25&&noisy.local[25]<.25)
  draw(b,86,39,3,3,255)
  assert.ok(motion(a,b).local[25]>.25)
})
