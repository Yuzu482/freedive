import { windows } from './runtime.js'
import { startDesktop } from './launcher.js'

const shortcuts=windows?['Control+Alt+Space']:['Control+Option+Space','Option+Space','Option+Shift+Space']
const usage=windows?'npm run freedive [-- --check | --practice]':'npm run freedive [-- [--early-buttons] --check | [--early-buttons] [--practice] [--shortcut '+shortcuts.join(' | ')+']]'
const args=process.argv.slice(2)
const steps=args[0]==='--early-buttons'
if(steps)args.shift()
const practice=args[0]==='--practice'
if(practice)args.shift()
const check=!practice&&args.length===1&&args[0]==='--check'
const key=args[1]??shortcuts[0]
if(args.length===1&&args[0]==='--help'){console.log(usage);process.exit(0)}
if(windows&&steps){console.error('Windows 暂不支持提前按钮执行。');process.exit(64)}
if(!check && args.length && !(args.length===2 && args[0]==='--shortcut' && shortcuts.includes(key))){
  console.error(usage)
  process.exit(64)
}
process.umask(0o077)
try{startDesktop({steps,practice,check,key})}catch(error){
  const message=error instanceof Error && /^(?:需要匹配|专用目录|请先运行)/u.test(error.message)
    ?error.message:'请检查 NEXT 安装、依赖和运行目录权限。'
  console.error('Freedive 无法启动。'+message)
  process.exitCode=1
}
