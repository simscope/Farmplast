import { memo, useSyncExternalStore } from 'react'
import { EquipmentDefs, MachineArt, SiloArt, TankArt, PumpArt, MixerArt, CrusherArt, Receiver } from './FlowEquipment'
import './flowDiagram.css'

const portrait = '(max-width: 730px) and (orientation: portrait)'
function listen(resize) {
  const mq = window.matchMedia(portrait)
  mq.addEventListener('change', resize)
  return () => mq.removeEventListener('change', resize)
}
const matches = () => window.matchMedia(portrait).matches
const desktop = () => false

// Links are stable panel actions, independent of drawing dimensions. A
// specific piece of equipment can move on the web without changing the PLC.
function Select({point,name,open,x=0,y=0,disabled,children}) {
  function activate() { open(point[0],point[1],name) }
  return <g role="button" tabIndex="0" data-hmi={point.join(',')} data-disabled={disabled||undefined}
    className="flow-select" aria-label={name} transform={'translate('+x+' '+y+')'}
    onClick={activate} onKeyDown={e=>{
      if (e.key === 'Enter' || e.key === ' ') {
        e.preventDefault()
        e.stopPropagation()
        if (!e.repeat) activate()
      }
    }}>
    {children}
  </g>
}

function Pipe({d,vacuum=false,running=false}) {
  return <g className={'mf-pipe '+(vacuum?'is-vacuum':'is-material')+(running?' is-moving':'')}>
    <path d={d} stroke="#020910" strokeWidth="12"/>
    <path d={d} stroke="currentColor" strokeWidth="7"/>
    <path d={d} stroke="white" strokeOpacity=".22" strokeWidth="1.6" transform="translate(-1 -1)"/>
    {running && <path className="mf-pulse" d={d} stroke="#f6ffff" strokeWidth="4" strokeDasharray="4 22"/>}
  </g>
}

function Tee({x,y,vacuum}) {
  return <circle cx={x} cy={y} r="6.4" fill={vacuum?'#72caff':'#ffc070'} stroke="#091420" strokeWidth="2.5"/>
}

function Valve({tag,x,y,point,open,vertical=false,left=false,on=false}) {
  return <Select x={x} y={y} point={point} open={open} name={'Valve '+tag}>
    <rect x={vertical&&left?-59:-26} y={vertical || tag==='D1' ? -26 : -43} width={vertical?85:52} height={vertical?52:73} fill="transparent"/>
    <g transform={vertical?'rotate(90)':undefined}>
      <path d="M-22-14L0 0-22 14ZM22-14L0 0 22 14Z" fill={on?'#0c8d84':'#425e76'} stroke="#aac3d6" strokeWidth="1.6" strokeLinejoin="round"/>
      <rect x="-25" y="-14" width="4" height="28" rx="2" fill="url(#mf-gear)"/>
      <rect x="21" y="-14" width="4" height="28" rx="2" fill="url(#mf-gear)"/>
      <circle r="15" fill={on?'#14cba7':'#162d43'} stroke={on?'#83fce0':'#7d9ab4'} strokeWidth="2"/>
      <path d={on?'M-7 0H7M0-7V7':'M-6 0H6'} stroke={on?'#031d2a':'#b5cedf'} strokeWidth="2.6" strokeLinecap="round"/>
    </g>
    <text className="mf-tag" x={vertical? (left?-24:24) :0} y={vertical?1:tag.startsWith('V')?-30:37} textAnchor={vertical?(left?'end':'start'):'middle'}>{tag}</text>
  </Select>
}

function Timing({device,w=80}) {
  const active=device?.filling || device?.dumping
  const label=device?.fill==null?'—':active?device.remaining+' s':null
  return <g>
    <rect x={-w/2} y="11" width={w} height="30" rx="6" fill="#0a1b2b" stroke={active?'#54f5ca':'#68889e'} strokeWidth="1.4"/>
    <text className="flow-value" fontSize="17" y="27" fill={active?'#68f4d5':'#c7d6e5'}>
      {label ?? <><tspan fill="#89daff">{device.fill}</tspan><tspan fill="#7790a9"> / </tspan><tspan fill="#ffbf73">{device.dump} s</tspan></>}
    </text>
  </g>
}

const machineY = i => 42+i*191
function Machine({i,device,open}) {
  const off = device?.enabled === false
  const state = device?.manual ? 'Manual' : device?.dumping ? 'Discharging' : device?.filling ? 'Filling'
    : off ? 'Disabled' : device?.enabled ? 'Enabled' : '—'
  const running = device?.filling || device?.manual
  const color = running || device?.dumping ? '#60f4cb' : off ? '#ffb571' : device?.enabled ? '#75cfea' : '#667f99'
  return <Select x={38} y={machineY(i)} point={[81,166+139*i]} name={'Machine '+(i+1)} open={open} disabled={off}>
    <rect x="-6" y="-10" width="286" height="182" fill="transparent"/>
    <text className="mf-name" x="0" y="10">Machine {i+1}</text>
    <circle cx="5" cy="44" r="4.3" fill={color}/>
    <text x="18" y="45" fill={color} className="mf-detail">{state}</text>
    <g className="mf-unit" opacity={off ? .49 : 1}>
      <MachineArt running={running}/>
      <g transform="translate(215 21)"><Receiver w={77}><Timing device={device} w={86}/></Receiver></g>
    </g>
  </Select>
}

function MachineBank({flow,open,small}) {
  const route=flow?.route
  const feeding=flow?.pumpOn && route>=0 && route<4
  return <g transform={small?'translate(45 0)':undefined}>
    <Pipe d={'M475 50V647Q475 665 493 665H'+(small?522:516)} vacuum/>
    <Pipe d="M431 89V662"/>
    {small && <Pipe d="M522 551H431"/>}
    <Pipe d="M431 662H278"/>
    {[0,1,2,3].map(i=>{
      const y=machineY(i)
      return <g key={i}>
        {i!==3 && <Pipe d={'M431 '+(y+47)+'H280'}/>}
        <Pipe d={'M253 '+(y+34)+'V'+(y+21)+'Q253 '+(y+8)+' 266 '+(y+8)+'H475'} vacuum/>
      </g>
    })}
    {feeding && <g>
      <Pipe d={'M253 '+(machineY(route)+34)+'v-13q0-13 13-13H475V647Q475 665 493 665H516'} vacuum running/>
      <Pipe d={'M431 551V'+(machineY(route)+47)+'H280'} running/>
      {small && <Pipe d="M522 551H431" running/>}
    </g>}
    {[0,1,2,3].map(i=><g key={i}>
      <Tee x={475} y={machineY(i)+8} vacuum/><Tee x={431} y={machineY(i)+47}/>
      <Valve tag={'V'+(i+1)} x={355} y={machineY(i)+8} point={[300,131+139*i]} open={open} on={!!(flow?.outputMask & 1<<i)}/>
      <Machine i={i} device={flow?.machines[i]} open={open}/>
    </g>)}
    {small && <Tee x={431} y={551}/>}

    <g transform="translate(38 830)" className="mf-legend">
      <path d="M0 0H32" stroke="#54b9fb" strokeWidth="5" strokeLinecap="round"/>
      <text x="46" y="1">Vacuum</text>
      <path d="M148 0H180" stroke="#f7ab4e" strokeWidth="5" strokeLinecap="round"/>
      <text x="194" y="1">Material</text>
    </g>
  </g>
}

function Pump({number,flow,open}) {
  const x=number===1?592:898
  const on=number===1 && !!flow?.pumpOn
  const label='Pump '+number
  const px=number===1?476:739
  return <g transform={'translate('+x+' 665)'}>
    <Select name={label} point={[px,546]} open={open}>
      <rect x="-76" y="-96" width="152" height="146" fill="transparent"/>
      <PumpArt number={number} on={on}/>
      <text className="flow-value" y="-71" fill={on?'#5af1ca':'#92acc4'} fontSize="18">{on?'DO6 on':'— kPa'}</text>
    </Select>
    <Select name={label+' details'} point={[px,664]} open={open}>
      <rect x="-60" y="54" width="120" height="43" fill="transparent"/>
      <text y="80" className="mf-name" textAnchor="middle">{label}</text>
    </Select>
  </g>
}

function TankGroup({open,flow,small}) {
  const tank=flow?.tank
  const draw = flow?.route===4 && flow.pumpOn
  return <g transform={small?'translate(-434 889)':undefined}>
    {small && <g>
      <Pipe d="M475 104V647Q475 665 493 665H516" vacuum/>

    </g>}
    <Pipe d={'M776 130H973Q990 130 990 147V781Q990 798 1007 798H'+(small?1028:1480)}/>
    <Pipe d={'M735 494V533Q735 551 717 551H'+(small?475:431)} running={flow?.pumpOn && flow.route>=0 && flow.route<4}/>
    {!small && <Tee x={431} y={551}/>}
    <Pipe d="M735 123V116Q735 104 723 104H475" vacuum/>
    {draw && <>
      <Pipe d="M735 123V116Q735 104 723 104H475V647Q475 665 493 665H516" vacuum running/>
      <Pipe d="M990 541V147Q990 130 973 130H776" running/>
    </>}
    <Pipe d="M750 710V714Q750 722 758 722H805Q821 722 821 738V766Q821 782 837 782H1012Q1029 782 1029 765V564Q1029 548 1045 548H1108"/>
    <Pipe d={'M979 665H997Q1012 665 1012 650V411Q1012 395 1028 395H'+(small?1057:1510)} vacuum/>
    <Tee x={475} y={104} vacuum/>
    <Valve tag="V5" point={[482,175]} open={open} x={568} y={104} on={!!(flow?.outputMask&16)}/>
    <Select name="Central tank" point={[608,310]} x={735} open={open}>
      <rect x="-128" y="23" width="256" height="500" fill="transparent"/>
      <text className="mf-name" y="52" textAnchor="middle">Central tank</text>
      <g transform="translate(0 106)"><Receiver w={89}><Timing device={tank} w={94}/></Receiver></g>
      <g transform="translate(0 181)"><TankArt level={tank?.level} low={tank?.low} high={tank?.high}/></g>
    </Select>
    <Pump number={1} flow={flow} open={open}/>
    <Pump number={2} flow={flow} open={open}/>
    <Select name="Crusher" point={[608,546]} x={750} y={665} open={open}>
      <rect x="-62" y="-70" width="124" height="166" fill="transparent"/>
      <CrusherArt/>
      <text className="mf-name" textAnchor="middle" y="80">Crusher</text>
    </Select>
    <Valve tag="D1" point={[672,623]} x={887} y={782} open={open}/>
  </g>
}

const siloX = i => 1090+138*i
const mixerX = i => 1140+170*i
function IngredientBank({flow,open,small}) {
  return <g transform={small?'translate(-1004 1778)':undefined}>
    {small && <>
      <Pipe d="M1042 798H1480"/>
      <Pipe d="M1042 395H1510" vacuum/>
    </>}
    {small && <Pipe d="M1042 548H1108"/>}
    <Pipe d="M1090 349H1504"/>
    {[0,1,2,3].map(i=><g key={i}>
      <Pipe d={'M'+siloX(i)+' 233V349'}/>
      <Tee x={siloX(i)} y={349}/>
      <Select point={[873+113*i,193]} x={siloX(i)} name={'Silo '+(i+1)} open={open}>
        <rect x="-55" y="24" width="116" height="241" fill="transparent"/>
        <text className="mf-name" textAnchor="middle" y="52">Silo {i+1}</text>
        <g transform="translate(0 77)"><SiloArt level={flow?.silos[i].level}/></g>
      </Select>
      <Valve x={siloX(i)} y={300} tag={'S'+(i+1)} point={[873+113*i,279]} open={open} vertical/>
    </g>)}
    {[0,1,2].map(i=>{
      const x=mixerX(i), m=flow?.mixers[i]
      const n=i+1
      const value=m?.enabled === false ? 'Disabled' : m?.phase ? ['—','Filling','Mixing','Ready','Emptying'][m.phase] : '—'
      return <g key={i}>
        <Pipe d={'M'+(x-30)+' 349V533'}/>
        <Pipe d={'M'+(x+30)+' 395V533'} vacuum/>
        <Tee x={x-30} y={349}/><Tee x={x+30} y={395} vacuum/>
        <Pipe d={'M'+x+' 667V798'}/><Tee x={x} y={798}/>
        <Valve tag={'M'+n} x={x-30} y={454} point={[873+144*i,378]} open={open} vertical left/>
        <Valve tag={'V'+(6+i)} x={x+30} y={454} point={[925+144*i,378]} open={open} vertical/>
        <Valve tag={'B'+n} x={x} y={738} point={[899+144*i,606]} open={open} vertical/>
        <Select name={'Mixer '+n} x={x} y={498} open={open} point={[899+144*i,525]} disabled={m?.enabled === false}>
          <rect x="-72" y="-6" width="144" height="198" fill="transparent"/>
          <g opacity={m?.enabled === false ? .5 : 1}>
            <Receiver w={88}><Timing device={m} w={92}/></Receiver>
          </g>
          <g transform="translate(0 76)"><MixerArt value={value}/></g>
        </Select>
        <Select name={'Recipe '+n} x={x} y={835} open={open} point={[899+144*i,663]}>
          <rect x="-77" y="-22" width="154" height="44" fill="transparent"/>
          <text className="mf-name" textAnchor="middle" x="-9" y="0">Mixer {n}</text>
          <path d="M43-6L49 0 43 6" stroke="#5cd3f3" strokeWidth="2.5" strokeLinecap="round" fill="none"/>
        </Select>
      </g>
    })}
  </g>
}

export default memo(function FlowDiagram({flow,open}) {
  const small=useSyncExternalStore(listen,matches,desktop)
  return <svg className="flow-diagram" viewBox={small?'0 0 600 2655':'0 0 1600 868'}
    aria-label="Material Flow" role="group" xmlns="http://www.w3.org/2000/svg">
    <EquipmentDefs/>
    <MachineBank flow={flow} open={open} small={small}/>
    <TankGroup flow={flow} open={open} small={small}/>
    <IngredientBank flow={flow} open={open} small={small}/>
    {small && <path d="M28 877H572M28 1756H572" stroke="#283f54" strokeWidth="2"/>}
  </svg>
})
