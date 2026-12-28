import {choices,conditional,inWindow,name,privateGoal,requestText,risky} from '#desktop-language'

// These are spans from the user's request, never AX/UIA handles. Each
// interpretation is all-or-nothing. The caller resolves it on every read.
export type NaturalTarget =
  | {role:'check',label:string,checked:boolean,exact?:boolean}
  | {role:'text',label:string,value:string,exact?:boolean}

const joiner=/并且|而且|同时|以及|并|且|[和与、,，]|\band(?:\s+also)?\b/giu
const uncertain=/否则|除外|不想|不再|不准|不应|先不|先别|无需|要是|若是|若有|的话|是否|能否|或者|还是|别(?:再|打开|开|关|启用|显示|隐藏|把|让|勾|选|改|动|填)|\b(?:when|until|whether|without|never|don['’]t|only|instead|except|before|after|either|otherwise|rather than)\b/iu
// Do not interpret "show A and hide B" as one positive list, or let a
// malformed tail collapse into its first target.
const nested=/然后|接着|最后|并且|同时|并|点击|按下|输入(?!框|法)|填入|勾选(?!框)|取消|禁用|关闭|关掉|隐藏|核验|检查是否|\b(?:also|then|click|press|check(?! box)|uncheck|tick|untick|turn|switch(?=\s+\w)|disable|hide|set|fill|type|enter|verify|ensure|on|off|enabled|disabled|checked|unchecked)\b/iu
const positive=/^(?:开启|打开|启用|显示|可见|看见|看到|勾选|勾上|选中|开|(?:turn|switch)\s+on|show|display|enable|check|tick|see|on|visible|enabled|checked|ticked|selected)$/iu
const prefix=/^(打开|开启|启用|显示|看到|看见|勾上|勾选|选中|关闭|关掉|禁用|停用|隐藏|取消勾选|取消选中|去掉勾选|(?:turn|switch)\s+(?:on|off)\b|(?:show|display|enable|disable|hide|check|uncheck|tick|untick|see)\b)\s*(.+)$/iu
const chineseState=/^(.+?)(?:都|也|全部|均)?\s*(?:保持|处于|设为|设成|设置为|设置成|改为|改成|切换到|变为|应该|要|是)?\s*(?:已)?(打开|开启|启用|显示|可见|勾选|勾上|选中|开|关闭|关掉|禁用|停用|隐藏|未勾选|取消勾选|取消选中|未选中|关)(?:\s*(?:状态|的))?$/u
const englishState=/^(.+?)\s+(?:(?:is|are|stays?|should be|to be|to|must be)\s+)?(?:both\s+)?(?:(?:turned|switched|set to)\s+)?(on|off|enabled|disabled|visible|hidden|checked|unchecked|ticked|unticked|selected|deselected)$/iu

// Mask quoted spans before handling conjunctions or verbs. The input
// rejects private-use code points so a user cannot forge a mask index.
export function natural(part:string,title:string): NaturalTarget[][]|undefined {
  if (!part.trim() || part.length>800 || /[\p{C}\p{Zl}\p{Zp}]/u.test(part) ||
      privateGoal(part.normalize('NFKC'))) return
  const quoted:string[]=[]
  const text=requestText(part,title).replace(/“[^“”]*”|「[^「」]*」|"[^"]*"/gu,
    token=>String.fromCharCode(0xe000+quoted.push(token.slice(1,-1))-1)).replace(/\s+/gu,' ')
  const outside=text.normalize('NFKC')
  if (/[“”「」";；]/u.test(text) || conditional.test(outside) || uncertain.test(outside) ||
      risky.test(outside) || /\bthen\b|然后|最后|接着/iu.test(outside)) return
  const content=(m:string)=>quoted[m.charCodeAt(0)-0xe000]
  const body=text.replace(/^(?:帮忙|你(?=帮我|把|将|让|打开|关闭|启用|显示)|给我|我想要?|我要|(?:我)?希望(?:能|你)?|想要|让我(?=看到|看见)|(?:could you|would you|can you|i want|i need|i would like|i['’]d like)(?:\s+you)?(?:\s+to)?\b)\s*/iu,'')
    .replace(/^(?:确保|保证|(?:make sure|ensure)\s+(?:that\s+)?)\s*/iu,'')
  const input=body.replace(/[,，]\s*(?:并且|而且|并|且|同时|\band\b)\s*/giu,'，')
  const separators=[...input.matchAll(joiner)]
  if (!input || separators.length>8 || separators.some((m,i)=>m.index===0 || m.index+m[0].length===input.length ||
      (i>0 && !input.slice(separators[i-1].index+separators[i-1][0].length,m.index).trim()))) return

  function noun(raw:string,role:NaturalTarget['role']) {
    let span=inWindow(raw,title)
    const decorated=/^(?:the\s+)?([\ue000-\ue3ff])\s*(.*)$/iu.exec(span)
    if (decorated) {
      const suffix=role==='check'?/^(?:复选框|勾选框|选项|开关|check ?box|switch)?$/iu:/^(?:输入框|文本框|(?:text )?(?:field|box))?$/iu
      if (!suffix.test(decorated[2])) return
      span='「'+content(decorated[1])+'」'
    }
    const label=name(span)
    if (!label || label.length>96 || !/[\p{L}\p{N}]/u.test(label)) return
    const folded=label.normalize('NFKC')
    if (privateGoal(folded) || risky.test(folded) || conditional.test(folded) || uncertain.test(folded)) return
    return decorated ? {label,exact:true as const} : {label}
  }

  function fill(raw:string,m:string):NaturalTarget[][] {
    const value=content(m), field=noun(raw,'text')
    if (!field || !value.trim() || value.length>256 ||
        !field.exact && (nested.test(field.label) || /[、,，和与]|\band\b/iu.test(field.label))) return []
    return [[{role:'text',...field,value}]]
  }

  function checks(raw:string,checked:boolean):NaturalTarget[][] {
    const phrase=raw.trim().replace(/^(?:both\s+|一下\s*)/iu,'')
    if (nested.test(phrase) || /(?:和|以及|与|[、,，]|\band\b)\s*(?:打开|开启|显示|启用|show\b|enable\b)/iu.test(phrase)) return []
    // Reuse the original bounded grammar. Preserve both a whole control
    // caption and any possible split until the live tree can disambiguate.
    const exact=new Set<string>()
    const names=phrase.replace(/(?:\bthe\s+)?[\ue000-\ue3ff](?:\s*(?:复选框|勾选框|选项|开关|check ?box\b|switch\b))?/giu,token=>{
      const hit=noun(token,'check')
      if (!hit) return '\0'
      exact.add(hit.label)
      return '「'+hit.label+'」'
    })
    const readings:NaturalTarget[][]=[]
    for (const option of choices('勾选 '+names,title)) {
      if (option.op!=='ensure') continue
      const targets:NaturalTarget[]=[]
      for (const label of option.labels) {
        const parsed=noun(label,'check')
        if (!parsed || parsed.label!==label) break
        targets.push({role:'check',label,checked,...(exact.has(label)?{exact:true}:{})})
      }
      if (targets.length===option.labels.length) readings.push(targets)
    }
    return readings
  }

  function predicate(raw:string):NaturalTarget[][] {
    const s=raw.trim().replace(/^(?:请(?:你|帮我)?|帮我|please\s+)\s*/iu,'')
    const valueFirst=/^(?:(?:把|将)\s*([\ue000-\ue3ff])\s*(?:填入|写入|放到|输入到|填到)|(?:enter|type|put|write)\s+([\ue000-\ue3ff])\s+(?:in|into)\s+)\s*(.+)$/iu.exec(s)
    if (valueFirst) return fill(valueFirst[3],valueFirst[1]??valueFirst[2])
    const fieldFirst=/^(?:(?:把|将|让|在|向|给)?\s*(.+?)\s*(?:设为|设成|设置为|设置成|改成|改为|写成|换成|填成|填为|填写为|(?:中|里)?(?:填写|填入|输入|写入|填上|写上))|(?:set|change|fill(?:\s+in)?)\s+(.+?)\s+(?:to|with)|(.+?)\s+(?:should|to)\s+(?:read|be|say))\s*([\ue000-\ue3ff])$/iu.exec(s)
    if (fieldFirst) return fill(fieldFirst[1]??fieldFirst[2]??fieldFirst[3],fieldFirst[4])
    const verb=prefix.exec(s)
    if (verb && /^(?:看到|看见|see)$/iu.test(verb[1]) &&
        !/^(?:我想|我要|我?希望|想要|让我|i want|i need|i would like|i['’]d like)/iu.test(text)) return []
    if (verb) return checks(verb[2],positive.test(verb[1]))
    const target=s.replace(/^(?:把|将|让|使|(?:turn|switch|set|keep|leave|make)\s+)\s*/iu,'')
    const state=chineseState.exec(target)??englishState.exec(target)
    if (!state) return []
    // A plain report of current state is not a request to change it.
    if (body===text && target===s && /(?:是|已|未)|\b(?:is|are|stays?)\b/iu.test(s.slice(state[1].length))) return []
    return checks(state[1],positive.test(state[2]))
  }

  // A conjunction separates two instructions only if both have a
  // complete predicate. The rest stays in the shared label grammar.
  const suffixes=new Map<number,NaturalTarget[][]>()
  function visit(start:number):NaturalTarget[][] {
    const known=suffixes.get(start)
    if (known) return known
    for (const cut of separators) {
      if (cut.index<=start) continue
      const left=predicate(input.slice(start,cut.index))
      if (!left.length) continue
      const right=visit(cut.index+cut[0].length)
      if (!right.length) continue
      if (left.length*right.length>32) return []
      const result=left.flatMap(a=>right.map(b=>[...a,...b]))
      suffixes.set(start,result)
      return result
    }
    const result=predicate(input.slice(start))
    suffixes.set(start,result)
    return result
  }
  const result=visit(0)
  return result.length?result:undefined
}
