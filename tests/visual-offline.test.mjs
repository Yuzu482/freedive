import assert from 'node:assert/strict'
import {readFileSync} from 'node:fs'
import test from 'node:test'
import {report} from '../experiments/try.mjs'
import {compare} from './visual-cadence/compare.mjs'
import {fixture} from './visual-cadence/fixture.mjs'
import {recording} from './visual-cadence/media.mjs'

// These three small tables contain unquoted identifiers and numbers only.
function rows(file){
  const [header,...records]=readFileSync(new URL('../docs/'+file+'.csv',import.meta.url),'utf8')
    .trim().split(/\r?\n/)
  const keys=header.split(',')
  return records.map(line=>{
    assert.match(line,/^[a-zA-Z0-9_,.]+$/)
    const cells=line.split(',')
    assert.equal(cells.length,keys.length)
    return Object.fromEntries(keys.map((key,i)=>[key,cells[i]]))
  })
}
const sum=(values,key)=>values.reduce((total,row)=>total+Number(row[key]),0)
const quantile=(values,p)=>values.toSorted((a,b)=>a-b)[Math.ceil(values.length*p)-1]

test('offline example uses both clocks and shares only bounded diagnostic fields',async()=>{
  const results=await compare(fixture(34))
  assert.deepEqual(results.map(x=>[x.load,x.arm]),
    [['normal','base'],['normal','both'],['heavy','base'],['heavy','both']])
  for(const row of results){
    assert.equal(row.slots,34)
    assert.equal(row.marks.length,34)
    assert.equal(row.marks.split('-').length-1,row.missed)
    assert.ok(row.drawn<=row.slots-row.missed)
    if(row.arm==='base')assert.equal(row.rescued,0)
  }
  // Scheduling noise and simultaneous stalls are valid outcomes on CI.
  const text=report(results,'synthetic-34')
  assert.equal(text.split('\n').length,6)
  assert.doesNotMatch(text,/file:|https?:|\\|[A-Za-z]:[\/\\]|@|\/Users\//)
  await assert.rejects(recording('../unknown'),/Choose a clip ID/)
})

test('the desktop latency comparison uses only blocks completed by all three arms',()=>{
  const data=rows('live-ax')
  const groups=Map.groupBy(data,r=>Number(r.block))
  assert.equal(groups.size,30)
  const matched=[]
  for(const [id,group] of groups){
    assert.deepEqual(group.map(r=>r.arm).sort(),['D','N','S'])
    assert.equal(new Set(group.map(r=>r.task)).size,1)
    if(id<=24&&group.every(r=>r.outcome==='complete'))matched.push(...group)
  }
  assert.equal(matched.length,63)
  const totals=[]
  for(const [arm,first,response,completed] of [['N',4363,11311,21],['S',1694,6857,24],['D',1511,4307,24]]){
    const sample=matched.filter(r=>r.arm===arm)
    assert.equal(data.filter(r=>r.arm===arm&&Number(r.block)<=24&&r.outcome==='complete').length,completed)
    assert.equal(quantile(sample.map(r=>Number(r.first_ms)),.5),first)
    assert.equal(quantile(sample.map(r=>Number(r.response_ms)),.5),response)
    totals.push(sum(sample,'response_ms'))
  }
  assert.deepEqual(totals,[239807,149048,93969])
  assert.equal(data.filter(r=>r.task==='shift'&&r.arm==='D'&&r.outcome==='streamTargetChanged').length,3)
})

test('replay counts, retention, CPU and pooled hit latency reconcile by clip and round',()=>{
  const runs=rows('cadence'),targets=rows('cadence-targets')
  assert.equal(runs.length,624)
  assert.equal(targets.length,936)
  const key=r=>[r.batch,r.load,r.round,r.clip].join('/')
  const byClip=Map.groupBy(targets,key)
  const pairs=Map.groupBy(runs,key)
  assert.equal(pairs.size,312)
  for(const id of byClip.keys())assert.ok(pairs.has(id))
  for(const [id,pair] of pairs){
    assert.deepEqual(pair.map(x=>x.arm).sort(),['base','both'])
    assert.equal(pair[0].slots,pair[1].slots)
    const samples=byClip.get(id)??[]
    for(const r of pair){
      const arm=r.arm==='base'?'single':'dual'
      assert.equal(Number(r.targets),samples.length)
      assert.equal(Number(r.retained),sum(samples,'kept_'+arm))
      assert.equal(Number(r.hits),samples.filter(x=>x['hit_'+arm+'_ms']!=='').length)
      assert.ok(+r.burst_slots<=+r.missed&&+r.missed<=+r.slots)
    }
  }
  for(const [batch,load,one,two] of [
    ['study','normal',[119,90,139,58.311,20.247],[88,61,137,84.323,20.171]],
    ['study','heavy',[2591,2581,107,83.208,18.049],[146,122,142,68.210,19.794]],
    ['strict','heavy',[2746,2717,102,74.993,18.984],[137,126,143,72.747,22.308]]
  ]){
    const selected=r=>r.batch===batch&&r.load===load
    for(const [arm,column,expected] of [['base','hit_single_ms',one],['both','hit_dual_ms',two]]){
      const group=runs.filter(r=>selected(r)&&r.arm===arm)
      assert.equal(sum(group,'slots'),13104)
      const times=targets.filter(r=>selected(r)&&r[column]!=='').map(r=>Number(r[column]))
      assert.deepEqual([sum(group,'missed'),sum(group,'burst_slots'),times.length,quantile(times,.95),
        Number((100*sum(group,'cpu_us')/sum(group,'wall_us')).toFixed(3))],expected)
    }
  }
})
