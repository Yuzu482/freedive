// Source tests execute ESM TypeScript without reading a potentially stale lib/.
// Resolve both sibling imports and relative imports across Freedive modules.
import {registerHooks} from 'node:module'
const root=new URL('../src/',import.meta.url).href
export function sourceHooks(){
  return registerHooks({resolve(spec,ctx,next){
    if(ctx.parentURL?.startsWith(root) && (spec.startsWith('./')||spec.startsWith('../')) &&
       spec.endsWith('.js') && new URL(spec,ctx.parentURL).href.startsWith(root))
      return next(spec.slice(0,-3)+'.ts',ctx)
    return next(spec,ctx)
  }})
}
