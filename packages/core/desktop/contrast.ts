import {name} from './effects.js'
import {localTag} from './learning.js'
import type {Control, Snapshot} from './protocol.js'
import {reusableLabel} from './task.js'

// This comparison is only for an interval known to contain no host write.
// Within the interval, every identity and value must survive unchanged.
export function backgroundChanges(before:Snapshot, after:Snapshot):readonly {role:'check'|'text',label:string}[] {
  if (after.revision<=before.revision || before.panel || after.panel ||
      before.regions?.length || after.regions?.length || before.controls.length!==after.controls.length) return []
  const rows = new Map(before.controls.map(row=>[row.ref,row]))
  const labels = new Set<string>()
  const changed:{role:'check'|'text',label:string}[] = []
  for (const next of after.controls) {
    const row = rows.get(next.ref)
    const key = name(next.label)
    if (!row || row.label!==next.label || row.role!==next.role || labels.has(key)) return []
    labels.add(key)
    rows.delete(next.ref)
    if (value(row)!==value(next)) return []
    if (row.enabled===next.enabled) continue
    if (!next.enabled || next.role!=='check' && (next.role!=='text' || next.occupied || next.value!=='') ||
        !reusableLabel(next.label) || changed.length===3) return []
    changed.push({role:next.role,label:next.label})
  }
  return changed
}

export function value(row:Control) {
  if (row.role==='check') return row.checked
  if (row.role==='text') return row.multiline ? JSON.stringify([!!row.occupied,row.value]) : row.value
  if (row.role==='popup') return JSON.stringify([row.value,row.options])
  return 'selected' in row ? row.selected : null
}

// Across tasks references can change. Refuse an incomplete or ambiguous
// context instead of dropping rows that might distinguish two windows.
export function contextTag(secret:Uint8Array, view:Snapshot):string|undefined {
  if (view.panel || view.regions?.length || !view.controls.length) return
  const labels = new Set<string>()
  const shape = []
  for (const row of view.controls) {
    const key = name(row.label)
    if (labels.has(key) || !reusableLabel(row.label)) return
    labels.add(key)
    shape.push([row.label,row.role,row.enabled,
      row.role==='text' ? [!!row.multiline,!row.occupied && row.value===''] :
        row.role==='popup' ? [row.options.length,row.options.indexOf(row.value)] : value(row)] as const)
  }
  shape.sort(([a],[b])=>a<b ? -1 : a>b ? 1 : 0)
  return localTag(secret,['context',shape])
}
