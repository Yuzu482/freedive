import type { Canvas } from '../visual-p2/canvas.ts'

// One small patch for inverse-compositional translation. Gradients are
// centred so a spatially constant change in brightness has zero projection.
const R = 4
export const MARGIN = R+1
const SIDE = 2*R+1
const N = SIDE*SIDE
const PAD = SIDE+2
export interface Point { x:number; y:number }
export interface Vec { dx:number; dy:number }

export function inside(a: Canvas, x: number, y: number) {
  return x>=MARGIN && x<a.width-MARGIN-1 && y>=MARGIN && y<a.height-MARGIN-1
}

function sample(a: Canvas, x: number, y: number, out: Float32Array) {
  const left = Math.floor(x), top = Math.floor(y)
  const u=x-left, v=y-top, w=a.width, g=a.gray
  const a0=(1-u)*(1-v), a1=u*(1-v), a2=(1-u)*v, a3=u*v
  let pos=(top-R-1)*w+left-R-1, k=0
  for (let j=0;j<PAD;j++,pos+=w)
    for (let i=pos;i<pos+PAD;i++)
      out[k++]=a0*g[i]+a1*g[i+1]+a2*g[i+w]+a3*g[i+w+1]
}

export class Patch {
  private readonly ref = new Float32Array(PAD*PAD)
  private readonly gx = new Float32Array(N)
  private readonly gy = new Float32Array(N)
  private xx=0
  private xy=0
  private yy=0
  private inverse=0
  private mean=0
  private variance=0

  capture(a: Canvas, x: number, y: number) {
    this.inverse=0
    if (!inside(a,x,y)) return false
    const {ref,gx,gy}=this
    sample(a,x,y,ref)
    let sx=0, sy=0, xx=0, yy=0, xy=0, k=0, sum=0, square=0
    for (let j=1;j<=SIDE;j++) for (let i=j*PAD+1;i<=j*PAD+SIDE;i++) {
      const dx=(ref[i+1]-ref[i-1])*0.5, dy=(ref[i+PAD]-ref[i-PAD])*0.5
      sum+=ref[i]; square+=ref[i]*ref[i]
      sx+=dx; sy+=dy
      gx[k]=dx; gy[k++]=dy
      xx+=dx*dx; xy+=dx*dy; yy+=dy*dy
    }
    xx-=sx*sx/N; yy-=sy*sy/N; xy-=sx*sy/N
    const det=xx*yy-xy*xy
    if (det<16*N*(xx+yy) || det<=0) return false
    this.mean=sum/N
    this.variance=square/N-this.mean*this.mean
    if (this.variance<16) return false
    for (let i=0;i<N;i++) { gx[i]-=sx/N; gy[i]-=sy/N }
    this.xx=xx; this.xy=xy; this.yy=yy
    this.inverse=1/det
    return true
  }

  // Only the analysis sees interpolated intensities. A failed fit never
  // changes either canvas. Reject bad initial guesses instead of diverging.
  locate(a: Canvas, guessX: number, guessY: number) {
    if (!this.inverse) return
    const {ref,gx,gy,xx,xy,yy,inverse}=this
    const g=a.gray, w=a.width
    let x=guessX, y=guessY
    for (let iter=0;iter<9;iter++) {
      if (!inside(a,x,y)) return
      const ix=Math.floor(x), iy=Math.floor(y), u=x-ix, v=y-iy
      const a0=(1-u)*(1-v), a1=u*(1-v), a2=(1-u)*v, a3=u*v
      let tx=0, ty=0, sum=0, square=0, cross=0, k=0, origin=(iy-R)*w+ix-R
      for (let j=1;j<=SIDE;j++,origin+=w) {
        let q=j*PAD+1
        for (let p=origin;p<origin+SIDE;p++,q++,k++) {
          const d=ref[q]-(a0*g[p]+a1*g[p+1]+a2*g[p+w]+a3*g[p+w+1])
          tx+=gx[k]*d; ty+=gy[k]*d
          sum+=d; square+=d*d; cross+=d*ref[q]
        }
      }
      const sx=(yy*tx-xy*ty)*inverse, sy=(xx*ty-xy*tx)*inverse
      const shift=sx*sx+sy*sy
      if (shift>4) return
      if (shift<0.000025 || iter===8) {
        const mse=Math.max(0,(square-sum*sum/N)/N)
        // Subpixel resampling attenuates contrast even at the true match.
        // Bound the raw error and require correlated structure after fitting
        // one gain and offset. Uniform replacements have no valid gain.
        const covariance=this.variance-(cross-this.mean*sum)/N
        const gain=covariance/this.variance
        const target=mse-this.variance+2*covariance
        if (mse>400 || shift>0.02 || Math.abs(sum)>N*48 ||
            gain<0.48 || gain>1.85 || target<16 ||
            covariance*covariance<0.78*this.variance*target) return
        return {x,y,rms:Math.sqrt(mse)}
      }
      x+=0.9*sx; y+=0.9*sy
      if (Math.abs(x-guessX)>1.75 || Math.abs(y-guessY)>1.75) return
    }
  }
}
