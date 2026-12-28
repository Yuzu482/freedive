import type {Box,VisualTemplate} from './visual.js'

// Only an opt-in external binding uses this. The matcher owns each byte
// plane and has already checked both templates and full-window uniqueness.
// Protect the surroundings even if just one channel of one pixel changes.
const inset=8
const tile=16

function contains(box:Box,x:number,y:number,pad=0) {
  return x>=box.x-pad && y>=box.y-pad &&
    x<box.x+box.width+pad && y<box.y+box.height+pad
}

export function canvasMotion() {
  let anchor:Uint32Array|undefined, previous:Uint32Array|undefined
  let tiles:Uint8Array|undefined
  let retired=false, transitioned=false

  function close() {
    retired=true
    anchor?.fill(0)
    if (previous!==anchor) previous?.fill(0)
    anchor=previous=undefined
    tiles=undefined
  }

  // Bound both total drift and adjacent-frame change. Only the first
  // independently matched result may establish a new baseline. No timer,
  // ordinary animation or failed result match can renew a reference.
  function accept({width,height,pixels}:VisualTemplate,box:Box,marker:Box,
      after:boolean,toggle:boolean,fresh:()=>boolean) {
    if (retired || !fresh() || retired) return false
    const frame=new Uint32Array(pixels.buffer,pixels.byteOffset,pixels.length/4)
    const columns=Math.ceil(width/tile)
    if (!anchor) {
      // An allowed transition must never alter the other witness's guard.
      const apart=box.x+box.width+inset<=marker.x || marker.x+marker.width+inset<=box.x ||
        box.y+box.height+inset<=marker.y || marker.y+marker.height+inset<=box.y
      if (after || !apart) return false
      anchor=previous=frame
      tiles=new Uint8Array(columns*Math.ceil(height/tile))
      return true
    }
    if (!previous || !tiles || frame.length!==anchor.length || transitioned && !after) return false
    const first=anchor, prior=previous, changed=tiles
    // A panel can repaint more of the window than a caret. This budget
    // applies only on the matched transition, never before a click.
    const transition=after && !transitioned
    const maxTiles=Math.ceil(changed.length/(transition?2:4))
    const maxPixels=Math.floor(frame.length/(transition?4:16))
    changed.fill(0)
    let count=0, touched=0
    for (let i=0;i<frame.length;i++) {
      if ((i&131071)===0 && (!fresh() || retired)) return false
      if (frame[i]===first[i] && frame[i]===prior[i]) continue
      const x=i%width, y=Math.floor(i/width)
      // Only an already validated state transition can change these
      // interiors. The surrounding ring never receives an exemption.
      if (transition && (contains(marker,x,y) || toggle && contains(box,x,y))) continue
      if (contains(box,x,y,inset) || contains(marker,x,y,inset) || ++count>maxPixels) return false
      const cell=(y>>4)*columns+(x>>4)
      if (!changed[cell]) {
        if (++touched>maxTiles) return false
        changed[cell]=1
      }
    }
    if (!fresh() || retired) return false
    if (prior!==first) prior.fill(0)
    if (transition) {
      first.fill(0)
      anchor=frame
      transitioned=true
    }
    previous=frame
    return true
  }
  return {accept,close}
}
