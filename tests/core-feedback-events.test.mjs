import assert from 'node:assert/strict'
import {test} from 'node:test'
import {sourceHooks} from './source-hooks.mjs'

const hooks=sourceHooks()
const {collectFeedback}=await import('../src/core/feedback-events.ts')
hooks.deregister()

const binding={runId:'run',scope:'window',id:'effect',group:1}
const anchor=()=>({...binding,revision:10,atMs:1000,original:1,
  choices:[{category:1,cell:0},{category:2,cell:59},{category:3}]})
const action=(fields={})=>({...binding,revision:11,atMs:1100,kind:'correct',
  source:'user',verified:true,selected:2,cell:59,...fields})
const settle=(event,fields={})=>({...event,kind:'settle',source:'host',atMs:event.atMs+250,...fields})
const open=(input=anchor(),policy='adaptive')=>{
  const receive=collectFeedback(input,undefined,policy)
  return (e,now=e.atMs)=>receive(e,now)
}
const pending={kind:'pending'},ignored={kind:'ignored'},withdrawn={kind:'withdrawn'}
const scheduled=e=>({...pending,readyAt:e.atMs+250})
const explicit={kind:'replacement',category:2,cell:59,explicit:true,evidence:{basis:'correction',strength:'direct'}}

test('only a fresh host reread after 250 ms confirms a single correction, exactly once',()=>{
  const send=open(),e=action(),early=settle(e,{atMs:e.atMs+249})
  assert.deepEqual(send(e),scheduled(e))
  assert.deepEqual(send(early),pending)
  assert.deepEqual(send({...e},1350),ignored)
  assert.deepEqual(send(early,1500),pending)
  assert.deepEqual(send(settle(e),1500),explicit)
  assert.deepEqual(send(settle(e),1500),ignored)
  assert.deepEqual(send(action({revision:12,atMs:1501})),ignored)
})

test('nested delivery during a host snapshot cannot acknowledge a terminal result twice',()=>{
  const send=open(),e=action(),check=settle(e)
  assert.deepEqual(send(e),scheduled(e))
  let nested
  const concurrent=new Proxy(check,{ownKeys(target){
    nested=send(check)
    return Reflect.ownKeys(target)
  }})
  assert.deepEqual(send(concurrent),explicit)
  assert.deepEqual(nested,ignored)
})

test('undo alone is negative even when an earlier option has been restored',()=>{
  for(const fields of [{},{selected:0,cell:undefined},{selected:3,cell:undefined}]){
    const send=open(),undo=action({kind:'undo',...fields})
    assert.deepEqual(send(undo),scheduled(undo))
    assert.deepEqual(send(settle(undo)),{kind:'negative',evidence:{basis:'undo',strength:'negative'}})
    assert.deepEqual(send(settle(undo)),ignored)
  }
})

test('an unchanged readback after undo cannot turn the restored option into a preference',()=>{
  for(const kind of ['correct','reselect']){
    const send=open(),undo=action({kind:'undo'}),same=action({kind,atMs:1200,revision:12})
    assert.deepEqual(send(undo),scheduled(undo))
    assert.deepEqual(send(same),withdrawn)
    assert.deepEqual(send(settle(same)),ignored)
  }
})

test('standard policy retains the legacy final weak choice for comparison',()=>{
  for(const leading of [[],['undo'],['correct'],['reselect','correct','reselect']]){
    const send=open(anchor(),'standard')
    for(const [i,kind] of leading.entries()){
      const e=action({kind,revision:11+i,atMs:1100+40*i,
        ...((leading.length-i)%2===1?{selected:3,cell:undefined}:{})})
      assert.deepEqual(send(e),scheduled(e))
    }
    const e=action({kind:leading.length>1?'correct':'reselect',
      revision:11+leading.length,atMs:1100+40*leading.length})
    assert.deepEqual(send(e),scheduled(e))
    assert.deepEqual(send(settle(e,{atMs:e.atMs+249})),pending)
    const basis=leading[0]==='undo'?'undo-selection':'legacy-selection'
    assert.deepEqual(send(settle(e)),{...explicit,explicit:false,evidence:{basis,strength:'supporting'}})
  }
})

test('an unrelated run, window, operation or control group cannot start or confirm feedback',()=>{
  for(const other of [{runId:'other'},{scope:'sibling'},{id:'other'},{group:2}]){
    const send=open(),e=action()
    assert.deepEqual(send(action(other)),ignored)
    assert.deepEqual(send(e),scheduled(e))
    assert.deepEqual(send(settle(e,other)),ignored)
    assert.deepEqual(send(settle(e)),explicit)
  }
})

test('redo, reversion, non-user activity, gaps and ambiguous ordering permanently cancel learning',()=>{
  const e=action()
  for(const fields of [
    {kind:'redo'},{kind:'reselect',selected:1,cell:0},{kind:'undo',selected:1,cell:0},
    {source:'host'},{source:'agent'},{source:'unknown'},{verified:false},{kind:'hover'},
    {revision:13},{revision:10},{revision:11},{atMs:1099},{atMs:1201},
    {selected:0,cell:undefined},{kind:'undo',selected:0},{selected:4},
    {cell:0},{cell:undefined},{cell:60},{cell:1.25},{cell:null}
  ]){
    const send=open()
    assert.deepEqual(send(e),scheduled(e))
    assert.deepEqual(send(action({revision:12,atMs:1200,...fields}),1200),withdrawn)
    assert.deepEqual(send(settle(e)),ignored)
  }
})

test('confirmation cannot be inferred from a receipt, stale view, shifted control or wrong source',()=>{
  const e=action()
  for(const fields of [
    {verified:false},{source:'user'},{source:'unknown'},{source:'agent'},
    {revision:10},{revision:12},{selected:3,cell:undefined},{cell:undefined},
    {selected:1,cell:0},{atMs:1099},{atMs:1351}
  ]){
    const send=open()
    assert.deepEqual(send(e),scheduled(e))
    assert.deepEqual(send(settle(e,fields),1350),withdrawn)
    assert.deepEqual(send(settle(e)),ignored)
  }
  const send=open(),unmapped=action({selected:3,cell:1})
  assert.deepEqual(send(unmapped),scheduled(unmapped))
  assert.deepEqual(send(settle(unmapped,{cell:2})),withdrawn)
})

test('an idle readback cannot confirm a change or be followed by an older user event',()=>{
  const send=open(),idle=settle(action(),{revision:10,selected:1,cell:0,atMs:1150})
  assert.deepEqual(send(idle),ignored)
  assert.deepEqual(send(action(),1200),withdrawn)
  assert.deepEqual(send(settle(action())),ignored)
})

test('the five-second window uses both event and delivery time, without extension on retries',()=>{
  const e=action({atMs:5750})
  for(const [time,result] of [[6000,explicit],[6001,withdrawn]]){
    const send=open()
    assert.deepEqual(send(e),scheduled(e))
    assert.deepEqual(send(settle(e),time),result)
  }
  for(const [event,now] of [
    [action({atMs:999}),1100],[action({atMs:1101}),1100],
    [action({revision:12}),1100],[action({atMs:NaN}),1100],
    [action(),Infinity],[action(),6001],[action({atMs:6001}),6001]
  ])assert.deepEqual(open()(event,now),withdrawn)
  const send=open()
  assert.deepEqual(send(action(),1500),scheduled(action()))
  assert.deepEqual(send(settle(action()),1450),withdrawn)
})

test('anchor and event data are snapshotted and malformed inputs cannot authorize learning',()=>{
  const a=anchor(),send=open(a),e=action()
  a.choices[1].cell=23
  a.group=7
  assert.deepEqual(send(e),scheduled(e))
  e.selected=1
  assert.deepEqual(send(settle(action())),explicit)
  let reads=0
  const getter={get category(){reads++;return 2}}
  for(const fields of [
    {scope:''},{group:0},{original:4},{atMs:Infinity},{revision:-1},
    {choices:[]},{choices:[{category:1},getter]},{choices:[{category:1},{category:1}]},
    {choices:[{category:1,cell:60}]},{choices:[{category:1},,{category:2}]},
    {choices:[{category:1},{category:0}]},{choices:[{category:1},{category:65536}]}
  ]){
    const reject=open({...anchor(),...fields})
    assert.deepEqual(reject(action()),withdrawn)
    assert.deepEqual(reject(action()),ignored)
  }
  for(const malformed of [null,{...action(),get selected(){reads++;return 2}},
    Object.create(action()),{...action(),label:'unexpected'},{...action(),verified:1}]){
    assert.deepEqual(open()(malformed,1100),withdrawn)
  }
  assert.equal(reads,0)
})

test('a location first seen while exploring cannot drift or disappear when that choice is revisited',()=>{
  for(const cell of [54,undefined]){
    const send=open()
    const first=action({kind:'reselect',selected:3,cell:4})
    assert.deepEqual(send(first),scheduled(first))
    assert.equal(send(settle(first)).kind,'unconfirmed')
    const next=action({kind:'reselect',atMs:1400,revision:12})
    assert.deepEqual(send(next),scheduled(next))
    assert.deepEqual(send({...first,cell,revision:13,atMs:1450}),withdrawn)
  }
})
