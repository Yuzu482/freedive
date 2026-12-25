// This entry runs only on demand. No NEXT host, model, network or desktop.
import {fixture} from '../tests/visual-cadence/fixture.mjs'
import {compare} from '../tests/visual-cadence/compare.mjs'

export function report(rows,source){
  const heading=`Freedive offline v1 | ${process.platform}/${process.arch} | ${process.version} | ${source}`
  const lines=[heading,'load      clocks  missed   burst  max  reserve  drawn  draw-p95  cpu%']
  for(const r of rows){
    const ms=r.drawP95===null?'-':r.drawP95.toFixed(1)+'ms'
    lines.push([r.load.padEnd(10),r.arm==='base'?'1':'2',
      `${r.missed}/${r.slots}`.padStart(11),String(r.burstSlots).padStart(6),String(r.longest).padStart(4),
      String(r.rescued).padStart(8),String(r.drawn).padStart(6),ms.padStart(9),r.cpu.toFixed(1).padStart(6)].join(' '))
  }
  return lines.join('\n')
}

async function main(args){
  if(args.length&&!(args.length===2&&args[0]==='--clip')){
    console.error('Usage: node experiments/try.mjs [--clip ID]')
    process.exitCode=2
    return
  }
  const input=args.length?await (await import('../tests/visual-cadence/media.mjs')).recording(args[1]):fixture(34)
  const source=args.length?input.clip.info.id:'synthetic-34'
  console.log('Replaying locally. The heavy case pauses the primary clock for about half a second.')
  const rows=await compare(input)
  if(!args.length){
    console.log('\n. primary   R reserve   - missed\n')
    for(const r of rows)
      console.log(`${r.load.padEnd(7)} ${r.arm==='base'?'one':'two'} |${r.marks}|`)
  }
  console.log('\nShare only this block after reviewing it.\n')
  console.log(report(rows,source))
  console.log('\nBurst counts slots in runs of at least two misses. Draw time covers displayed frames only.')
  console.log('Results vary with scheduling. A tie or a regression is useful too.')
}

if(import.meta.main)await main(process.argv.slice(2))
