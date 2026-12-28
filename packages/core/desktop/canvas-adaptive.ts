import type {Box,VisualTemplate} from './visual.js'

const pad=8, tile=16
function inside(b:Box,x:number,y:number,margin=0) {
  return x>=b.x-margin && x<b.x+b.width+margin && y>=b.y-margin && y<b.y+b.height+margin
}

type Verdict = {kind:'exact'} | {kind:'redraw',dirty:Box} |
  {kind:'target'|'indicator'|'guard'|'alpha'|'structure'|'drift'|'novel'|'stale'}

// Per binding, never per application. The reference is immutable. Two
// pre-approval observations can *tighten* the budget for unfamiliar changes,
// but no observation can raise the absolute limits or change a trusted pixel.
export function adaptiveBackground(width:number,height:number,button:Box,marker:Box) {
  const columns=Math.ceil(width/tile), cells=columns*Math.ceil(height/tile)
  const maxPixels=Math.floor(width*height/16), maxCells=Math.ceil(cells/4)
  const maxStrong=Math.max(64,Math.floor(width*height/1024))
  const maxNovel=Math.max(256,Math.floor(width*height/512))
  const envelope=new Uint8Array(cells)
  let samples=0, closed=false

  function compare(frame:VisualTemplate,reference:VisualTemplate,fresh:()=>boolean):Verdict {
    const a=frame.pixels, b=reference.pixels
    // An aligned word is one complete BGRA pixel. Jump only across blocks
    // proven byte-identical, never a sampled hash. Keep the scalar path for
    // arbitrary subarray offsets, the tail, and any differing block.
    const aligned=(a.byteOffset|b.byteOffset)%4===0
    const words=aligned ? new Uint32Array(a.buffer,a.byteOffset,a.length/4) : undefined
    const base=aligned ? new Uint32Array(b.buffer,b.byteOffset,b.length/4) : undefined
    const peaks=new Uint8Array(cells), strong=new Uint8Array(cells)
    let count=0,touched=0,high=0,novel=0
    let left=width,top=height,right=-1,bottom=-1
    for (let i=0;i<a.length;i+=4) {
      if ((i&524287)===0 && (!fresh() || closed)) return {kind:'stale'}
      if (words && base && (i&31)===0 && i+32<=a.length) {
        const p=i>>>2
        if (words[p]===base[p] && words[p+1]===base[p+1] &&
            words[p+2]===base[p+2] && words[p+3]===base[p+3] &&
            words[p+4]===base[p+4] && words[p+5]===base[p+5] &&
            words[p+6]===base[p+6] && words[p+7]===base[p+7]) {
          i+=28
          continue
        }
      }
      if (a[i+3]!==b[i+3]) return {kind:'alpha'}
      if (a[i]===b[i] && a[i+1]===b[i+1] && a[i+2]===b[i+2]) continue
      const x=(i/4)%width, y=Math.floor(i/4/width)
      if (inside(button,x,y)) return {kind:'target'}
      if (inside(marker,x,y)) return {kind:'indicator'}
      if (inside(button,x,y,pad) || inside(marker,x,y,pad)) return {kind:'guard'}
      const k=(y>>4)*columns+(x>>4)
      if (++count>maxPixels || (!peaks[k] && ++touched>maxCells)) return {kind:'drift'}
      const d=Math.max(Math.abs(a[i]-b[i]),Math.abs(a[i+1]-b[i+1]),Math.abs(a[i+2]-b[i+2]))
      // Even known animation cannot hide a dense change or a distributed
      // high-contrast overlay. Allow a small, previously unseen blinking caret.
      if (d>=32 && (++strong[k]>64 || ++high>maxStrong)) return {kind:'structure'}
      if (samples>=2 && (!envelope[k] || d>envelope[k]+4) && ++novel>maxNovel) return {kind:'novel'}
      peaks[k]=Math.max(peaks[k],d)
      left=Math.min(left,x); top=Math.min(top,y)
      right=Math.max(right,x); bottom=Math.max(bottom,y)
    }
    if (!fresh() || closed) return {kind:'stale'}
    if (samples<2) {
      for (let i=0;i<cells;i++) envelope[i]=Math.max(envelope[i],peaks[i])
      samples++
    }
    return count ? {kind:'redraw',dirty:{x:left,y:top,width:right-left+1,height:bottom-top+1}} : {kind:'exact'}
  }
  return {compare,close(){closed=true; envelope.fill(0)}}
}
