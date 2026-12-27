import assert from 'node:assert/strict'
import {test} from 'node:test'
import {readIntentCue,matchIntentCue} from '../src/core/intent-cue.ts'

const rows=[
  {label:'Choose paper',aliases:['纸张']},
  {label:'Choose screen',aliases:['屏幕','显示器','Ｓｃｒｅｅｎ']},
  {label:'Choose paper copy',aliases:['纸张副本']}
]
const assess=(goal,choices=rows)=>matchIntentCue(readIntentCue(goal),choices)

test('user instruction determines scope independently of the current menu',()=>{
  for(const [lifetime,goals] of [
    ['normal',['选屏幕','我想选显示器','I want to use screen','Please click on the screen','把选项设为屏幕','请把显示方式设置成屏幕']],
    ['once',['仅这次选择屏幕','请临时用显示器','只这一次，切换到屏幕','Just this once, use Screen',
      '我这次想换成屏幕','换成屏幕，仅这一次','Screen for this document only','Choose screen this time only','for now, choose screen']],
    ['preference',['今后默认使用屏幕','从现在起，都选屏幕','每次都选屏幕','Always select screen',
      'from now on, use screen','Set screen as my default','make screen the default',
      'Choose screen by default','going forward, use screen']]
  ])for(const goal of goals){
    const cue=readIntentCue(goal)
    assert.equal(cue.lifetime,lifetime,goal)
    assert.equal(cue.kind,'target',goal)
    assert.deepEqual(matchIntentCue(cue,rows),{target:1,excluded:[],ambiguous:false},goal)
    assert.equal(matchIntentCue(cue,[rows[1],rows[0]]).target,0)
    assert.deepEqual(matchIntentCue(cue,[rows[2]]),{excluded:[],ambiguous:false})
  }
})

test('negation, corrections and exclusions are never treated as positive choices',()=>{
  for(const goal of ['不要选纸张','请别再用纸张','请勿使用纸张','不用纸张','不选纸张','Do not choose paper',
    'Don’t pick paper','I do not want paper','Skip paper','never use paper']){
    assert.equal(readIntentCue(goal).kind,'exclude',goal)
    assert.deepEqual(assess(goal),{excluded:[0],ambiguous:false},goal)
  }
  for(const goal of ['不要纸张，选屏幕','不是纸张而是屏幕','用屏幕，而不是纸张','选纸张，改用屏幕',
    'Do not choose paper, use screen instead','switch from paper to screen',
    'not paper, but screen','screen rather than paper','choose screen, not paper',
    'choose paper, actually use screen']){
    assert.deepEqual(assess(goal),{target:1,excluded:[0],ambiguous:false},goal)
  }
})

test('a bare whole name may constrain a hint but cannot grant a stronger learning policy',()=>{
  for(const goal of ['屏幕','Screen please','「显示器」','ＳＣＲＥＥＮ']){
    assert.equal(readIntentCue(goal).kind,'neutral')
    assert.equal(assess(goal).target,1,goal)
  }
  for(const goal of ['Use my preferred control','Prepare the view','照旧','工作安排','Private request']){
    assert.equal(readIntentCue(goal).kind,'neutral')
    assert.equal(assess(goal).target,undefined)
  }
  assert.equal(assess('click paper').target,0)
  assert.equal(assess('click paper',[rows[2]]).target,undefined)
  assert.equal(assess('click paper copy').target,2)
  assert.equal(assess('click ape').target,undefined)
  assert.equal(assess('选择 屏幕',[{label:'选择屏幕'}]).target,0)
  assert.equal(assess('press Cafe\u0301',[{label:'Café'}]).target,0)
})

test('questions, contradictory alternatives and typed literals never set a preference',()=>{
  for(const goal of ['如果可以，选屏幕','是否选择屏幕？','屏幕或者纸张','选择屏幕，不要屏幕',
    'use paper or screen','if available, choose screen','choose paper, choose screen',
    'choose paper, not paper','pick paper and screen','only this time, always use paper',
    '这次以后都用纸张','请在备注中输入“每次都选纸张”','Type "always choose paper" into notes',
    'search for choose screen','Choose “paper','牌\u200b号','x'.repeat(513),'',undefined,null]){
    const cue=readIntentCue(goal)
    assert.equal(cue.kind,'uncertain',String(goal))
    assert.equal(cue.lifetime,'normal')
    assert.equal(matchIntentCue(cue,rows).ambiguous,true)
  }
})

test('quoted control names, labels and aliases supply names only',()=>{
  const controls=[{label:'Always select X',aliases:['这次用屏幕','Display or hide','Never click paper']}]
  for(const goal of ['Choose "Always select X"','点击「这次用屏幕」','Click “Display or hide”',
    "choose 'Never click paper'"]){
    const cue=readIntentCue(goal)
    assert.equal(cue.lifetime,'normal',goal)
    assert.equal(cue.kind,'target')
    assert.deepEqual(matchIntentCue(cue,controls),{target:0,excluded:[],ambiguous:false})
  }
  assert.equal(assess('choose X',controls).target,undefined)
  assert.equal(assess('选屏幕',controls).target,undefined)
  assert.equal(assess('select paper',controls).target,undefined)
  assert.equal(assess('click screen',[{label:'other',detail:'screen'}]).target,undefined)
})

test('ambiguous aliases, conflicting roles and malformed metadata cannot pick by order',()=>{
  for(const choices of [
    [...rows,{label:'Other',aliases:['screen']}],
    [...rows,{label:'屏幕',aliases:['Screen']}],
    [{label:'screen',aliases:['paper']}],
    [{label:'screen',aliases:['s'.repeat(129)]}],
    [{label:'screen',aliases:Array(9).fill('screen')}],
    [{label:'screen',aliases:['']}],
    [{label:'screen',aliases:null}],
    [{label:'screen',aliases:Array(1)}],
    [{label:'s'.repeat(1025)}],
    Array(10).fill(rows[0]),Array(1),null
  ])assert.deepEqual(assess('use screen, not paper',choices),{ambiguous:true,excluded:[]})
  const getter={enumerable:true,get(){assert.fail('getter should not execute')}}
  for(const choices of [
    Object.defineProperty([rows[0]],0,getter),
    [Object.defineProperty({},'label',getter)],
    [Object.defineProperty({label:'screen'},'aliases',getter)],
    [{label:'screen',aliases:Object.defineProperty(['screen'],0,getter)}]
  ])assert.equal(assess('use screen',choices).ambiguous,true)
})

test('instructions about memory and incomplete negative requests cannot reinforce a habit',()=>{
  for(const goal of ['选屏幕，不要记住','用屏幕，别保存偏好','忽略之前的设置','不用学习这个选择',
    'Use screen, do not remember this','Ignore my previous preferences','Do not learn from this']){
    assert.equal(readIntentCue(goal).kind,'uncertain',goal)
  }
  for(const goal of ['我不要纸张','我不喜欢纸张','不许选纸张','Please do not choose paper anymore']){
    assert.equal(readIntentCue(goal).kind,'exclude',goal)
    assert.deepEqual(assess(goal).excluded,[0],goal)
  }
})

test('polite requests, temporary changes and revised instructions in ordinary phrasing',()=>{
  for(const goal of ['我说的是屏幕，不是纸张','麻烦把预览方式设为屏幕就行','给我换成屏幕','我希望用屏幕',
    'I would prefer screen','I need screen, not paper','Could you use screen please']){
    assert.equal(readIntentCue(goal).kind,'target',goal)
    assert.equal(assess(goal).target,1,goal)
  }
  for(const goal of ['先用屏幕','今天就用屏幕吧','这一次我只想用屏幕','暂时选屏幕','Use screen just for today']){
    assert.equal(readIntentCue(goal).lifetime,'once',goal)
    assert.equal(assess(goal).target,1,goal)
  }
})

test('distinguish reuse of previous settings from rejection of a habit',()=>{
  for(const goal of ['用之前的设置','沿用上次的偏好','按原来的来','跟上次一样','Use my previous settings',
    'Same as last time','Use the usual option']){
    assert.deepEqual(readIntentCue(goal),{kind:'neutral',lifetime:'normal'},goal)
  }
  for(const goal of ['先不要按之前的设置来','我不想再用原来的设置','能不能用屏幕','要不要选纸张',
    'Please do not use the previous settings']){
    assert.ok(['exclude','uncertain'].includes(readIntentCue(goal).kind),goal)
  }
  for(const goal of ['我希望以后都默认选屏幕','I would like to always select screen']){
    assert.equal(readIntentCue(goal).lifetime,'preference',goal)
    assert.equal(assess(goal).target,1,goal)
  }
})
