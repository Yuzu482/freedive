import {matchIntentCue,readIntentCue} from './intent-cue.js'

/** One review per run. Its only outputs are a veto over an existing hint
 * and eligibility to learn from the kernel's independently verified batch.
 * Never turn a name match into a choice, approval or evidence of success. */
export function reviewIntent(goal:string){
  const cue=readIntentCue(goal)
  const neutral=cue.kind==='neutral'&&cue.lifetime==='normal'
  let eligible=neutral||cue.kind==='target'
  let fulfilled:number|undefined
  let match:ReturnType<typeof matchIntentCue>|undefined
  return {
    observe(rows:Parameters<typeof matchIntentCue>[1]|undefined){
      if(!rows)eligible=false
      match=eligible&&rows?matchIntentCue(cue,rows):undefined
      if(match?.ambiguous)eligible=false
    },
    get needsNavigation(){
      return eligible&&!neutral&&match?.target===undefined&&fulfilled===undefined
    },
    allows(index:number,navigation:boolean){
      if(!eligible||!match||fulfilled!==undefined||match.excluded.includes(index))return false
      if(match.target===undefined)return neutral||(navigation&&match.excluded.length===0)
      return match.target===index
    },
    verified(index:number,step:number){
      if(!eligible||!match)return
      // Participating in a workflow is different from being the named step.
      // Never credit a different choice or a second apparent match.
      if(match.excluded.includes(index))eligible=false
      if(match.target===undefined)return
      if(match.target!==index||fulfilled!==undefined)eligible=false
      else if(!neutral)fulfilled=step
    },
    canLearn(ordered:boolean){
      return eligible&&cue.lifetime!=='once'&&(neutral||(ordered&&fulfilled!==undefined))
    },
    get matchedStep(){
      return eligible&&cue.lifetime!=='once'?fulfilled:undefined
    },
    get preferenceStep(){
      return eligible&&cue.lifetime==='preference'?fulfilled:undefined
    }
  }
}
