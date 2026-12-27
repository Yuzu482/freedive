/** Confidence is evidence strength, not a probability of user intent. */
export type FeedbackPolicy='adaptive'|'standard'|'conservative'
// A partial preference may be corroborated by another manual change within
// one day. Established rules keep the normal memory retention period.
export const corroborationMs=24*60*60*1000
type Evidence=
  | {basis:'selection'|'exploration',strength:'unconfirmed'}
  | {basis:'undo',strength:'negative'}
  | {basis:'undo-selection'|'application'|'legacy-selection',strength:'supporting'}
  | {basis:'correction',strength:'direct'}

/** An anonymous receipt for the host. Support is capped at two and applies
 * to the proposed replacement only. A location can still veto a hint. */
export type FeedbackAssessment=Readonly<Evidence & {
  support:0|1|2,eligible:boolean
  /** Present only for a layered decision. Counts distinct host sessions. */
  layer?:'session'|'long-term',confirmations?:number
}>

/** Only call this after the collector validates identity, ordering, source,
 * cell and an independent stable read. Neither time nor repetitions of a
 * possible preview can turn it into a durable preference. */
export function weighFeedback(policy:FeedbackPolicy,kind:'undo'|'correct'|'reselect'|'apply',
  changes:number,startedWithUndo:boolean):Evidence{
  if(kind==='undo'&&(changes===1||policy!=='adaptive'))return {basis:'undo',strength:'negative'}
  if(kind==='correct'&&changes===1)return {basis:'correction',strength:'direct'}
  if(kind==='apply')return {basis:'application',strength:'supporting'}
  if(startedWithUndo&&changes===2&&kind!=='undo')return {basis:'undo-selection',strength:'supporting'}
  if(policy!=='adaptive')return {basis:'legacy-selection',strength:'supporting'}
  return {basis:changes===1?'selection':'exploration',strength:'unconfirmed'}
}
