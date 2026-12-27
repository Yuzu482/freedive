/** Ephemeral evidence for a history hint. Never store these names or expose
 * them as action references. Only the user goal is parsed as an instruction. */
export type IntentCue=Readonly<{
  lifetime:'normal'|'once'|'preference'
  kind:'neutral'|'target'|'exclude'|'uncertain'
  wanted?:string
  avoided?:string
}>
type Row=Readonly<{label:string,aliases?:readonly string[]}>
type Match=Readonly<{target?:number,excluded:readonly number[],ambiguous:boolean}>
const unknown:IntentCue=Object.freeze({lifetime:'normal',kind:'uncertain'})
const neutral:IntentCue=Object.freeze({lifetime:'normal',kind:'neutral'})

function canonical(value:unknown,limit:number){
  if(typeof value!=='string'||value.length>limit||/[\p{C}\p{Zl}\p{Zp}]/u.test(value))return ''
  const s=value.normalize('NFKC').trim().toLowerCase().replace(/\s+/gu,' ')
  return s.length<=limit?s:''
}

// Whole names only. A known verb on the control can be omitted by the user.
// Never treat a control name as a source of negation, time or preference.
const verb=/^(?:(?:choose|select|pick|use|click(?: on)?|open|enable|press|check|apply|switch to|set to|go with|change to)\b\s*|(?:选择|选用|选中|选取|选|使用|采用|用(?!户)|点击|点按|单击|按下|勾选|打开|启用|设为|设置为|设置成|切换到|切到|更换为|换成|换用|换为|修改为|改为|改成|改用|改选|改到|切换成|调整为)\s*)/u
const polite=/^(?:please\b|(?:could|can|would) you(?: please)?\b|请(?:帮我)?|麻烦(?:帮我)?|帮我|给我)\s*/u
const desire=/^(?:我只?想要?|我要|我希望|我说的是|只要|i (?:only )?(?:want|need|prefer|would like|would prefer)(?: to)?\b)\s*/u
const negative=/^(?:我?(?:不想再?|不要再?|不喜欢|不再|不许|不用)|别再?|勿|不是|而不是|避免|禁止|不允许|不(?=选|点|勾|开|按)|(?:(?:i )?(?:do not|don't)(?: want(?: to)?)?|never|avoid|skip|not|no|instead of|rather than|stop using)\b)\s*/u
const correction=/^(?:改成|改用|改选|改为|换成|换用|而是|(?:actually|instead|i meant|switch to|change to)\b)/u
const condition=/(?:如果|假如|或者|还是|除非|仅当|否则|也许|可能|是否|要不要|能不能|可不可以|然后|同时|[?或、]|\b(?:if|when|unless|or|maybe|either|whether|then|and)\b)/u
const literal=/(?:输入|填入|填写|写入|键入|粘贴|复制|搜索|翻译|\b(?:type|paste|copy|write|search|translate|insert|enter)\b)(?=\s*\S)/u
// A request to ignore or withhold memory is not an instruction to clear it.
const noMemory=/(?:不要|不用|别|勿|不许|禁止)(?:再)?(?:记住|记忆|记录|学习|记下|保存偏好|保存习惯)|忽略(?:之前|上次|以往|历史|原来)|\b(?:(?:do not|don't|never) (?:remember|learn|record|memorize|save (?:this |my )?preference)|ignore (?:my |the )?(?:previous|prior|old|usual))\b/u
const onceZh=/(?:仅限?|只限?|就)?(?:这一次|这次|这回|这轮|本轮|本次|此次|临时|暂时|今天)(?:任务)?|(?:只|仅)此一次|先?试(?:一下|试|用)|先(?:试|看看)|先(?=用|选|使用)/u
const onceEn=/(?:(?:just |only )?(?:this (?:time|once|run)|for (?:now|today|this (?:task|run|file|document|one)))|just once|one[- ]off)(?: only)?/u
const temporary=new RegExp('^(?:'+onceZh.source+'|'+onceEn.source+'\\b)|(?:'+onceZh.source+'|\\b'+onceEn.source+')$','u')
const lasting=/^(?:(?:从现在(?:开始|起)|从今(?:以后|起)|今后|以后|往后|每次|总是|始终|一律|默认|长期|记住)(?:都)?|(?:from now on|going forward|always|every time|by default|remember to)\b)|\b(?:from now on|going forward|every time|by default|as (?:my |the )?default)$|(?:作为|设为)默认(?:选项)?$/u
const usualZh=/^(?:照常|按惯例|照旧|跟上次一样|按原来(?:的来?)?|(?:沿用|使用|用|保留|保持|按)(?:之前|上次|以前|以往|原来)的?(?:设置|偏好|习惯|选项)(?:来)?)$/u
const usualEn=/^(?:as usual|same as last time|(?:use |keep )?(?:(?:my|the) )?(?:usual|preferred|previous) (?:control|option|choice|settings|preferences))$/u
function clean(s:string){
  return s.trim().replace(/^[,;: ]+|[.,;:!。 ]+$/gu,'').replace(polite,'')
}

function clause(raw:string,quotes:readonly string[]){
  const text=raw.trim().replace(polite,'').replace(/^先(?=不|别|勿)/u,'')
  const deny=negative.test(text)
  const body=text.replace(negative,'').replace(desire,'').replace(/^(?:而是|(?:actually|instead|i meant)\b)\s*/u,'')
  const explicit=deny||verb.test(body)||correction.test(text)||desire.test(text)
  let name=body.replace(verb,'').replace(/^the /u,'').replace(/(?: instead| please|吧|即可|就好|就行)$/u,'').trim()
  if(deny)name=name.replace(/(?: anymore|了)$/u,'')
  if(!name||negative.test(name)||name.length>256)return
  if(name.includes('\x01')){
    if(!/^\x01[01]$/u.test(name))return
    name=quotes[Number(name[1])]
  }
  if(!name)return
  return {deny,name,explicit,correcting:correction.test(text)}
}

/** Parse a bounded, deliberately small bilingual grammar. Uncertain clauses
 * should silence habit hints and must not be used to rewrite a preference. */
export function readIntentCue(goal:string):IntentCue{
  let text=canonical(goal,4096)
  if(!text||text.length>512)return unknown
  const quotes:string[]=[]
  // Hide quoted strings before inspecting markers such as "always". An
  // input literal is never a preference, even when it looks like an order.
  text=text.replace(/(?<=[a-z])’(?=[a-z])/gu,"'").replace(
    /"[^"]*"|“[^“”]*”|「[^「」]*」|『[^『』]*』|‘[^‘’]*’|(?<![a-z])'[^']*'(?![a-z])/gu,
    token=>'\x01'+(quotes.push(token.slice(1,-1).trim())-1))
  if(quotes.length>2||/["“”「」『』‘’\x60]|(?<![a-z])'|'(?![a-z])/u.test(text)||
     condition.test(text)||literal.test(text)||noMemory.test(text))return unknown
  let once=false,preference=false
  text=clean(text).replace(/^(?:make|set) (.+?) (?:as )?(?:my|the) default$/u,'use $1 by default')
    .replace(/^我(?:想要?|希望)?(?=这|今|从|以后|每次|默认|暂时|临时|仅限|只限)/u,'')
    .replace(/^i (?:would like|want) to (?=always |just this once|only this time)/u,'')
  // Only remove explicit markers at the edges. Words such as "Always On"
  // in the middle of a control name do not change the learning policy.
  for(let i=0;i<4;i++){
    if(temporary.test(text)){once=true;text=clean(text.replace(temporary,''))}
    else if(lasting.test(text)){preference=true;text=clean(text.replace(lasting,''))}
    else break
  }
  if(once&&preference)return unknown
  const lifetime=once?'once':preference?'preference':'normal'
  if(!text||temporary.test(text)||lasting.test(text))return unknown
  if(once||preference)text=text.replace(/^(?:都|想要?|就|先|破例)\s*/u,'')
  if(preference)text=text.replace(/^set [\p{L} ]{1,32} to /u,'use ').replace(/^(?:make|set) /u,'')
  // Common references to an existing habit do not name a new target.
  if(usualZh.test(text)||usualEn.test(text))
    return lifetime==='normal'?neutral:unknown
  text=text.replace(/^(?:把|将)[^,;勿不别]{1,32}?(?=设为|设置为|设置成|换成|改为|改成|切换到)/u,'')
    .replace(/^(?:i want to )?(?:switch|change) from (.+?) to (.+)$/u,'not $1, use $2')
    .replace(/\s+(?:instead of|rather than)\s+/u,', not ')
    .replace(/,?\s+but\s+/u,', ')
    .replace(/^(.+?),\s*(?:no|不),\s*/u,'$1,actually ')
    .replace(/([^,; 请修])(?=改成|改用|改选|改为|换成|换用|而是|而不是)/u,'$1,')
    .replace(/^不是([^,;]+),\s*是/u,'不是$1,')
  const parts=text.split(/[,;]/u)
  if(parts.length>2)return unknown
  const a=clause(parts[0],quotes)
  if(!a)return unknown
  if(parts.length===1){
    if(a.deny)return {lifetime,kind:'exclude',avoided:a.name}
    // A bare name may veto a conflicting hint on the current screen. It
    // carries no explicit preference and cannot promote a stored rule.
    if(!a.explicit&&lifetime==='normal')return {...neutral,wanted:a.name}
    return {lifetime,kind:'target',wanted:a.name}
  }
  const b=clause(parts[1],quotes)
  if(!b||a.name===b.name||a.deny===b.deny&&(a.deny||!b.correcting))return unknown
  const [wanted,avoided]=b.deny?[a.name,b.name]:[b.name,a.name]
  return {lifetime,kind:'target',wanted,avoided}
}

function field(o:object,key:string|number){
  const d=Object.getOwnPropertyDescriptor(o,key)
  return d&&'value' in d?d.value:undefined
}

/** Rebind to the current observation only. Never let candidate order break a
 * tie. Multiple names of the same candidate still count as one match. */
export function matchIntentCue(cue:IntentCue,rows:readonly Row[]):Match{
  const invalid:Match={excluded:[],ambiguous:true}
  if(cue.kind==='uncertain'||!Array.isArray(rows)||rows.length>9)return invalid
  if(cue.kind==='neutral'&&!cue.wanted)return {excluded:[],ambiguous:false}
  let target:number|undefined
  const excluded:number[]=[]
  for(let i=0;i<rows.length;i++){
    const row=field(rows,i)
    if(!row||typeof row!=='object')return invalid
    const names=new Set<string>()
    const descriptor=Object.getOwnPropertyDescriptor(row,'aliases')
    if(descriptor&&!('value' in descriptor))return invalid
    const aliases=descriptor?.value
    if(aliases!==undefined&&(!Array.isArray(aliases)||aliases.length>8))return invalid
    for(let j=-1;j<(aliases?.length??0);j++){
      const name=j<0?canonical(field(row,'label'),1024):canonical(field(aliases,j),128)
      if(!name)return invalid
      names.add(name)
      const short=name.replace(verb,'').replace(/^the /u,'').trim()
      if(short)names.add(short)
    }
    if(cue.wanted&&names.has(cue.wanted)){
      if(target!==undefined)return invalid
      target=i
    }
    if(cue.avoided&&names.has(cue.avoided)){
      if(target===i||excluded.length)return invalid
      excluded.push(i)
    }
  }
  return target===undefined?{excluded,ambiguous:false}:{target,excluded,ambiguous:false}
}
