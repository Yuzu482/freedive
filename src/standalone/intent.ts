// A write must have an explicit, whole target in the human's own text.
// These bounds only restrict the executor. They do not manufacture a control,
// choose a ref, run a plan or authorize the NEXT request.
import type {Move} from '../host/window-navigation.js'
export type Intent=
  |{op:'navigate',label:string,move:Move}
  |{op:'ensure',labels:string[],checked:boolean}
  |{op:'type',label:string,text:string}
  |{op:'click',label:string}
  |{op:'pair',label:string,next:{label:string,checked:boolean}}

const sensitive=/密码|口令|验证码|密钥|令牌|支付|银行卡|信用卡|安全码|恢复码|助记词|password|passcode|secret|credential|token|\b(?:pin|otp|cvv|api[ -]?key|card number)\b/iu
export const risky=/提交|发送|购买|删除|付款|转账|授权|发布|永久|抹掉|清空|退出|卸载|同意|允许|安装|重置|移除|分享|订阅|下单|确认|保存|覆盖|关闭账户|注销|登录|登陆|执行|运行|下载|上传|send|submit|buy|pay|delete|erase|publish|transfer|authorize|install|quit|purchase|confirm|approve|accept|agree|allow|remove|save|share|upload|download|reset|checkout|sign.?in|log.?in|subscribe|execute|\b(?:run|ok)\b/iu

export function privateGoal(goal:string){
  return sensitive.test(goal)
}

function name(raw:string){
  const trimmed=raw.trim()
  const value=/^(?:“([^“”"]+)”|"([^“”"]+)"|「([^「」]+)」)$/u.exec(trimmed)?.slice(1).find(Boolean)??trimmed
  if(!value||value.trim()!==value||value.length>100||/[\p{C}\p{Zl}\p{Zp}“”"「」]/u.test(value)||sensitive.test(value))return
  return value
}

function inWindow(text:string,title:string){
  const t=text.trim()
  for(const scope of [title,'当前窗口','这个窗口']){
    if(!scope)continue
    for(const suffix of [' 的 ',' 中的 ','的','中的']){
      if(t.startsWith(scope+suffix))return t.slice(scope.length+suffix.length)
    }
  }
  return t
}

export function intent(goal:string,title:string):Intent|undefined{
  let text=goal.trim().replace(/[。.]$/u,'').replace(/^(?:请(?:帮我)?|帮我|麻烦(?:帮我)?|please\s+)\s*/iu,'')
  for(const scope of [title,'当前窗口','这个窗口']){
    if(!scope)continue
    for(const prefix of ['在 '+scope+' 中','在'+scope+'中','在'+scope+'里']){
      if(text.startsWith(prefix))text=text.slice(prefix.length).trim()
    }
  }
  const draft=/^(?:在|向)\s*(.+?)\s*(?:中|里)?(?:输入|填入|填写)\s*(?:“([^“”"]+)”|"([^“”"]+)")$/u.exec(text)
  const typed=/^type\s+"([^"]+)"\s+into\s+(.+)$/iu.exec(text)
  if(draft||typed){
    const literal=draft?.[2]??draft?.[3]??typed?.[1]
    const label=name(inWindow(draft?.[1]??typed![2],title))
    if(!label||!literal?.trim()||literal.length>256||/[\p{C}\p{Zl}\p{Zp}]/u.test(literal))return
    return {op:'type',label,text:literal}
  }
  if(/(?:如果|除非|不要|不用|不必|别再|禁止|假如|仅当|不要再|不勾|不选|不点|不按|除了|或者|[?？!！]|\b(?:skip|not|unless|if|or|except)\b)/iu.test(text))return
  // The full request, including direction and order, must match. A second
  // target cannot be inferred from a single-click instruction or AX text.
  const nav=/^(打开菜单|打开弹窗|选择菜单项)\s+(.+?)\s+出现\s+(.+)$/u.exec(text)
  const dismiss=/^弹窗点击\s+(.+)$/u.exec(text)
  const scroll=/^在\s+(.+?)\s+向(上|下)滚动\s*([1-5])\s*格$/u.exec(text)
  const key=/^在\s+(.+?)\s+按\s+(Cmd\+F|Cmd\+Shift\+F)\s+出现\s+(.+)$/u.exec(text)
  const windowKey=/^窗口快捷键\s+(Cmd\+F|Cmd\+Shift\+F)\s+标记\s+(.+?)\s+出现\s+(.+)$/u.exec(text)
  if(windowKey){
    const label=name(windowKey[2]),expect=name(windowKey[3])
    if(!label||!expect||label===expect||risky.test(text)||/[；;，,]/u.test(text))return
    return {op:'navigate',label,move:{kind:'shortcut',windowOnly:true,label,expect,keys:windowKey[1]==='Cmd+F'?'Cmd+F':'Cmd+Shift+F'}}
  }
  if(nav||dismiss||scroll||key){
    const label=name(nav?.[2]??dismiss?.[1]??scroll?.[1]??key![1])
    if(!label||risky.test(text)||/[；;，,]/u.test(text))return
    if(scroll)return {op:'navigate',label,move:{kind:'scroll',label,direction:scroll[2]==='下'?'down':'up',amount:Number(scroll[3])}}
    if(dismiss){
      if(!/^(?:取消|返回|关闭|稍后|Back|Cancel|Close|Dismiss)$/iu.test(label))return
      return {op:'navigate',label,move:{kind:'dismiss',label}}
    }
    const expect=name(nav?.[3]??key![3])
    if(!expect||label===expect)return
    if(key)return {op:'navigate',label,move:{kind:'shortcut',label,keys:key[2]==='Cmd+F'?'Cmd+F':'Cmd+Shift+F',expect}}
    return {op:'navigate',label,move:{kind:nav![1]==='打开菜单'?'open-menu':nav![1]==='打开弹窗'?'open-dialog':'menu-item',label,expect}}
  }
  const pair=/^(?:先\s*)?(?:点击|点按|按下)\s*(.+?)\s*(?:，|,)?\s*(?:然后|再)\s*(勾选|取消勾选)\s*(.+)$/u.exec(text) ??
    /^click\s+(.+?)\s*,?\s+then\s+(check|uncheck)\s+(.+)$/iu.exec(text)
  if(pair){
    const label=name(inWindow(pair[1],title)),box=name(inWindow(pair[3],title))
    const simple=(s?:string)=>!!s && /^[\p{L}\p{N}][\p{L}\p{N}_. -]{0,63}$/u.test(s) &&
      !risky.test(s) && !/(?:然后|再|勾选|点击|并且|同时|(?:^|\s)(?:then|and|also|click|check|uncheck)(?:\s|$))/iu.test(s)
    if(!label||!box||label===box||!simple(label)||!simple(box))return
    return {op:'pair',label,next:{label:box,checked:/^(?:勾选|check)$/iu.test(pair[2])}}
  }
  const press=/^(?:点击|按下|点按|click\s+)\s*(.+)$/iu.exec(text)
  if(press){
    const label=name(inWindow(press[1],title))
    if(label&&!risky.test(label))return {op:'click',label}
    return
  }
  const main=/^(取消勾选|去掉勾选|取消选中|勾选|选中|勾上|uncheck\b|check\b)\s*(.+)$/iu.exec(text)
  const postfix=/^把\s*(.+?)\s*(?:这个复选框)?\s*(取消勾选|取消选中|勾选上|勾上|勾选|选中)$/u.exec(text)
  if(!main&&!postfix)return
  const verb=main?.[1]??postfix![2]
  let target=inWindow(main?.[2]??postfix![1],title)
  if(/^(un)?check$/iu.test(verb)&&title&&target.endsWith(' in '+title))target=target.slice(0,-4-title.length)
  const labels:string[]=[]
  for(const part of target.split(/\s*、\s*|\s+和\s+|\s+and\s+/iu)){
    const label=name(part)
    if(!label||labels.includes(label)||labels.length===3||/[，,；;]/u.test(label))return
    labels.push(label)
  }
  return {op:'ensure',labels,checked:!/^(?:去掉|取消|uncheck)/iu.test(verb)}
}
