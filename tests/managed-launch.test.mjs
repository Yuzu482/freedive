import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { registerHooks } from 'node:module'
import { PassThrough } from 'node:stream'
import { test } from 'node:test'

// Load the real coordinator with in-memory native and CLI peers. These tests
// must not open a panel, invoke the installed NEXT or access the desktop.
const entry = new URL('../src/standalone/launcher.ts',import.meta.url).href
const virtual = source => 'data:text/javascript,' + encodeURIComponent(source)
const hooks=registerHooks({
  resolve(spec,context,next) {
    if(context.parentURL===entry) {
      if(spec==='./runtime.js')return {shortCircuit:true,url:virtual(`
        export const windows=false, binary=()=>'/panel', stagePractice=()=>undefined
        export const createHome=()=>'/test-session'
        export const launchSettings=()=>({cmd:'/node',args:[],env:{},cwd:'/',execArgv:[]})
      `)}
      if(spec==='node:child_process')return {shortCircuit:true,url:virtual(`
        export const execFileSync=()=> 'freedive-panel-v1'
        export const spawn=()=>globalThis.testManagedPanel()
        export const fork=()=>globalThis.testManagedHost()
      `)}
    }
    return next(spec,context)
  }
})
const {startDesktop}=await import(entry)
hooks.deregister()

function fixture(t) {
  const signals=['SIGINT','SIGTERM','SIGHUP']
  const before=signals.map(name=>new Set(process.listeners(name)))
  const oldExit=process.exitCode
  const statuses=[],requests=[],views=[]
  const host=Object.assign(new EventEmitter(),{connected:true,send:m=>requests.push(m)})
  const panel=Object.assign(new EventEmitter(),{stdin:new PassThrough(),stdout:new PassThrough(),stderr:new PassThrough()})
  panel.stdin.on('data',b=>views.push(JSON.parse(b)))
  const control=new AbortController()
  let starts=0
  globalThis.testManagedPanel=()=>{starts++;return panel}
  globalThis.testManagedHost=()=>host
  t.after(()=>{
    control.abort()
    panel.stdout.end()
    panel.exitCode=0
    panel.emit('exit',0)
    host.emit('exit',0)
    for(const [i,name] of signals.entries())for(const fn of process.listeners(name)){
      if(!before[i].has(fn))process.off(name,fn)
    }
    process.exitCode=oldExit
    delete globalThis.testManagedHost
    delete globalThis.testManagedPanel
  })
  startDesktop({steps:false,practice:false,check:false,key:'Control+Option+Space'},
    {signal:control.signal,report:s=>statuses.push(s),profile:{}})
  return {statuses,requests,views,control,starts:()=>starts,
    boot:access=>host.emit('message',{kind:'host',access,pooled:false}),
    input:op=>panel.stdout.write(JSON.stringify({op})+'\n')}
}

test('permission guidance has no scope and cannot forward requests, even from a stale panel',t=>{
  const f=fixture(t)
  f.boot('permission')
  for(const op of ['ready','wake','submit','answer','hide'])f.input(op)
  assert.equal(f.starts(),1)
  assert.deepEqual(f.statuses,['permission'])
  assert.equal(f.views.length,1)
  assert.equal(f.views[0].phase,'error')
  assert.equal(f.views[0].scope,undefined)
  assert.match(f.views[0].message,/辅助功能/u)
  assert.deepEqual(f.requests,[])
})

test('a worker stopped during boot cannot register a shortcut on late host readiness',t=>{
  const f=fixture(t)
  f.control.abort()
  f.boot('ready')
  assert.equal(f.starts(),0)
  assert.deepEqual(f.statuses,[])
  assert.deepEqual(f.requests,[{op:'quit'}])
})

test('start is silent, native readiness gates wake, disposal drops old approval events',t=>{
  const f=fixture(t)
  f.boot('ready')
  assert.equal(f.starts(),1)
  assert.deepEqual(f.statuses,[])
  f.input('ready')
  assert.deepEqual(f.statuses,['ready'])
  assert.deepEqual(f.requests,[])
  f.input('wake')
  f.control.abort()
  f.input('answer')
  f.input('wake')
  assert.deepEqual(f.requests,[{op:'wake'},{op:'quit'}])
})
