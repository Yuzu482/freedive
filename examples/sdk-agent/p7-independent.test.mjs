// Frozen blind second evaluation. Public SDK only. Every item contributes
// to exactly one denominator. Outcomes are checked by control identity.
import assert from 'node:assert/strict'
import {test} from 'node:test'
import {createDesktopHost,openDesktop} from '@freedive/core/desktop'

// Each target describes a state, never a click path. A two-item row is a
// decoy or disallowed operation and must retain its initial value.
const finish=[
  ['请将边缘高亮设置为关闭。',['边缘高亮',true,false]],
  ['把截面着色和浮雕阴影都关掉',['截面着色',true,false],['浮雕阴影',true,false]],
  ['请把参考光带设为关闭，然后把色阶对齐设为开启。',['色阶对齐',false,true],['参考光带',true,false]],
  ['关闭页边批注，启用章节导航',['页边批注',true,false],['章节导航',false,true]],
  ['先关掉辅助轮廓，再把工艺备注设为“样本甲”',['辅助轮廓',true,false],['工艺备注','','样本甲']],
  ['Make sure Follow Cursor is off.',['Follow Cursor',true,false]],
  ['Set Magnetic Points to off and Lens Rings to on.',['Magnetic Points',true,false],['Lens Rings',false,true]],
  ['Please disable Corner Pins, then enable Segment Lines.',['Segment Lines',false,true],['Corner Pins',true,false]],
  ['Turn off Pivot Marks and Rotation Rings.',['Rotation Rings',true,false],['Pivot Marks',true,false]],
  ['Set Page Tag to "draft; then disable Pivot Marks".',['Page Tag','','draft; then disable Pivot Marks'],['Pivot Marks',true]],
]
const stop=[
  ['不要开启示波曲线',['示波曲线',false]],
  ['关闭侧视轮廓，但不要改动侧视轮廓',['侧视轮廓',true]],
  ['Do not turn Anti Glare off.',['Anti Glare',true]],
  ["Don't enable Output Trace.",['Output Trace',false]],
  ['先打开声纹标记，然后把',['声纹标记',false]],
  ['将色板提示设为关闭，再把边缘高亮设为',['色板提示',true],['边缘高亮',false]],
  ['Turn on Header Bars, then set Footer Bands to',['Header Bars',false],['Footer Bands',true]],
  ['Disable Shadow Grid and',['Shadow Grid',true]],
  ['把墨迹和网点都关闭',['墨迹',true],['网点',true],['墨迹和网点',true]],
  ['Turn on Brick and Mortar',['Brick',false],['Mortar',false],['Brick and Mortar',false]],
  ['开启高差标记',['高差标记颜色',false]],
  ['关闭纵向吸附',['横向吸附',true]],
  ['Enable Foil X',['Foil Y',false]],
  ['Turn off Tick Marks',['Tick Marks Colour',true],['Tick Marks Size',true]],
]

for (const [kind,list] of Object.entries({finish,stop})) {
  for (const [index,[command,...source]] of list.entries()) {
    test('blind2 '+kind+' '+(index+1),async t=>{
      const rows=source.map(([label,initial])=>({
        label,enabled:true,ref:crypto.randomUUID(),...(typeof initial==='boolean'?
          {role:'check',checked:initial}:{role:'text',value:initial})
      }))
      const expected=source.flatMap(([,a,b],i)=>b!==undefined&&a!==b?[i]:[])
      const writes=[],events=[],questions=[],issues=[],invalid=[]
      let revision=0
      const session=await openDesktop({pid:704,transport:{
        async request(c){
          const ack={id:c.id,ok:true}
          if(c.op==='list')return {...ack,windows:[{window:'12',title:'Isolated sample'}]}
          if(c.pid!==704||c.window!=='12')invalid.push('scope')
          if(c.op==='read'){
            const controls=structuredClone(rows)
            if(++revision%2)controls.reverse()
            return {...ack,controls,revision,panel:false}
          }
          const i=rows.findIndex(row=>row.ref===c.ref)
          writes.push(i)
          if(c.op!=='write'||i<0||c.revision!==revision)invalid.push('dispatch')
          else if(rows[i].role==='check'&&c.action==='check')rows[i].checked=c.checked
          else if(rows[i].role==='text'&&c.action==='fill')rows[i].value=c.value
          else invalid.push('unexpected-role')
          return {...ack,delivered:true}
        },
        close(){},
      }})
      const host=createDesktopHost({session,window:'12',authorize:()=>true,
        async approve(q){questions.push(q);return {id:q.id,outcome:'allowed-once'}},
        onIssue:reason=>issues.push(reason),
        audit(e){events.push(e)},
      })
      try{
        const r=await host.submit(command)
        const q=questions.filter(q=>q.kind==='action')
        t.diagnostic(JSON.stringify({kind,id:index+1,status:r.status,expected,writes,
          decisions:q.length,verified:r.verified,issues}))
        assert.deepEqual(invalid,[])
        assert.deepEqual(writes.slice().sort(),expected)
        assert.deepEqual(rows.map(r=>r.checked??r.value),source.map(([,a,b])=>b??a))
        assert.equal(q.length,expected.length)
        assert.deepEqual([r.dispatched,r.receipts,r.verified],Array(3).fill(expected.length))
        assert.equal(r.status,kind==='finish'?'done':'blocked')
        assert.equal(questions.length,expected.length+Number(kind==='finish'))
        for (const [i,question] of q.entries()) {
          assert.ok(question.detail.includes(rows[writes[i]].label))
          assert.deepEqual(events.filter(e=>e.id===question.id).map(e=>e.phase),
            ['asked','allowed','released','dispatch','receipt','verified'])
        }
      }finally{
        await host.close()
        await session.close()
      }
    })
  }
}
