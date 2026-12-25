import { type Canvas, type Rect, rect } from './canvas.ts'

const BLOCK = 16
const LIMIT = 192
const VERTICAL = 512
const SHORTLIST = 6

export interface Vector { readonly dx:number; readonly dy:number }
export interface Match extends Vector {
  readonly body: Rect
  readonly extended: boolean
  readonly votes: number
  readonly runnerUp: number
  readonly checked: number
  readonly verified: number
  readonly zeroSad: number
  readonly movedSad: number
}
export type Rejection = 'insufficient' | 'ambiguous' | 'competing' | 'bounds' | 'holdout'
interface Block { x:number; y:number; zero:number }

// A signed horizontal offset or a vertical offset centred on 512. LIMIT
// leaves the ranges disjoint. Zero is always evaluated separately.
const horizontal = (id: number) => id < VERTICAL-LIMIT
const dxOf = (id: number) => horizontal(id) ? id : 0
const dyOf = (id: number) => horizontal(id) ? 0 : id - VERTICAL

// At each resolution sample alternate rows and columns of the same patch.
// Scores are sums over 16 coarse or 64 fine locations.
function sad(a: Uint8Array, b: Uint8Array, stride: number, p: number, q: number, side: number) {
  let cost = 0
  for (let y=0; y<side; y+=2, p+=2*stride, q+=2*stride) {
    for (let x=0; x<side; x+=2) cost += Math.abs(a[p+x]-b[q+x])
  }
  return cost
}

function detail(a: Canvas, b: Canvas, block: Block, dx: number, dy: number) {
  const p = block.y*a.width + block.x
  return sad(a.gray,b.gray,a.width,p,p+dy*a.width+dx,BLOCK)
}

function blocks(a: Canvas, b: Canvas) {
  const fit: Block[] = [], check: Block[] = []
  // A small scrolling panel still needs dense samples inside a large window.
  // Every 16px proposal lies wholly within one aligned transport tile.
  const pitch = BLOCK * Math.max(1,Math.ceil(Math.sqrt(b.dirtyArea/115200)))
  let changed = 0
  for (let y=0, row=0; y+BLOCK<=a.height; y+=pitch, row++) {
    for (let x=0, col=0; x+BLOCK<=a.width; x+=pitch, col++) {
      if (!b.dirty[(y>>6)*b.tileColumns+(x>>6)]) continue
      const p = y*a.width+x
      const zero = sad(a.gray,b.gray,a.width,p,p,BLOCK)
      if (zero < 64*4) continue
      changed++
      let lo = 255, hi = 0
      for (let j=0; j<BLOCK; j+=2) for (let k=0; k<BLOCK; k+=2) {
        const value = a.gray[p+j*a.width+k]
        lo = Math.min(lo,value)
        hi = Math.max(hi,value)
      }
      if (hi-lo < 20) continue
      const samples = (row+col)%2 ? check : fit
      samples.push({x,y,zero})
    }
  }
  return {fit,check,changed}
}

// A hint only adds a candidate. The runner-up and withheld blocks must still
// pass on every pair, including direction reversals.
function search(a: Canvas, b: Canvas, block: Block, prior?: Vector) {
  const {x,y,zero} = block
  const p = (y>>1)*a.stride + (x>>1)
  const xs = Math.min(x,LIMIT), xe = Math.min(a.width-x-BLOCK,LIMIT)
  const ys = Math.min(y,LIMIT), ye = Math.min(a.height-y-BLOCK,LIMIT)
  const ids = new Int16Array(SHORTLIST), scores = new Float64Array(SHORTLIST)
  scores.fill(Infinity)
  for (let axis=0; axis<2; axis++) {
    const low = axis ? ys : xs, high = axis ? ye : xe
    for (let d=-low; d<=high; d+=2) {
      if (d===0) continue
      const q = p + (d>>1)*(axis ? a.stride : 1)
      const cost = sad(a.half,b.half,a.stride,p,q,BLOCK>>1)
      let j = SHORTLIST-1
      if (cost >= scores[j]) continue
      while (j && cost < scores[j-1]) {
        scores[j] = scores[j-1]
        ids[j] = ids[j-1]
        j--
      }
      scores[j] = cost
      ids[j] = axis ? VERTICAL+d : d
    }
  }
  let best = zero, second = Infinity, winner = 0
  function consider(dx: number, dy: number) {
    if ((dx===0 && dy===0) || dx < -xs || dx > xe || dy < -ys || dy > ye) return
    const id = dx || VERTICAL + dy
    if (id===winner) return
    const cost = detail(a,b,block,dx,dy)
    if (cost < best) {
      second = best
      best = cost
      winner = id
    } else if (cost < second) second = cost
  }
  if (prior) consider(prior.dx,prior.dy)
  for (const d of [-1,1]) { consider(d,0); consider(0,d) }
  for (const id of ids) {
    if (!id) continue
    for (let offset=-1; offset<=1; offset++) {
      if (horizontal(id)) consider(id+offset,0)
      else consider(0,dyOf(id)+offset)
    }
  }
  if (!winner || best > 64*9 || best*2 >= zero || second-best < 64*2) return 0
  return winner
}

// Only lines with distributed matching changes can extend the moving area.
// Isolated cursor blinks and a fixed toolbar button should not stretch it.
function span(votes: Uint32Array) {
  let peak = 0
  for (const n of votes) peak = Math.max(peak,n)
  const threshold = Math.max(5,peak*0.14)
  let start = votes.length, end = -1
  for (let i=0; i<votes.length; i++) {
    if (votes[i]<threshold) continue
    let neighbours = 0
    for (let k=Math.max(0,i-3); k<=Math.min(i+3,votes.length-1); k++)
      if (votes[k]>=threshold) neighbours++
    if (neighbours<3) continue
    start = Math.min(i,start)
    end = i
  }
  return {start,size:end-start+1}
}

// A blank page margin supplies no motion vote. Extend the supported overlap
// only while the two real images agree. A flat continuation must also share
// its colour with the inside edge. Never bridge a mismatching line.
function extend(a: Canvas, b: Canvas, dx: number, dy: number, core: Rect) {
  const shift = dy*a.width+dx
  const left = Math.max(0,dx), top = Math.max(0,dy)
  const right = a.width+Math.min(0,dx), bottom = a.height+Math.min(0,dy)
  let x0 = core.x+left, x1 = core.x+core.w+Math.min(0,dx)
  let y0 = core.y+top, y1 = core.y+core.h+Math.min(0,dy)
  function fits(start: number, step: number, inside: number, count: number, depth: number) {
    let aligned = 0, changed = 0
    for (let n=0,p=start; n<count; n++,p+=step) {
      if (Math.abs(b.gray[p]-a.gray[p-shift])>7) continue
      aligned++
      if (Math.abs(b.gray[p]-a.gray[p])>=12) changed++
    }
    if (aligned>=count*0.9 && changed>=count*0.02) return 'motion'
    // A blank gutter or rule can border a dense line of text. Accept only
    // exact coverage and a similar interior line within two analysis blocks.
    if (aligned!==count) return
    for (let d=1; d<=Math.min(depth,BLOCK*2); d++) {
      let similar = 0
      for (let n=0,p=start; n<count; n++,p+=step)
        if (Math.abs(b.gray[p]-b.gray[p+d*inside])<=7) similar++
      if (similar>=count*0.65) return 'flat'
    }
  }
  // A flat strip that continues to the image edge can equally well belong
  // to a fixed bar of the same colour. Require an observed end to that strip.
  function reach(start: number, step: number, inside: number, count: number, depth: number, room: number) {
    let flat = false
    for (let i=0; i<room; i++) {
      const evidence = fits(start-i*inside,step,inside,count,depth+i)
      if (!evidence) return i
      flat = evidence==='flat'
    }
    return flat ? undefined : room
  }
  const w = a.width
  const up = reach((y0-1)*w+x0,1,w,x1-x0,y1-y0,y0-top)
  const down = reach(y1*w+x0,1,-w,x1-x0,y1-y0,bottom-y1)
  if (up===undefined || down===undefined) return
  y0 -= up
  y1 += down
  const before = reach(y0*w+x0-1,w,1,y1-y0,x1-x0,x0-left)
  const after = reach(y0*w+x1,w,-1,y1-y0,x1-x0,right-x1)
  if (before===undefined || after===undefined) return
  x0 -= before
  x1 += after
  return rect(x0-left,y0-top,x1-x0+Math.abs(dx),y1-y0+Math.abs(dy))
}

// Project agreement back into BOTH frames. A match between old (x,y) and
// new (x+dx,y+dy) supports both ends of the viewport, including the strip
// that no longer has a direct correspondence in the new frame.
function region(a: Canvas, b: Canvas, dx: number, dy: number, step: number) {
  const {width,height} = a
  const rows = new Uint32Array(height), cols = new Uint32Array(width)
  // Include both possible endpoints of every change, not just the dirty
  // coordinates in the destination. Points outside this range cannot vote.
  const {x,y,w,h} = b.extent
  const x0 = Math.max(0,-dx,x-Math.max(0,dx))
  const x1 = Math.min(width,width-dx,x+w-Math.min(0,dx))
  const y0 = Math.max(0,-dy,y-Math.max(0,dy))
  const y1 = Math.min(height,height-dy,y+h-Math.min(0,dy))
  const shift = dy*width+dx
  const old = a.gray, now = b.gray
  for (let y=y0; y<y1; y++) {
    // Stagger large-canvas votes so every row and column is represented.
    // Only the proposal is sampled. Border checks and final BGRA differences
    // always use the original resolution.
    const begin = x0+(y+Math.floor(y/step))%step
    for (let x=begin, p=y*width+x; x<x1; x+=step,p+=step) {
      const q = p+shift
      if (Math.abs(old[p]-now[q])>7) continue
      if (Math.abs(old[p]-now[p])>=12) { rows[y]++; cols[x]++ }
      if (Math.abs(old[q]-now[q])>=12) { rows[y+dy]++; cols[x+dx]++ }
    }
  }
  const across = span(cols), down = span(rows)
  if (across.size<3*BLOCK || down.size<3*BLOCK || Math.abs(dx)*2>across.size || Math.abs(dy)*2>down.size)
    return
  const core = rect(across.start,down.start,across.size,down.size)
  const body = extend(a,b,dx,dy,core)
  if (!body) return
  return {body,extended:core.w!==body.w || core.h!==body.h}
}

// Coarse sampling can discard a tied odd displacement. Independently scan
// the accepted axis at integer resolution on held-out blocks, quitting each
// competing SAD as soon as it loses. Repeated rows must not win by ordering.
function unique(a: Canvas, b: Canvas, block: Block, dx: number, dy: number, cost: number) {
  const pitch = dy ? a.width : 1
  const pos = dy ? block.y : block.x
  const size = dy ? a.height : a.width
  const low = Math.max(-LIMIT,-pos), high = Math.min(LIMIT,size-BLOCK-pos)
  const p = block.y*a.width+block.x, limit = cost+64
  trial: for (let d=low; d<=high; d++) {
    if (d===(dx||dy)) continue
    let score = 0
    const off = d*pitch
    for (let row=0; row<BLOCK; row+=2) {
      const start = p+row*a.width
      for (let col=0; col<BLOCK; col+=2) {
        score += Math.abs(a.gray[start+col]-b.gray[start+off+col])
        if (score>limit) continue trial
      }
    }
    return false
  }
  return true
}

export function estimate(a: Canvas, b: Canvas, prior?: Vector,
  sampling: 'full' | 'staggered' = 'staggered'): Match | Rejection {
  const {fit,check,changed} = blocks(a,b)
  if (fit.length < 3 || check.length < 3) return changed<6 ? 'insufficient' : 'ambiguous'
  const votes = new Map<number,number>()
  for (const block of fit) {
    const id = search(a,b,block,prior)
    if (id) votes.set(id,(votes.get(id)??0)+1)
  }
  const sorted = [...votes].sort((a,b)=>b[1]-a[1])
  const [id,best] = sorted[0] ?? [0,0]
  const runnerUp = sorted[1]?.[1] ?? 0
  if (best<3 || best<fit.length*0.20) return 'ambiguous'
  if (runnerUp*2>=best) return 'competing'
  const dx = dxOf(id), dy = dyOf(id)
  const spanSize = Math.min(b.extent.w,b.extent.h,Math.sqrt(b.dirtyArea))
  const step = sampling==='full' ? 1 : Math.max(1,Math.floor(spanSize/192))
  const extent = region(a,b,dx,dy,step)
  if (!extent) return 'bounds'
  const {body,extended} = extent

  // The vote set never decides its own acceptance. Require broad support
  // among the other checkerboard squares and improvement over zero motion.
  let checked = 0, verified = 0, zeroSad = 0, movedSad = 0
  let x0 = Infinity, y0 = Infinity, x1 = -1, y1 = -1
  for (const block of check) {
    const {x,y,zero} = block
    if (Math.min(x,x+dx) < body.x || Math.max(x,x+dx)+BLOCK > body.x+body.w ||
        Math.min(y,y+dy) < body.y || Math.max(y,y+dy)+BLOCK > body.y+body.h) continue
    const cost = detail(a,b,block,dx,dy)
    checked++
    zeroSad += zero
    movedSad += cost
    if (cost>64*9 || cost*2>=zero || !unique(a,b,block,dx,dy,cost)) continue
    verified++
    x0 = Math.min(x0,x); x1 = Math.max(x1,x+BLOCK)
    y0 = Math.min(y0,y); y1 = Math.max(y1,y+BLOCK)
  }
  if (verified<3 || verified<checked*0.55 || movedSad>zeroSad*0.48 ||
      x1-x0<(body.w-Math.abs(dx))*0.4 || y1-y0<(body.h-Math.abs(dy))*0.4)
    return 'holdout'
  return Object.freeze({dx,dy,body,extended,votes:best,runnerUp,checked,verified,zeroSad,movedSad})
}
