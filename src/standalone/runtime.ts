// Assemble a private CLI home from the installed NEXT. No installer,
// account material, app bundles or profiles are modified or redistributed.
import { createHash } from 'node:crypto'
import { closeSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, openSync, readFileSync, readSync,
  realpathSync, statSync, symlinkSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath,pathToFileURL } from 'node:url'

export const root=fileURLToPath(new URL('../../',import.meta.url))
export const windows=process.platform==='win32'
export const binary=(name:'Freedive'|'FreediveFocus'|'FreediveButtonFocus'|'FreediveSwitch')=>windows?join(root,'native/.build/windows/Freedive.exe'):join(root,'native/.build/debug',name)
const digest=(bytes:Buffer)=>createHash('sha256').update(bytes).digest('hex')
const provider='@deepseek-ai/dsh-experimental-computer-use-cua-driver-native'
const sdk=windows?'@trycua/cua-driver-win32-x64-msvc':'@trycua/cua-driver-darwin-arm64'
const invalid=()=>new Error(windows?'需要匹配的 Windows x64 版 DSH NEXT 2.0.29-next，请检查 FREEDIVE_NEXT_RESOURCES 和原生驱动。':'需要匹配的 Apple Silicon 版 DSH NEXT 2.0.29-next，请检查应用与依赖版本。')
const privateDir=(path:string)=>mkdirSync(path,{recursive:true,mode:0o700})
const privateFile=(path:string,bytes:Buffer|string)=>writeFileSync(path,bytes,{flag:'wx',mode:0o600})
type Entry={files?:Record<string,Entry>,offset?:string,size?:number}

function installed(){
  if(windows){
    const choices=process.env.FREEDIVE_NEXT_RESOURCES?[process.env.FREEDIVE_NEXT_RESOURCES]:
      [process.env.ProgramFiles,process.env.LOCALAPPDATA&&join(process.env.LOCALAPPDATA,'Programs')]
        .flatMap(p=>p?[join(p,'DSH NEXT','resources')]:[])
    for(const path of choices)if(existsSync(join(path,'app.asar')))return realpathSync(path)
    throw invalid()
  }
  for(const base of [join(homedir(),'Applications'),'/Applications']){
    const path=join(base,'DSH NEXT.app/Contents/Resources')
    if(existsSync(join(path,'app.asar')))return path
  }
  throw invalid()
}

export type ManagedProfile={resources:string,credentials:string,sessions:string}

function stageProvider(home:string,source=installed()){
  const file=openSync(join(source,'app.asar'),'r')
  try{
    const bytes=(position:number,size:number)=>{
      if(!Number.isSafeInteger(position)||position<0||!Number.isSafeInteger(size)||size<0||size>64*1024*1024)throw invalid()
      const b=Buffer.alloc(size)
      if(readSync(file,b,0,b.length,position)!==size)throw invalid()
      return b
    }
    const header=bytes(0,16)
    const start=8+header.readUInt32LE(4)
    const archive:Entry=JSON.parse(bytes(16,header.readUInt32LE(12)).toString())
    function find(path:string){
      let entry=archive
      for(const part of path.split('/')){
        if(!entry.files?.[part])throw invalid()
        entry=entry.files[part]
      }
      return entry
    }
    function read(e:Entry){
      if(!e.offset || !/^\d+$/.test(e.offset)||e.size===undefined)throw invalid()
      return bytes(start+Number(e.offset),e.size)
    }
    const json=(path:string)=>JSON.parse(read(find(path)).toString())
    if(json('package.json').version!=='2.0.29-next'||json('node_modules/'+provider+'/package.json').version!=='0.3.0-rc.3'
        ||json('node_modules/@trycua/cua-driver/package.json').version!=='0.28.0')throw invalid()
    const js=read(find('node_modules/'+provider+'/lib/index.js'))
    if(digest(js)!=='c2cd3a3745ab87a592375b3acc4edb5fc8bece01cbb30b4e74c31e76c3d59469')throw invalid()
    const native=join(source,'app.asar.unpacked/node_modules',sdk)
    const binaries=windows?[
      ['cua_driver_sdk.dll','db217a8dbbcfd1ec49de6d73e1623a3959c0b5806412d8d5ad0058868c72da69'],
      ['cua_driver_node_runtime.node','22ae819c5deda97f8267f2f1fb531ed821ff941c7dd8e71c46607c3d07caf4ea'],
    ]:[
      ['libcua_driver_sdk.dylib','020230af67b2b077505c117f021fbc4d4cef6ead550898cd22928697814313c9'],
      ['cua_driver_node_runtime.node','c9f9915aec8489e843db4dca05eb236b424fddea806494e4022a17e6199a8a9e'],
    ]
    for(const [leaf,sum] of binaries){
      const content=readFileSync(join(native,leaf))
      if(digest(content)!==sum)throw invalid()
      if(windows){
        const folder=join(home,'node_modules',sdk)
        privateDir(folder)
        privateFile(join(folder,leaf),content)
      }
    }
    const modules=new Map<string,Buffer>()
    function collect(path:string,entry:Entry){
      if(entry.files){
        for(const [name,child] of Object.entries(entry.files)){
          if(!name||name==='.'||name==='..'||/[\\/\0]/.test(name))throw invalid()
          collect(path+'/'+name,child)
        }
      }else if(entry.offset!==undefined)modules.set(path,read(entry))
    }
    for(const folder of ['@trycua/cua-driver','@ubjs'])collect(folder,find('node_modules/'+folder))
    const manifest=createHash('sha256')
    for(const name of [...modules.keys()].sort())manifest.update(name+'\0'+digest(modules.get(name)!)+'\n')
    // @ubjs ships a platform-specific package.json and README in the archive.
    const expected=windows?'d8bd0d2f4e6fda9674c2f99e2a7c328d50b0ad5a914550f0866f89833dfad38b'
      :'27ecd344a888150275e0070bf70b4d1538ace3ef8d4268f70fb668b4991d2a35'
    if(modules.size!==67||manifest.digest('hex')!==expected)throw invalid()
    for(const [name,content] of modules){
      const out=join(home,'node_modules',name)
      privateDir(dirname(out))
      privateFile(out,content)
    }
    if(windows)privateFile(join(home,'node_modules',sdk,'package.json'),JSON.stringify({name:sdk,version:'0.28.0'}))
    else symlinkSync(native,join(home,'node_modules',sdk),'dir')
    privateFile(join(home,'provider.mjs'),js)
  }finally{closeSync(file)}
}

export function createHome(check=false,managed?:ManagedProfile){
  if(windows?process.arch!=='x64':process.platform!=='darwin'||process.arch!=='arm64')throw invalid()
  for(const [name,version] of Object.entries({'@deepseek-ai/dsh':'0.3.0-rc.3','undici':'8.12.4'})){
    if(JSON.parse(readFileSync(join(root,'node_modules',name,'package.json'),'utf8')).version!==version)throw invalid()
  }
  for(const helper of [binary('Freedive'),binary('FreediveFocus')]){
    if(!existsSync(helper)||!windows&&!(statSync(helper).mode & 0o100))throw Error(windows?'请先运行 npm run build:windows':'请先运行 npm run build:freedive')
  }
  const parent=managed?.sessions??join(root,'.build/freedive')
  privateDir(parent)
  if(realpathSync(parent)!==(managed?.sessions??join(realpathSync(root),'.build/freedive')))throw Error('专用目录不能是符号链接。')
  const home=mkdtempSync(join(parent,check?'check-':'session-'))
  privateDir(join(home,'work'))
  stageProvider(home,managed?.resources)
  // The managed audit directory lives outside the dependency cache. Resolve
  // the provider's peer imports against this exact CLI, never a user project.
  if(managed)for(const name of ['@deepseek-ai','zod']){
    symlinkSync(join(root,'node_modules',name),join(home,'node_modules',name),windows?'junction':'dir')
  }
  return home
}

// A separate real app keeps the nonactivating assistant outside its AX tree.
// A fresh bundle is built locally. The optional practice mode only accepts
// this child's PID, bundle ID and single known window title.
export function stagePractice(home:string){
  const path=join(home,'FreedivePractice.app/Contents')
  const file=join(path,'MacOS/FreedivePractice')
  privateDir(dirname(file))
  privateFile(join(path,'Info.plist'),`<?xml version="1.0" encoding="UTF-8"?>
<plist version="1.0"><dict>
<key>CFBundleIdentifier</key><string>local.freedive.practice</string>
<key>CFBundleName</key><string>Freedive 练习</string>
<key>CFBundlePackageType</key><string>APPL</string>
<key>CFBundleExecutable</key><string>FreedivePractice</string>
<key>CFBundleVersion</key><string>1</string>
<key>NSHighResolutionCapable</key><true/>
</dict></plist>`)
  copyFileSync(binary('Freedive'),file)
  return file
}

export function profile(home:string,check:boolean,steps=false,credentials=join(homedir(),'.dsh')){
  const file=(p:string)=>JSON.stringify(join(root,'lib',p+'.js'))
  // Disable the one-shot driver itself. A UI request must never become
  // a second, unrestricted CLI prompt.
  return `- id: headless-runner
  disabled: true
- id: credentials
  disabled: false
  config:
    dshHome: ${JSON.stringify(check?home:credentials)}
    watch: false
- id: authorization
  disabled: false
- id: deepseek-account
  disabled: false
- id: agent-default-model
  config:
    provider: deepseek-official
    model: deepseek-flash
    reasoningEffort: "off"
- id: agent-loop
  config:
    maxParallelToolCalls: 1
- id: approval
  config:
    policy: ask
- id: session-title-llm
  disabled: true
- id: session-log-deepseek
  disabled: true
- id: session-telemetry-otel
  disabled: true
- id: agent-instructions
  disabled: true
- id: skill-filesystem
  disabled: true
- id: upstream-skills
  disabled: true
- id: tool-registry-native
  disabled: true
- id: tool-registry-ptc
  disabled: ${steps?'true':`false
  config:
    maxParallelSubCalls: 1`}
- id: ptc-runtime
  config:
    timeoutMs: 120000
    maxTimeoutMs: 120000
- insert:
${steps?`    - id: early-registry
      name: ${file('early-ptc-registry')}
      config:
        maxParallelSubCalls: 1
`:''}    - id: computer-use
      name: '@deepseek-ai/dsh-computer-use'
    - id: computer-use-cua-driver-native
      name: ${JSON.stringify(join(home,'provider.mjs'))}
    - id: freedive-light-ptc
      name: ${file('light-ptc')}
    - id: freedive-desktop
      name: ${file('desktop')}
    - id: freedive-resident
      name: ${file('standalone/host')}
`
}

export function launchSettings(home:string,check:boolean,steps=false,managed?:ManagedProfile){
  const patch=join(home,'freedive.yml')
  privateFile(patch,profile(home,check,steps,managed?.credentials))
  const cwd=join(home,'work')
  const env:NodeJS.ProcessEnv={}
  // Retain the caller's network policy. Don't forward API keys, arbitrary
  // NODE_OPTIONS preloads, user plugin paths, or the caller's workspace.
  for(const key of ['USER','LANG','PATH','TMPDIR','LOGNAME','SHELL','TERM','__CF_USER_TEXT_ENCODING',
    'NODE_EXTRA_CA_CERTS','NODE_USE_SYSTEM_CA','NODE_USE_ENV_PROXY','SSL_CERT_FILE','SSL_CERT_DIR',
    'HTTP_PROXY','HTTPS_PROXY','ALL_PROXY','NO_PROXY','http_proxy','https_proxy','all_proxy','no_proxy']){
    if(process.env[key])env[key]=process.env[key]
  }
  if([process.env.NODE_OPTIONS??'',...process.execArgv].some(v=>v.includes('--use-env-proxy')))env.NODE_USE_ENV_PROXY='1'
  if(windows){
    for(const k of ['SystemRoot','WINDIR','ComSpec','PATHEXT','TEMP','TMP','USERNAME'])if(process.env[k])env[k]=process.env[k]
    Object.assign(env,{USERPROFILE:home,LOCALAPPDATA:join(home,'AppData','Local'),APPDATA:join(home,'AppData','Roaming')})
    privateDir(env.LOCALAPPDATA!)
    privateDir(env.APPDATA!)
  }
  if(steps)env.FREEDIVE_BUTTON_STEPS='1'
  Object.assign(env,{HOME:home,DSH_HOME:home,PWD:cwd,FREEDIVE_DEDICATED_HOST:'1',FREEDIVE_RESIDENT:check?'check':'panel'})
  return {cwd,env,cmd:join(root,'node_modules/@deepseek-ai/dsh/lib/bin.js'),args:['headless','--patch',patch,'--json','--approval-policy','ask','freedive-resident'],
    execArgv:['--import',pathToFileURL(join(root,'lib/dedicated-host.js')).href]}
}
