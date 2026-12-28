import assert from 'node:assert/strict'

// The synthetic fixture declares a 180-degree rotation for each of its
// two distinct glyphs. Copy its actual colour-managed bytes, never a live
// post-action frame. The host still has to find both globally unique hits.
export function pairedProfile(before,area,resultArea,glyph) {
  const {width,height,pixels}=before
  assert.equal(pixels.length,4*width*height)
  const after={width,height,pixels:new Uint8Array(pixels)}
  const buffers=[pixels,after.pixels]
  function clear() { for (const data of buffers) data.fill(0) }
  function pair(region,kind) {
    const expected=glyph(kind).pixels
    const offset=(x,y,i)=>4*((y+(i>>4))*width+x+(i&15))
    const hits=[]
    function plausible(x,y) {
      for (let i=0;i<256;i++) {
        const j=offset(x,y,i)
        if (pixels[j+3]!==255) return false
        for(let c=0;c<3;c++) if (Math.abs(pixels[j+c]-expected[4*i+c])>12) return false
      }
      return true
    }
    for (let y=region.y;y<=region.y+region.height-16;y++)
      for (let x=region.x;x<=region.x+region.width-16;x++)
        if (plausible(x,y)) hits.push({x,y})
    assert.equal(hits.length,1,'Expected one known calibration glyph')
    const [{x,y}]=hits
    const a=new Uint8Array(1024), b=new Uint8Array(1024)
    buffers.push(a,b)
    for (let i=0;i<256;i++) {
      const j=offset(x,y,i), k=offset(x,y,255-i)
      a.set(pixels.subarray(j,j+4),4*i)
      b.set(pixels.subarray(k,k+4),4*i)
      after.pixels.set(pixels.subarray(k,k+4),j)
    }
    const patch=pixels=>({width:16,height:16,pixels})
    return {off:patch(a),on:patch(b),center:[x+8,y+8]}
  }
  try {
    const button=pair(area,0),lamp=pair(resultArea,1)
    return {center:button.center,clear,options:{
      adaptive:true,motion:true,referenceFrames:{before,after},buttonAfter:button.on,
      button:{label:'Inspector',template:button.off,area},
      before:{label:'Idle',template:lamp.off,area:resultArea},
      after:{label:'Preview',template:lamp.on,area:resultArea},
    }}
  } catch (error) { clear(); throw error }
}
