import {menuButton, filtered, indicators, name, resolve, sameRegion, type Binding} from './effects.js'
import type {Effect, Region, Snapshot} from './protocol.js'

export type Verdict = 'success' | 'partial' | 'ineffective' | 'unknown'
export type EffectReport = Readonly<{
  step: number
  action: Effect['action']
  verdict: Verdict
  reads: number
  /** Counts of satisfied button conditions. No labels, values or references. */
  indicators?: Readonly<{total:number,before:number,after:number}>
  /** Anonymized diff of the requested result only. Absent if the source is incomplete. */
  change?: Readonly<{added:number,removed:number,reordered:boolean,selectionChanged?:boolean}>
}>

function difference(before: readonly string[], after: readonly string[]) {
  const left = new Map<string,number>()
  for (const item of before) left.set(item,(left.get(item) ?? 0) + 1)
  let added = 0
  for (const item of after) {
    const n = left.get(item) ?? 0
    if (n) left.set(item,n-1)
    else added++
  }
  const removed = before.length + added - after.length
  const reordered = !added && !removed && before.some((row,i) => row !== after[i])
  return {added,removed,reordered}
}

function delta(a: Region, b: Region) {
  const counts = difference(a.items,b.items)
  if (!a.selectionKnown || !b.selectionKnown) return Object.freeze(counts)
  return Object.freeze({...counts,selectionChanged:a.selected.length !== b.selected.length ||
    a.selected.some((index,i) => index !== b.selected[i] || a.items[index] !== b.items[index])})
}

// Compare the multiset, including duplicate names. A shorter list, a substring
// hit or a freshly inserted match is insufficient by itself.
function expectedRows(before: Region, after: Region, query: string) {
  const expected = filtered(before,query)
  const {added,removed} = difference(expected,after.items)
  return expected.length > 0 && expected.length < before.items.length && !added && !removed
}

function interference(before: Snapshot, after: Snapshot, binding: Binding) {
  const controls = new Map(after.controls.map(row => [row.ref,row]))
  const regions = new Map(after.regions?.map(row => [row.ref,row]))
  const expected = indicators(binding.effect)
  return controls.size !== before.controls.length || regions.size !== (before.regions?.length ?? 0) ||
    before.controls.some(row => row.ref !== binding.ref &&
      !(row.role === 'check' && expected.some(item=>row.label===item.label)) &&
      JSON.stringify(row) !== JSON.stringify(controls.get(row.ref))) ||
    !!before.regions?.some(r => r.ref !== binding.region?.ref && !sameRegion(r,regions.get(r.ref)))
}

export type Reading = {
  verdict: Verdict
  change?: EffectReport['change']
  region?: Region
  noisy?: boolean
  matches?: readonly boolean[]
}

export function lostMatch(before?: readonly boolean[], after?: readonly boolean[]) {
  return !!before?.some((bit,i)=>bit && !after?.[i])
}

export function evaluate(before: Snapshot, after: Snapshot, binding: Binding): Reading {
  const {effect,region:prior} = binding
  const {identity,region,base,result,matches} = resolve(after,effect)
  if (identity !== binding.evidence || after.revision <= before.revision) return {verdict:'unknown'}
  if (lostMatch(binding.matches,matches)) return {verdict:'unknown'}
  const control = effect.action==='press' && effect.menu ? menuButton(after,effect.menu) :
    after.controls.find(row => row.ref === binding.ref)
  if (binding.absence && region && [...before.controls,...binding.absence].some(r=>r.ref===region.ref))
    return {verdict:'unknown'}
  if (control?.role==='popup' && control.value!==binding.priorValue && !base) return {verdict:'unknown'}
  if (!control || control.role === 'text' && (control.occupied || control.value !== '' && !base)) return {verdict:'unknown'}
  const noisy = interference(before,after,binding)
  const change = prior && region ? delta(prior,region) : undefined
  const ok = result && (effect.result?.test !== 'filter' ||
    prior && region && expectedRows(prior,region,effect.result.value))
  if (base && ok) return {verdict:'success',region,change,noisy,matches}
  if (noisy || !control.enabled) return {verdict:'unknown',change}
  if ((effect.action !== 'press' && base) || (prior && !sameRegion(prior,region)) ||
    matches?.some((bit,i)=>bit && !binding.matches?.[i]))
    return {verdict:'partial',region,change,matches}
  return {verdict:'ineffective',region,change,matches}
}

/** The entire previously verified result stays pinned across later groups,
 * including the last approval. Never reclassify a different subset as proof. */
export class Proofs {
  private readonly reached = new Map<Effect,{region?:Region,identity:string}>()
  private readonly navigation = new Set<string>()
  // A detour can depend on an already satisfied prefix, never propose a
  // second write to that prefix or use its evidence for a different press.
  get pinnedNames():ReadonlySet<string> { return this.navigation }
  // Only a verified write in this run can satisfy a mandatory press. A
  // preexisting (or externally supplied) result is never permission to click.
  missingPress(view: Snapshot, goals: readonly Effect[]) {
    return goals.some(effect=>effect.action==='press' && effect.requirePress &&
      !this.reached.has(effect) && !!resolve(view,effect).satisfied)
  }
  pin(effect: Effect, identity: string, region?: Region, verified = false, navigation = false) {
    if (this.reached.has(effect)) return
    if (effect.action==='press' && effect.requirePress && !verified) return
    if (navigation && effect.action==='press')
      for (const row of [effect,...indicators(effect)]) this.navigation.add(name(row.label))
    if (region || effect.action==='select' || (effect.action==='press' && (navigation || effect.menu || effect.expectAll || effect.requirePress))) {
      this.reached.set(effect,{region,identity})
    }
  }
  hold(view: Snapshot) {
    if (this.navigation.size) {
      const seen = new Set<string>()
      for (const row of [...view.controls,...(view.regions ?? [])]) {
        const key=name(row.label)
        if (!this.navigation.has(key)) continue
        if (seen.has(key)) return false
        seen.add(key)
      }
    }
    for (const [effect,expected] of this.reached) {
      const state = resolve(view,effect)
      if (state.satisfied !== expected.identity || !sameRegion(state.region,expected.region)) return false
    }
    return true
  }
  refs(binding: Binding) {
    // Empty is a deliberate native request to revalidate the entire projection
    // (including previously pinned regions) just before an appearance press.
    if (binding.absence) return {regionRefs:[]}
    const refs = new Set<string>()
    for (const {region} of this.reached.values()) if (region) refs.add(region.ref)
    if (binding.region) refs.add(binding.region.ref)
    return refs.size ? {regionRefs:[...refs]} : {}
  }
}
