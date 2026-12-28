// Inventory only. This probe never launches the applications, reads a window,
// requests access, or authorizes an external pointer event.
import {realpathSync,statSync} from 'node:fs'
import {spawnSync} from 'node:child_process'
import {userInfo} from 'node:os'

if (process.platform!=='darwin' || process.argv.length!==3 || process.argv[2]!=='--preflight') {
  console.error('Requires macOS and --preflight. This probe has no desktop operation mode.')
  process.exit(2)
}

const run=(command,...args)=>spawnSync(command,args,{
  env:{PATH:'/usr/bin:/bin:/usr/sbin:/sbin'},encoding:'utf8',stdio:['ignore','pipe','pipe'],
  timeout:60000,maxBuffer:16384,
})
const read=(command,...args)=>{
  const r=run(command,...args)
  return r.status===0 ? r.stdout.trim() : null
}

function check(app,exe,id,version,team) {
  const path='/Applications/'+app+'.app'
  const plist=path+'/Contents/Info.plist'
  const binary=path+'/Contents/MacOS/'+exe
  const found=run('/usr/bin/pgrep','-ix',exe)
  const processPresent=found.error || found.stderr || ![0,1].includes(found.status) ? null : found.status===0
  let paths=false
  try {
    paths=[path,binary,plist].every(p=>realpathSync(p)===p) &&
      statSync(path).isDirectory() && statSync(binary).isFile() && statSync(plist).isFile()
  } catch { /* Leave the application unverified. */ }
  const value=key=>paths ? read('/usr/libexec/PlistBuddy','-c','Print :'+key,plist) : null
  const actual=value('CFBundleShortVersionString')
  const matches=paths && version===actual && value('CFBundleIdentifier')===id && value('CFBundleExecutable')===exe
  const requirement='anchor apple generic and identifier "'+id+'" and certificate leaf[subject.OU] = "'+team+'"'
  const signed=matches && run('/usr/bin/codesign','--verify','--strict','-R='+requirement,path).status===0
  return {app,version:/^[0-9]+(\.[0-9]+){1,3}$/.test(actual) ? actual : null,expected:version,
    matches,signed,processPresent}
}

const apps=[check('Blender','Blender','org.blenderfoundation.blender','5.3.1','68UA947AUU'),
  check('Zed','zed','dev.zed.Zed','1.33.0','MQ55VZLNZQ')]
const model=read('/usr/sbin/sysctl','-n','hw.model')
const virtualMac=model===null ? null : model.startsWith('VirtualMac')
const consoleOwner=statSync('/dev/console').uid===process.getuid()
const dedicatedDeclared=process.env.FD_TEST_DESKTOP==='dedicated-disposable-macOS' &&
  process.env.FD_TEST_APPS==='unused-with-no-personal-data' &&
  process.env.FD_TEST_ACCOUNT===userInfo().username && process.getuid()!==0
// Even a VM can contain a live user's session. These are negative gates only.
const blockers=[]
if (!apps.every(a=>a.signed)) blockers.push('installation-unverified')
if (apps.some(a=>a.processPresent===null)) blockers.push('process-state-unknown')
if (apps.some(a=>a.processPresent===true)) blockers.push('application-in-use')
if (!consoleOwner) blockers.push('not-console-owner')
if (!dedicatedDeclared) blockers.push('dedicated-desktop-undeclared')
console.log(JSON.stringify({apps,virtualMac,consoleOwner,dedicatedDeclared,blockers,
  isolation:'requires-independent-confirmation',launched:0,captures:0,events:0}))
if (blockers.length) process.exitCode=2
