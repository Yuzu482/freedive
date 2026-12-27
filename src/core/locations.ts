import type {ActionKey} from './action-memory.js'

export type VerifiedAction=ActionKey & {readonly cell?:number}
export type Location=Readonly<{category:number,cell:number,support:number,lastMs:number}>

export function validCell(value:unknown):value is number{
  return typeof value==='number'&&Number.isInteger(value)&&value>=0&&value<60
}
export function validLocation(value:unknown):value is Location{
  if(!value||typeof value!=='object'||Object.keys(value).length!==4)return false
  const {category,cell,support,lastMs}=value as Location
  return Number.isInteger(category)&&category>0&&category<=65535&&validCell(cell)&&
    (support===1||support===2)&&Number.isSafeInteger(lastMs)&&lastMs>=0
}

/** Coarse locations are useful for deciding where to observe with more
 * detail. A new confirmed position must earn a second observation. */
export function recordLocations(previous:readonly Location[],verified:readonly VerifiedAction[],now:number){
  const groups=new Map<number,Set<number>>()
  for(const {action,cell} of verified)if(validCell(cell)){
    const positions=groups.get(action)??new Set<number>()
    positions.add(cell)
    groups.set(action,positions)
  }
  const known=new Map(previous.map(row=>[row.category,row]))
  const updates:Location[]=[]
  for(const [category,positions] of groups){
    const old=known.get(category)
    known.delete(category)
    // The same semantic category at multiple positions is not a stable anchor.
    if(positions.size!==1)continue
    const cell=[...positions][0]
    updates.push({category,cell,support:old?.cell===cell?2:1,lastMs:now})
  }
  return [...updates,...known.values()].slice(0,48)
}
