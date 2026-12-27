// Analysis coordinates are independent of device pixels and never used as
// input coordinates. Four taps per sample bound the work even on 4K sources.
export const width=160,height=90,cols=10,rows=6
const count=width*height
export type PixelFormat='gray8'|'bgra8'|'rgba8'
export type ImagePlane=Readonly<{
  format:PixelFormat,width:number,height:number,pixels:Uint8Array|Uint8ClampedArray
}>

function taps(size:number,output:number){
  const v=new Uint32Array(output*2)
  for(let i=0;i<v.length;i++)v[i]=Math.floor((i+.5)*size/v.length)
  return v
}

const detailWidth=96,detailHeight=90

export function thumbnail(watched:ReadonlySet<number>){
  let previousWidth=0,previousHeight=0,xs:Uint32Array,ys:Uint32Array
  const luma=new Uint8Array(count)
  const details=new Map<number,Uint8Array>()
  for(const cell of watched)details.set(cell,new Uint8Array(detailWidth*detailHeight*3))
  function sample({width:w,height:h,format,pixels:p}:ImagePlane){
    const gray=format==='gray8'
    if(!gray&&format!=='bgra8'&&format!=='rgba8'||!Number.isInteger(w)||!Number.isInteger(h)||
       w<1||h<1||w>16384||h>16384||!(p instanceof Uint8Array||p instanceof Uint8ClampedArray)||
       p.length!==w*h*(gray?1:4))
      throw RangeError('invalid-pixel-frame')
    // Small indicators can lie entirely between thumbnail taps. Retain a
    // denser colour sample only inside the explicitly watched cells.
    for(const [cell,patch] of details){
      const col=cell%cols,row=Math.floor(cell/cols)
      for(let y=0,k=0;y<detailHeight;y++){
        const start=Math.floor((row+(y+.5)/detailHeight)*h/rows)*w
        for(let x=0;x<detailWidth;x++){
          const i=start+Math.floor((col+(x+.5)/detailWidth)*w/cols)
          if(gray){
            patch[k++]=p[i]
          }else{
            patch[k++]=p[4*i]
            patch[k++]=p[4*i+1]
            patch[k++]=p[4*i+2]
          }
        }
      }
    }
    if(gray&&w===width&&h===height){luma.set(p);return}
    if(w!==previousWidth||h!==previousHeight){
      xs=taps(w,width)
      ys=taps(h,height)
      previousWidth=w
      previousHeight=h
    }
    const red=format==='rgba8'?0:2,blue=2-red
    for(let y=0,k=0;y<height;y++){
      const row=ys[2*y]*w,other=ys[2*y+1]*w
      for(let x=0;x<width;x++,k++){
        const left=xs[2*x],right=xs[2*x+1]
        if(gray){
          luma[k]=(p[row+left]+p[row+right]+p[other+left]+p[other+right]+2)>>2
          continue
        }
        const a=(row+left)*4,b=(row+right)*4,c=(other+left)*4,d=(other+right)*4
        const r=p[a+red]+p[b+red]+p[c+red]+p[d+red]
        const g=p[a+1]+p[b+1]+p[c+1]+p[d+1]
        const z=p[a+blue]+p[b+blue]+p[c+blue]+p[d+blue]
        luma[k]=(77*r+150*g+29*z+512)>>10
      }
    }
  }
  function clear(){
    luma.fill(0)
    for(const patch of details.values())patch.fill(0)
  }
  return {sample,luma,details,clear}
}

export function detailActivity(a:Uint8Array,b:Uint8Array,gray:boolean){
  let sum=0
  const n=gray?detailWidth*detailHeight:a.length
  for(let i=0;i<n;i+=gray?1:3){
    let d=Math.abs(a[i]-b[i])
    if(!gray)d=Math.max(d,Math.abs(a[i+1]-b[i+1]),Math.abs(a[i+2]-b[i+2]))
    sum+=Math.min(120,Math.max(0,d-24))
    if(sum>=512)return 1
  }
  return sum/512
}
