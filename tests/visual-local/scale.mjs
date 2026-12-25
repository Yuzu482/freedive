// Sensitivity check on the same display stream. No pixels are written.
export function remap(box,sx,sy) {
  const x=Math.floor(box.x*sx),y=Math.floor(box.y*sy)
  return {x,y,w:Math.ceil((box.x+box.w)*sx)-x,h:Math.ceil((box.y+box.h)*sy)-y}
}
function mapAxis(n,out) {
  const lo=new Int32Array(out),hi=new Int32Array(out),mix=new Float64Array(out)
  for(let i=0;i<out;i++) {
    const u=Math.min(n-1,Math.max(0,(i+.5)*n/out-.5))
    lo[i]=Math.floor(u)
    hi[i]=Math.min(n-1,lo[i]+1)
    mix[i]=u-lo[i]
  }
  return {lo,hi,mix}
}
// Pixel-center bilinear resampling of the already decoded measurement
// array. Source cadence and relative luminance are kept as-is.
export function scaled(clip,factor) {
  const {width:w,height:h}=clip.info
  const width=Math.round(w*factor),height=Math.round(h*factor)
  const xx=mapAxis(w,width),yy=mapAxis(h,height)
  let prior,buffer
  function frame(slot) {
    const src=clip.frame(slot)
    if(width===w&&height===h) return src
    if(src===prior) return buffer
    const dst=new Uint8Array(width*height*4)
    for(let y=0,z=0;y<height;y++) {
      const a=yy.lo[y]*w,b=yy.hi[y]*w,k=yy.mix[y]
      for(let x=0;x<width;x++) {
        const l=xx.lo[x],r=xx.hi[x],ax=xx.mix[x]
        const tl=(a+l)*4,tr=(a+r)*4,bl=(b+l)*4,br=(b+r)*4
        for(let c=0;c<3;c++) {
          const up=src[tl+c]*(1-ax)+src[tr+c]*ax
          const down=src[bl+c]*(1-ax)+src[br+c]*ax
          dst[z++]=Math.round(up*(1-k)+down*k)
        }
        dst[z++]=255
      }
    }
    prior=src
    buffer=dst
    return dst
  }
  return {info:{...clip.info,width,height},samples:clip.samples,frame}
}
