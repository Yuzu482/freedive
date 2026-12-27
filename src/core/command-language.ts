// Shared, local-only grammar. All target spans and draft values come from
// the instruction. A match never supplies an identity or a permission.
export type Direct=
  |{op:'ensure',labels:string[],checked:boolean}
  |{op:'type',label:string,text:string}
  |{op:'click',label:string}

const sensitive=/密码|口令|验证码|密钥|令牌|支付|银行卡|信用卡|安全码|恢复码|助记词|password|passcode|secret|credential|token|\b(?:pin|otp|cvv|api[ -]?key|card number)\b/iu
export const risky=/提交|发送|购买|删除|付款|转账|授权|发布|永久|抹掉|清空|退出|卸载|同意|允许|安装|重置|移除|分享|订阅|下单|确认|保存|覆盖|关闭账户|注销|登录|登陆|执行|运行|下载|上传|send|submit|buy|pay|delete|erase|publish|transfer|authorize|install|quit|purchase|confirm|approve|accept|agree|allow|remove|save|share|upload|download|reset|checkout|sign.?in|log.?in|subscribe|execute|\b(?:run|ok)\b/iu

export function privateGoal(goal:string){
  return sensitive.test(goal)
}

export function name(raw:string){
  const trimmed=raw.trim()
  const value=/^(?:“([^“”"]+)”|"([^“”"]+)"|「([^「」]+)」)$/u.exec(trimmed)?.slice(1).find(Boolean)??trimmed
  if(!value||value.trim()!==value||value.length>100||/[\p{C}\p{Zl}\p{Zp}“”"「」]/u.test(value)||sensitive.test(value))return
  return value
}

export function inWindow(text:string,title:string){
  const t=text.trim()
  for(const scope of [title,'当前窗口','这个窗口']){
    if(!scope)continue
    for(const suffix of [' 的 ',' 中的 ','的','中的']){
      if(t.startsWith(scope+suffix))return t.slice(scope.length+suffix.length)
    }
  }
  return t
}

export function requestText(goal:string,title:string){
  let text=goal.trim().replace(/[。.]$/u,'').replace(/^(?:请(?:帮我)?|帮我|麻烦(?:帮我)?|please\s+)\s*/iu,'')
  for(const scope of [title,'当前窗口','这个窗口']){
    if(!scope)continue
    for(const prefix of ['在 '+scope+' 中','在'+scope+'中','在'+scope+'里']){
      if(text.startsWith(prefix))text=text.slice(prefix.length).trim()
    }
  }
  return text
}

export const conditional=/(?:如果|除非|不要|不用|不必|别再|禁止|假如|仅当|不要再|不勾|不选|不点|不按|除了|或者|[?？!！]|\b(?:skip|not|unless|if|or|except)\b)/iu

export function checkboxText(text:string,title:string){
  const main=/^(取消勾选|去掉勾选|取消选中|勾选|选中|勾上|uncheck\b|check\b)\s*(.+)$/iu.exec(text)
  const postfix=/^把\s*(.+?)\s*(?:这个复选框)?\s*(取消勾选|取消选中|勾选上|勾上|勾选|选中)$/u.exec(text)
  if(!main&&!postfix)return
  const verb=main?.[1]??postfix![2]
  let target=inWindow(main?.[2]??postfix![1],title)
  if(/^(un)?check$/iu.test(verb)&&title&&target.endsWith(' in '+title))target=target.slice(0,-4-title.length)
  return {target,checked:!/^(?:去掉|取消|uncheck)/iu.test(verb)}
}

// Keep the user's quoting on the field name until the local matcher has
// considered role suffixes. A literal must never influence target selection.
export function draftText(text:string,title:string){
  const draft=/^(?:在|向)\s*(.+?)\s*(?:中|里)?(?:输入|填入|填写)\s*(?:“([^“”"]+)”|"([^“”"]+)")$/u.exec(text)
  const typed=/^type\s+"([^"]+)"\s+into\s+(.+)$/iu.exec(text)
  const literal=draft?.[2]??draft?.[3]??typed?.[1]
  if(!literal?.trim()||literal.length>256||/[\p{C}\p{Zl}\p{Zp}]/u.test(literal))return
  return {target:inWindow(draft?.[1]??typed![2],title).trim(),text:literal}
}

const forbidden=/(?:如果|否则|除外|或|并且|然后|别勾|别选|不准|无需|不用|不想|不应|不再|不能|先别|不去|不要|点击|勾选|选中|按下|[;；]|\b(?:then|also|click|check|uncheck|never|don't)\b)/iu

// Enumerate only spans of the user's own text. Quoted names are indivisible.
// At most two cuts among eight separators, even on malformed input.
function partitions(text:string){
  const boundaries:{start:number,end:number}[]=[]
  const token=/“[^“”]+”|「[^「」]+」|"[^"]+"|[“”「」"]|以及|[、,，和与]|\band\b/giu
  for(const m of text.matchAll(token)){
    if(/^[“”「」"]/u.test(m[0])){
      if(m[0].length===1)return []
      continue
    }
    if(boundaries.length>=8)return []
    boundaries.push({start:m.index,end:m.index+m[0].length})
  }
  const options:string[][]=[]
  function visit(at:number,from:number,parts:string[]){
    for(let i=from;i<=boundaries.length;i++){
      const cut=boundaries[i]
      const raw=text.slice(at,cut?.start).trim()
      if(!raw)continue
      const label=name(raw)
      if(!label||parts.includes(label)||label.length>96)continue
      const next=[...parts,label]
      if(!cut)options.push(next)
      else if(next.length<3)visit(cut.end,i+1,next)
    }
  }
  visit(0,0,[])
  return options
}

export function choices(goal:string,title:string):Direct[]{
  if(!goal.trim()||goal.length>800||privateGoal(goal)||/[\p{C}\p{Zl}\p{Zp}]/u.test(goal))return []
  const text=requestText(goal,title)
  // Parse quoted draft data before looking for verbs, punctuation or conjunctions.
  const field=draftText(text,title)
  const press=/^(?:点击|点按|按下|点一下|按一下|click\s+)\s*(.+)$/iu.exec(text)
  if(field || press){
    const raw=field?.target??inWindow(press![1],title).trim()
    if(conditional.test(raw)||risky.test(raw)||forbidden.test(raw))return []
    const suffix=field?'输入框':'按钮'
    const candidates=[raw]
    if(!field && /^点击/u.test(text)&&raw.startsWith('一下'))candidates.push(raw.slice(2).trim())
    for(const part of [...candidates])if(part.endsWith(suffix))candidates.push(part.slice(0,-suffix.length))
    return candidates.flatMap<Direct>(part=>{
      const label=name(part)
      if(!label||label.length>96||risky.test(label))return []
      return [field?{op:'type',label,text:field.text}:{op:'click',label}]
    })
  }
  if(conditional.test(text)||risky.test(text))return []
  const box=checkboxText(text.replace(/^将/u,'把'),title)
  if(!box||forbidden.test(box.target))return []
  const sources=[box.target]
  if(/^[把将]/u.test(text)&&box.target.endsWith('都'))sources.push(box.target.slice(0,-1))
  if(/^勾选/u.test(text)&&box.target.startsWith('一下'))sources.push(box.target.slice(2).trim())
  return sources.flatMap(s=>partitions(s).map(labels=>({op:'ensure' as const,labels,checked:box.checked})))
}
