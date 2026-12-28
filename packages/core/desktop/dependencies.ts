import {indicators, name} from './effects.js'
import type {Effect, Snapshot} from './protocol.js'
import type {Route, Routes} from './routes.js'
import {block} from './task.js'

// A null claim reserves a target or marker. A button can be shared only
// with the same exact label, proof, parent and observed/pending status.
// Each route starts at a root. Attaching only to an identical prefix also
// rules out cycles and stops one branch from reparenting a sibling.
type Graph = {claims:Map<string,string|null>, presses:number}
function attach(graph:Graph, route:Route):Graph|undefined {
  const claims = new Map(graph.claims)
  let presses = graph.presses, parent = ''
  for (const [index,effect] of [...route.guards,...route.steps].entries()) {
    if (effect.action!=='press' || !effect.expect) return
    const button = name(effect.label), marker = name(effect.expect.label)
    const pending = index>=route.guards.length
    const key = JSON.stringify([parent,pending,effect])
    if (claims.has(button)) {
      if (claims.get(button)!==key) return
    } else {
      if (button===marker || claims.has(marker)) return
      claims.set(button,key)
      claims.set(marker,null)
      if (pending) presses++
    }
    parent=button
  }
  return {claims,presses}
}

/** Choose all hidden goals together. Neither visible nor hidden goals can
 * become navigation evidence. Return suggestions in hidden-target order
 * without control references. Shared presses still need fresh proof. */
export function chooseRoutes(routes:Routes, view:Snapshot, targets:readonly Effect[], constraints:{
  exclude:ReadonlySet<string>, budget:number, reserved:readonly Effect[], pinned:ReadonlySet<string>
}):Route[] {
  const {exclude,budget,reserved,pinned} = constraints
  if (targets.length+reserved.length>6 || !Number.isInteger(budget) || budget<0 || budget>3) block('limit')
  if (!targets.length) return []
  const claims = new Map<string,string|null>()
  for (const target of [...reserved,...targets]) {
    const key = name(target.label)
    if (claims.has(key)) block('ambiguous')
    claims.set(key,null)
  }
  const groups = targets.map((target,index)=>{
    const candidates = routes.candidates(view,target,exclude).filter(r=>r.steps.length<=budget &&
      r.steps.every(step=>[step,...indicators(step)].every(row=>!pinned.has(name(row.label)))))
    if (!candidates.length) block('no-route')
    return {index,candidates}
  }).sort((a,b)=>a.candidates.length-b.candidates.length)

  // Try forced choices first. A branch only adds presses, so pruning by
  // the best complete cost is safe. Exhaustion never returns a partial win.
  const selected:Route[] = []
  let best:Route[]|undefined, cost=budget, tied=false, conflict=false, attempts=0
  function search(depth:number, graph:Graph) {
    if (depth===groups.length) {
      if (best && cost===graph.presses) tied=true
      else {
        best=selected.slice()
        cost=graph.presses
        tied=false
      }
      return
    }
    const {index,candidates}=groups[depth]
    for (const route of candidates) {
      if (++attempts>4096) block('limit')
      const next=attach(graph,route)
      if (!next) { conflict=true; continue }
      if (next.presses>cost) continue
      selected[index]=route
      search(depth+1,next)
    }
  }
  search(0,{claims,presses:0})
  if (tied || !best && conflict) block('ambiguous')
  if (!best) block('no-route')
  return best
}
