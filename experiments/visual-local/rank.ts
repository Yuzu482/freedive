import {affinity,area,intersection} from './task.ts'
import type {Box,Focus} from './task.ts'
import type {Feature} from './regions.ts'

export type Policy='geometry'|'guided'|'clean'|'local'
export type Rejection='caret'|'pointer'|'hover'|'motion'|'weak'|'outside'|'outline'
export interface Proposal {
  feature:Feature
  score:number
  protect:boolean
  wait:boolean
  requireStill:boolean
}
interface History { panel?:Box; recentPointer:boolean; diffuse:boolean }
export const guided=(mode:Policy)=>mode==='guided'||mode==='local'
export const filtered=(mode:Policy)=>mode==='clean'||mode==='local'
const compact=(p:Feature)=>p.w<=32 && p.h<=32
const aspect=(f:Feature)=>f.w/f.h
const letters=(f:Feature)=>!f.hollow && f.w>=20 && f.h>=5 && aspect(f)>=2.25 && f.runs>=2.4 &&
  f.density>=.11 && f.density<=.83 && f.balance<.24
const denseIcon=(p:Feature)=>p.shape==='icon' && p.w>=6 && p.h>=6 &&
  aspect(p)>=.65 && aspect(p)<=1.6 && p.density>=.68 && p.regular>=.6 && p.fraction>=.45
const strokeIcon=(p:Feature)=>p.shape==='icon' && p.w>=6 && p.h>=6 &&
  p.origin!=='line' && p.origin!=='stack' && p.balance<.12 && p.fraction>.7 &&
  (p.emptyCenter || p.edge>.12*p.count) && p.density>=.14 && p.density<=.65

// Opposite footprints often belong to one moving pointer. Do not use
// location alone: a checked control can change directly underneath it.
function hasTwin(p:Feature,features:Feature[]) {
  if(!compact(p)||p.edge<.12*p.count) return false
  return features.some(f=>f!==p && compact(f) && (p.sat<.24&&f.sat<.24||p.w<=7&&f.w<=7) &&
    f.edge>.12*f.count && f.polarity*p.polarity<.45 &&
    !intersection(p,f) && Math.abs(p.h-f.h)<=4 &&
    (Math.abs(p.w-f.w)<=4 || p.polarity*f.polarity<-.5 &&
      Math.min(p.w,f.w)>=.45*Math.max(p.w,f.w) && Math.abs(p.h-f.h)<=2) &&
    Math.min(f.count,p.count)>=.5*Math.max(f.count,p.count) &&
    (Math.abs(f.mean-p.mean)<52 || f.edge>.3*f.count && p.edge>.3*p.count &&
      Math.max(p.balance,f.balance)>.3 && f.sat<.16 && p.sat<.16))
}

function tintedEdges(p:Feature) {
  return p.w>=p.h*4 && p.h>=7 && p.density<.4 && p.border>=.30 &&
    p.edge===0 && p.balance<.05 && p.sat>.55
}
function hover(p:Feature,history:History) {
  if(p.hollow||p.h>(aspect(p)>=4?48:36)||p.w<p.h*1.6) return false
  const inside=history.panel && intersection(history.panel,p)>.8*area(p) && p.h<history.panel.h*.65
  // After a gap, never borrow an old panel. A very sparse chromatic
  // strip along both edges with no new glyph can stand on its own.
  if(tintedEdges(p) && p.density>.12 && p.mean<64) return true
  if(letters(p)) return false
  if(inside && p.w>=p.h*3 && p.density>.12 && p.edge<.02*p.count &&
    p.mean<64 && p.balance<.10 && p.sat>.65) return true
  if(p.density<.30) return false
  // A shifted tint with unchanged glyph structure is typical of a hover.
  // Containment in a previous panel is extra evidence, not a prerequisite.
  if(p.mean<42 && p.fraction<.45 && p.edge<.16*p.count && p.balance<.18) return true
  if(p.mean<42 && p.density>.95 && p.edge===0 && p.balance<.05 && aspect(p)>3) return true
  return !!inside && p.mean<55 && p.sat<.4 && p.edge<.22*p.count && !p.hollow
}

function nuisance(p:Feature,all:Feature[],rows:Feature[],history:History,anchored:boolean):Rejection|undefined {
  const {w,h,count}=p
  if(w<=3 && h>=6 && h>=3*w) return 'caret'
  if(w<3 || h<3 || count<12) return 'weak'
  if(!anchored && p.emptyCenter && p.w>=54 && p.h>=40 && p.sat>.36 &&
    p.density<.23 && p.balance<.10) return 'outline'
  if(!p.hollow && p.recolored) return 'hover'
  if(!p.hollow && (!letters(p)||tintedEdges(p)) && rows.some(r=>intersection(r,p)>.8*area(p) &&
      (p.mean<60 || p.sat<.28))) return 'hover'
  if(p.strong<6 && !p.hollow && (p.mean<18 || p.edge<4) && !anchored &&
    !(p.mean>=18 && (letters(p)||p.shape==='icon'&&p.runs>=1 || h>=20&&p.density>.35))) return 'weak'
  if(p.mean<28 && p.density<.27 && p.balance>.26 && !anchored && !p.hollow) return 'weak'
  // Reject a dim row whose only high-contrast part is a cursor.
  if(!anchored && !p.hollow && h<=32 && w>=1.5*h && p.fraction<.37 &&
     all.some(f=>f!==p && f.w<=14 && f.h<=20 && f.edge>.23*f.count &&
       f.strong>p.strong*.36 && intersection(f,p)>.7*area(f))) return 'hover'
  // On a splitter the hover is vertical. A faint strip alone is not
  // enough: require an embedded two-tone tip to account for most edges.
  if(!anchored && !p.hollow && h<=64 && h>=w*1.5 && p.sat<.2 && p.fraction<.3 &&
     all.some(f=>f!==p && f.w<=22 && f.h<=22 && f.balance>.25 && f.edge>.28*f.count &&
       f.strong>p.strong*.55 && intersection(f,p)>.7*area(f))) return 'hover'
  if(!anchored && w<=8 && h<=8 && all.some(f=>compact(f) && f.sat<.2 &&
     f.balance>.28 && f.edge>.34*f.count && f.count>3*count &&
     intersection(f,p)===area(p))) return 'pointer'
  // A scaled pointer can be larger than a glyph. Require a turnover of
  // edges as well as opposite polarities, or a tall monochrome tip.
  if(!p.hollow && !anchored && w<=32 && h<=36 &&
     (p.runs<2.5 || p.runs<3.5 && p.edge>.42*count && p.balance>.36) && p.edge>.36*count &&
     (p.balance>.28 && p.sat<.4 || w<=16 && h<=26 && h>w*1.3 && p.sat<.18 &&
      p.edge>.40*count && p.runs<2 && !strokeIcon(p))) return 'pointer'
  if(w<=22 && h<=24 && !p.hollow) {
    if(hasTwin(p,all)) return 'pointer'
    const needle=w<=10 && h>=6 && p.sat<.15 && !denseIcon(p)
    const arrow=p.sat<.20 && p.edge>=.19*count &&
      (p.balance>.18 || p.density<.7 || history.recentPointer && !denseIcon(p))
    const tiny=(w<=6 || h<=5) && (p.edge>=.21*count || p.balance>.22 || p.regular<.61)
    if((arrow||needle||tiny) && !strokeIcon(p) &&
       (!anchored || p.balance>.24 && p.edge>.26*count)) return 'pointer'
  }
  if(p.origin==='line' && p.w<=48 && !anchored &&
      (p.balance>.25 && p.sat<.14 && p.edge>.3*count ||
       h<=12 && all.some(f=>f.w<=6 && f.h<=12 && f.edge>.25*f.count &&
         intersection(f,p)===area(f)))) return 'pointer'
  if(p.strong<6 && !p.hollow && !anchored && history.recentPointer) return 'hover'
}

export function rank(features:Feature[],lens:Focus,policy:Policy,history:History) {
  const use=guided(policy),filter=filtered(policy)
  const rows=filter?features.filter(p=>hover(p,history)):[]
  const rejected=new Set<Rejection>()
  const possible:Proposal[]=[]
  for(const f of features) {
    const {w,h,density,shape}=f
    if(w<1 || h<1 || f.count<6) continue
    const {weight,protect}=use?affinity(lens,f,shape):{weight:0,protect:false}
    const anchor=weight>0
    const huge=w>=lens.width*.84 || h>=lens.height*.84
    const panel=shape==='panel' && density>.18 && area(f)<lens.width*lens.height*.48
    const symbol=denseIcon(f)
    // A locally coherent set of strokes may survive a weak score or a
    // pointer-like silhouette, never a known opposite footprint, caret
    // or hover. Do not promote a fragment inside a full line of text.
    const strokes=use && lens.icon && f.repeated && (!history.diffuse || anchor) && !hasTwin(f,features) &&
      !features.some(r=>r.origin==='line' && r.w>w*2 && intersection(r,f)>=area(f)*.9)
    if(filter) {
      const reject=nuisance(f,features,rows,history,anchor)
      // Protected controls remain eligible regardless of size or task.
      // A cursor/caret or a tint by itself still requires a re-read.
      if(reject && !(strokes && (reject==='pointer'||reject==='weak')) &&
         (!protect || reject==='caret' || reject==='pointer' || reject==='hover')) {
        rejected.add(reject);continue
      }
      if(!anchor && history.diffuse &&
         (f.balance>=.30 && f.edge>.22*f.count ||
          use && lens.motion && (f.balance>=.21 || (density<.58 && !f.hollow) ||
          f.sat<.15 && Math.min(w,h)<=10 || h<=12 && f.edge>.38*f.count ||
          !f.hollow && h<=16 && (f.y===0 || f.y+h===lens.height)))) {
        rejected.add('motion');continue
      }
    }
    if(!anchor && use) {
      // Keep a parallel path for a new panel or warning outside the task.
      if(lens.subjects.length && !panel && area(f)<lens.width*lens.height*.08) {
        rejected.add('outside');continue
      }
      if(lens.motion && !panel && !symbol && !f.hollow && !(density>.65 && f.sat>.5 && f.balance<.18) &&
         (huge||features.length>=9||f.balance>.35 && f.edge>.28*f.count)) {
        rejected.add('motion');continue
      }
    }
    let score=Math.log2(1+f.count)+f.fraction+1.25*density+f.sat
    if(f.hollow) score+=2
    if(huge) score-=7
    if(f.w<=3||f.h<=2) score-=4
    if(f.density<.12 && !f.hollow) score-=3
    if(f.origin==='line'||f.origin==='stack') score+=.6
    if(use) {
      score+=weight*1.8+(protect?20:0)
      if(lens.text && f.origin==='line' && w>=24) score+=2.6
      if(lens.text && letters(f)) score+=3
      // Prefer the full line to a nested high-contrast fragment when
      // both are supported by essentially the same changed pixels.
      if(lens.text && w>=20 && w>=2*h && !f.hollow && features.some(r=>
         r.origin==='line' && r.h>=1.2*h && r.h<=2*h+2 && r.w<=1.5*w &&
         r.count<=f.count*1.35 && r.density>.13 && intersection(r,f)===area(f))) score-=2.5
      if(lens.text && !f.hollow && shape==='text' && aspect(f)>=3 && f.edge>.14*f.count &&
          f.density>.12 && w>=20 && f.origin!=='line') score+=3.5
      if(lens.text && f.origin==='stack' && w>=18) score+=3.2
      if(lens.text && f.hollow) score+=3
      if(lens.icon && symbol) score+=5.4
      if(strokes) score+=4
      if(lens.icon && !lens.text && !lens.surface) score-=.6*Math.log2(1+f.count)
      if(lens.icon && (strokeIcon(f) || shape==='icon' && f.balance<.13 && f.runs<2.5 &&
         w>=7 && h>=7 && aspect(f)>=.75 && aspect(f)<=1.3) &&
         !features.some(r=>r.origin==='line' && r.w>f.w*2 && r.h<=f.h*1.35 &&
          intersection(r,f)>=area(f)*.9)) score+=lens.text?4:strokeIcon(f)?8:6
      if(lens.panel && panel) score+=3.2
      if(lens.resize && w>=h*2 && h>=16 && density>=.38) score+=3
      if(lens.collection && f.origin==='grid') score+=3
      // A sparse independent line above an already complete filled
      // panel should not double the apparent height of the selection.
      if(f.origin==='stack' && features.some(g=>g.count>=f.count*.9 &&
         g.density>=.75 && g.fraction>=.5 && area(g)<area(f)*.75 &&
         intersection(f,g)===area(g))) score-=5
      if(lens.surface && shape==='surface' && w>=28 && h>=10) score+=2.1
      if(lens.surface && !lens.text && !lens.icon && w>=24 && h>=16 && density>.34 && !letters(f)) score+=3
      if(lens.surface && shape==='panel' && w>=lens.width*.27 && f.density>.19) score+=1.5
      if(lens.motion && !anchor && !panel && !symbol && !f.hollow) score-=2
    }
    // Thin repeated strokes may change color without flipping a single
    // high-contrast edge. In an icon task, keep a backup only if no
    // normal proposal wins. A second source must confirm the footprint.
    const weak=filter && score<5.6 && !anchor
    if(weak && !strokes && !(use && lens.icon && shape==='icon' && !f.hollow &&
        Math.min(w,h)>=7 && f.count>=24 && density>=.14 && density<=.6 &&
        f.mean>=18 && f.balance<.18 && Math.max(f.runs,f.columnRuns)>=2 &&
        Math.min(f.runs,f.columnRuns)>=.3 &&
        !features.some(r=>r.origin==='line' && r.w>w*2 && intersection(r,f)>=area(f)*.9))) {
      rejected.add('weak');continue
    }
    // Small ambiguous changes need confirmation by a distinct source
    // image. Clear, high-support presses, glyphs and popups are not held.
    const clearLine=use && lens.text && f.origin==='line' && letters(f) &&
      w>=40 && f.count>=90 && f.fraction>.36 && f.edge>.10*f.count
    // Bright custom pointers need not be monochrome. Confirm stability
    // of the patch as well as persistence of the original changed pixels.
    // The union of two partially overlapping cursor footprints can be
    // larger than the icon limit, even for a quite small cursor.
    const turnover=w<=48 && h<=48 && f.balance>.30 && f.edge>.20*f.count && density<.75
    const requireStill=weak || filter && (strokes || turnover || shape==='icon' && !f.hollow && f.sat>.15 &&
      f.runs<3.2 && (!symbol || f.balance>.2 || f.regular<.8))
    const wait=requireStill || filter && !protect && !f.hollow && !symbol && !clearLine &&
      (compact(f) || (f.mean<37 && f.sat<.2 && h<=20) || f.count<55)
    possible.push({feature:f,score,protect,wait,requireStill})
  }
  possible.sort((a,b)=>b.score-a.score)
  return {winner:possible[0],rejected}
}
