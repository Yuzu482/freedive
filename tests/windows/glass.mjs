// Opt in on an isolated Windows desktop only. This test activates its own
// windows, never registers a shortcut and never opens a real model session.
import {execFileSync} from 'node:child_process'
import {mkdirSync} from 'node:fs'
import {dirname,join,resolve} from 'node:path'
import {fileURLToPath} from 'node:url'
import {windowsBuild} from '../../native/windows/build.mjs'

if(process.argv[2]!=='--isolated-desktop')throw Error('An isolated Windows desktop is required')
const root=resolve(dirname(fileURLToPath(import.meta.url)),'../..')
const out=join(root,'.build','glass-check')
const {compiler,args,panel}=windowsBuild(root,out)
const images=join(out,'images')
mkdirSync(images,{recursive:true})
execFileSync(compiler,['/target:exe','/main:GlassTests',...args.filter(x=>x!=='/target:winexe'),
  join(root,'tests/windows/GlassTests.cs')],{stdio:'inherit'})
execFileSync(panel,[images],{timeout:60000,stdio:'inherit'})
