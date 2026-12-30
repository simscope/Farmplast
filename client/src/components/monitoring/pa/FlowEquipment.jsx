// Local coordinates for the process drawing. All geometry is SVG, including
// small parts such as the pump vanes, mixer gearboxes and silo ladders.
const steel = 'url(#mf-steel)'
const edge = 'url(#mf-edge)'
const trim = 'url(#mf-trim)'
const painted = 'url(#mf-paint)'
const blue = 'url(#mf-blue)'
const glass = 'url(#mf-glass)'
const black = '#061222'
const bright = '#52e7f4'
const pin = '#a0b8c9'
const make = (n, render) => Array.from({length: n}, (_, i) => render(i))

export function EquipmentDefs() {
  const colors = {
    steel: ['#617991','#adc4d4','#eaf4fb','#d5e5f0','#b1c7d7','#829db3','#536d88'],
    edge: ['#8198b1','#eaf6fe','#effaff','#91afc6','#d3e2f0','#627c95'],
    trim: ['#4f6884','#819eb7','#536f89','#38516a','#1a324b'],
    paint: ['#dcecf6','#c1d5e6','#94afc5'],
    blue: ['#299ab6','#126988','#114e71','#092945'],
    glass: ['#08233c','#143d58','#071d32'],
    dark: ['#243c55','#0c1c2e','#0b1829'],
    rotor: ['#edf6ff','#6596b8','#244c70'],
    tint: ['#062134','#15a9c1'],
    gear: ['#b0ccdc','#5b738b','#243e58'],
  }
  return <defs>
    {Object.entries(colors).map(([name, stops]) => {
      const vertical = !['steel','edge','trim'].includes(name)
      return <linearGradient key={name} id={'mf-'+name} x1="0" x2={vertical?'0':'1'} y1="0" y2={vertical?'1':'0'}>
        {stops.map((c,i) => <stop key={i} offset={i/(stops.length-1)} stopColor={c}/>)}
      </linearGradient>
    })}
    <radialGradient id="mf-cap" cx=".35" cy=".2" r=".84">
      <stop stopColor="#f0f9ff"/><stop offset=".53" stopColor="#c3d7e5"/><stop offset="1" stopColor="#7692ac"/>
    </radialGradient>
    <radialGradient id="mf-shadow">
      <stop stopColor="#010710" stopOpacity=".94"/><stop offset="1" stopColor="#010710" stopOpacity="0"/>
    </radialGradient>
    <pattern id="mf-ribs" width="6" height="4" patternUnits="userSpaceOnUse">
      <rect width="6" height="1.6" fill="#c8edff" opacity=".45"/>
      <rect y="2.75" width="6" height="1.25" fill="#031826" opacity=".64"/>
    </pattern>
    <pattern id="mf-slot" width="5" height="8" patternUnits="userSpaceOnUse">
      <rect x="1" width="2" height="8" fill="#081a30" opacity=".75"/>
    </pattern>
  </defs>
}

function Pad({x=0,y,w=120}) {
  return <ellipse cx={x} cy={y} rx={w*.61} ry={w*.09} fill="url(#mf-shadow)" />
}

function Flange({x=0,y,w,h=7}) {
  return <g transform={'translate('+(x-w/2)+' '+y+')'}>
    <rect width={w} height={h} fill={trim} rx="2" stroke="#425873" strokeWidth=".8"/>
    <path d={'M2 1.2H'+(w-2)} stroke="#daefff" strokeOpacity=".8"/>
    <path d={'M1 '+(h-1)+'H'+(w-1)} stroke="#162b43" strokeOpacity=".75"/>
    {w>45 && [5,w-5].map(n=><circle key={n} cx={n} cy={h/2} r="1.45" fill="#c6d9e7"/>)}
  </g>
}

// Inlet for vacuum at (0,0), material at (width/2,23) and outlet at (0,76).
export function Receiver({w=80,children}) {
  return <g>
    <path d="M-10 0H10V76H-10Z" fill={edge}/>
    <path d={'M-'+w/2+' 32H'+w/2+'V46L10 67H-10L-'+w/2+' 46Z'} fill={steel}/>
    <path d={'M-'+w/2+' 46H'+w/2+'L'+(w/2-7)+' 51H-'+(w/2-7)+'Z'} fill="#102843" opacity=".34"/>
    <rect x={-w/2} y="8" width={w} height="36" rx="5" fill={steel}/>
    <Flange y={4} w={w+5} h={6}/><Flange y={43} w={w+5} h={5}/>
    <Flange y={66} w={29} h={6}/>
    {children}
  </g>
}

export function MachineArt({running}) {
  return <g transform="translate(0 91)">
    <Pad x={137} y={77} w={277}/>
    {[13,99,161,242].map(x=><rect key={x} x={x} y="68" width="19" height="10" rx="1" fill={trim}/>)}
    <path d="M0 58H274V72H0Z" fill="url(#mf-gear)"/>
    <path d="M0 60H274M0 69H274" stroke={black} strokeWidth="2"/>
    <path d="M11 8V-10" stroke={pin} strokeWidth="4"/>
    <rect x="7" y="-21" width="8" height="13" rx="2" fill="#20364b"/>
    <rect x="7" y="-21" width="8" height="6" rx="1" fill={running?'#67f1be':'#fab663'}/>
    <rect x="0" width="139" y="4" height="54" rx="4" fill={painted}/>
    <path d="M0 6H139V10H0Z" fill="#e6f3fb"/>
    <rect x="5" y="14" width="19" height="35" fill="url(#mf-ribs)" rx="1"/>
    <rect x="30" y="4" width="78" height="54" rx="2" fill={blue}/>
    <rect x="35" y="10" width="68" height="34" rx="3" fill={glass} stroke="#041b30" strokeWidth="2"/>
    <path d="M39 19H101M39 36H101" stroke="#66889f" strokeWidth="2"/>
    <path d="M42 15H57V41H42ZM80 15H96V41H80Z" fill={trim}/>
    <path d="M51 15L50 40M81 15V40M87 15V40" stroke="#12283e" strokeWidth="4"/>
    <path d="M55 27H80" stroke={pin} strokeWidth="5"/>
    <path d="M49 12L38 34V41H46L61 12ZM75 12L60 42H64L79 12Z" fill="#c7efff" opacity=".18"/>
    <rect x="95" y="19" width="3" height="16" rx="1" fill="#bcd2e1"/>
    <rect x="113" y="10" width="20" height="31" rx="2" fill={black}/>
    <rect x="116" y="13" width="14" height="13" rx="1" fill="#4092ad"/>
    <path d="M118 17H128M118 21H124" stroke="#a5e9fb" strokeWidth="1.6"/>
    <circle cx="119" cy="34" r="2.3" fill="#43efb3"/><circle cx="126" cy="34" r="2.3" fill="#819ab1"/>
    <circle cx="123" cy="49" r="4.4" fill="#fbaf55"/><circle cx="123" cy="49" r="2.6" fill="#9a4035"/>
    <rect x="139" y="11" width="108" height="23" rx="5" fill={trim}/>
    {make(7,i=><rect key={i} x={146+i*10} y="10" width="7.5" height="26" fill={steel} rx="2"/>)}
    <rect x="218" y="8" width="14" height="29" fill={trim} rx="2"/>
    <rect x="237" y="7" width="36" height="30" rx="3" fill={blue}/>
    <rect x="242" y="12" width="27" height="20" fill="url(#mf-slot)"/>
    <rect x="139" y="37" width="135" height="21" rx="2" fill={painted}/>
    <rect x="142" y="40" width="127" height="3" fill="#e4f6ff"/>
    {make(4,i=><rect key={i} x={145+i*31} y="44" width="25" height="10" rx="1" fill="#66839e"/>)}
    <path d="M0 57H274" stroke="#059dbc" strokeWidth="4"/>
  </g>
}

function Meter({level,large=false}) {
  const width=large?140:70, height=large?128:63
  const filled = level == null ? 0 : Math.min(1,Math.max(0,level/100))*height
  return <g transform={'translate('+(-width/2)+' '+(-height/2)+')'}>
    <rect x="-3" y="-3" width={width+6} height={height+6} rx={large?15:9} fill={trim} stroke="#dfedf7" strokeWidth="1.3"/>
    <rect width={width} height={height} rx={large?12:6} fill={glass} stroke="#041222" strokeWidth="2"/>
    {!!filled && <rect x="2" y={height-filled} height={filled} width={width-4} rx="3" fill="url(#mf-tint)" opacity=".72"/>}
    {make(9,i=><line key={i} x1={large?8:4} x2={(i%4===0?14:9)*(large?1.45:.7)} y1={height*(i+1)/10} y2={height*(i+1)/10} stroke="#a4c6d9" strokeWidth={large?2:1} opacity=".8"/>)}
    <text x={width*.54} y={height*.52} className="flow-value" fontSize={large?33:20}>{level==null?'—':level+'%'}</text>
  </g>
}

// Central tank, centered horizontally. The receiver joins its crown at y=0.
export function TankArt({level,low,high}) {
  return <g>
    <Pad y={337} w={256}/>
    {[-1,1].map(i=><g key={i} transform={'scale('+i+' 1)'}>
      <path d="M109 311L57 270M109 263L69 300" stroke="#506e87" strokeWidth="6"/>
      <rect x="104" y="218" width="11" height="116" fill={steel}/>
      <rect x="96" y="330" width="27" height="6" fill={trim} rx="1.5"/>
    </g>)}
    <rect x="-20" width="40" height="17" fill={edge}/>
    <path d="M-117 52C-115 2 115 2 117 52Z" fill="url(#mf-cap)"/>
    <rect x="-118" y="51" width="236" height="186" fill={steel}/>
    <path d="M-117 232H117L20 306H-20Z" fill={steel}/>
    <path d="M-112 235H112L95 249H-95Z" fill="#334d69" opacity=".35"/>
    <path d="M-118 51H118V62H-118Z" fill="#4e6982" opacity=".4"/>
    <path d="M-106 69V220M102 69V220" stroke="#e8f3ff" opacity=".5" strokeWidth="1.5"/>
    <path d="M-99 69V220M110 69V220" stroke="#1e364e" opacity=".46"/>
    <Flange y={46} w={248} h={10}/><Flange y={231} w={248} h={10}/>
    {make(9,i=><g key={i}><circle cx={-104+i*26} cy={51} r="2.1" fill="#2d4b65"/><circle cx={-104+i*26} cy={236} r="2.1" fill="#2d4b65"/></g>)}
    <rect x="-17" y="306" width="34" height="19" fill={trim}/>
    <Flange y={302} w={47}/><Flange y={319} w={43}/>
    <g transform="translate(0 144)"><Meter level={level} large/></g>
    <rect x="-75" y="253" width="150" height="34" rx="8" fill="#0a1b2b" stroke="#57738c" strokeWidth="1.5"/>
    <text className="flow-value" x="0" y="271" fontSize="18" fill="#bee4f6">{low==null?'—':low+'%  /  '+high+'%'}</text>
  </g>
}

export function SiloArt({level}) {
  return <g>
    <Pad y={181} w={100}/>
    {[-1,1].map(i=><g key={i} transform={'scale('+i+' 1)'}>
      <path d="M43 169L14 140M40 145L31 159" stroke="#6989a1" strokeWidth="4"/>
      <rect x="39" y="105" width="6" height="76" fill={steel}/>
      <path d="M35 180H49" stroke="#849eb4" strokeWidth="4"/>
    </g>)}
    <rect x="-12" width="24" height="10" rx="3" fill={trim}/>
    <path d="M-46 22Q0 -11 46 22Z" fill="url(#mf-cap)"/>
    <rect x="-46" y="22" width="92" height="97" fill={steel}/>
    <path d="M-46 117H46L11 158H-11Z" fill={steel}/>
    <path d="M-44 118H44L37 126H-37Z" fill="#1b3750" opacity=".42"/>
    <rect x="-10" y="157" width="20" height="22" fill={trim}/>
    <Flange w={100} y={19} h={7}/><Flange w={100} y={112} h={7}/>
    <Flange w={27} y={156} h={5}/><Flange w={26} y={175} h={5}/>
    <path d="M-46 27H46V31H-46Z" fill="#32869e"/>
    <g transform="translate(0 71)"><Meter level={level}/></g>
    <g stroke="#91aabc" fill="none" strokeWidth="2.3">
      <path d="M45 114V11Q45 6 39 6H34M55 114V12Q55 6 50 6H48"/>
      {make(10,i=><path key={i} d={'M45 '+(16+i*10)+'h10'}/>)}
    </g>
  </g>
}

export function MixerArt({value}) {
  return <g>
    <Pad y={108} w={125}/>
    {[-56,50].map(x=><g key={x}>
      <rect x={x} y="42" width="7" height="64" fill={steel}/>
      <path d={'M'+(x-4)+' 106h15'} stroke={pin} strokeWidth="4"/>
    </g>)}
    <rect x="54" y="23" width="18" height="31" rx="3" fill={blue}/>
    <rect x="58" y="27" width="12" height="23" fill="url(#mf-ribs)"/>
    <path d="M-55 64H55L13 97H-13Z" fill={steel}/>
    <path d="M-56 10L-40 0H40L56 10V67H-56Z" fill={steel}/>
    <rect x="-13" y="96" width="26" height="13" fill={trim}/>
    <Flange w={119} y={7}/><Flange w={119} y={64}/><Flange w={30} y={102} h={5}/>
    <rect x="-48" y="20" width="96" height="38" rx="5" fill={glass} stroke="#344f69" strokeWidth="2"/>
    <text className="flow-value" y="40" fontSize="16">{value}</text>
  </g>
}

function Motor() {
  return <g>
    <rect x="0" y="-24" width="65" height="49" rx="7" fill={blue} stroke="#365673"/>
    <rect x="8" y="-20" width="44" height="40" rx="4" fill="url(#mf-ribs)"/>
    <rect x="16" y="-30" width="27" height="9" rx="2" fill={painted}/>
    <rect x="50" y="-24" width="5" height="49" fill={trim}/>
    <rect x="16" y="-5" width="23" height="10" rx="1" fill={painted}/>
    <path d="M19 0H34" stroke="#566e83" strokeWidth="1.7"/>
    <path d="M8 24H56V36H8Z" fill={trim}/>
  </g>
}

export function PumpArt({number,on}) {
  return <g transform={'scale('+(number===2?-1:1)+' 1)'}>
    <Pad y={46} w={148}/>
    <rect x="-68" y="35" width="142" height="8" rx="2" fill="url(#mf-gear)"/>
    <path d="M-58 34L-51 19H-8L-1 34Z" fill={trim}/>
    <g transform="translate(5 0)"><Motor/></g>
    <rect x="-80" y="-11" width="26" height="22" fill={painted}/>
    <rect x="-81" y="-17" width="6" height="34" rx="2" fill={trim}/>
    <g transform="translate(-30 0)">
      <circle r="41" fill="url(#mf-gear)" stroke="#6a88a1" strokeWidth="2"/>
      <circle r="34" fill={black} stroke={on?bright:'#25425c'} strokeWidth="3"/>
      <circle r="30" fill={glass}/>
      {make(8,i=><circle key={i} transform={'rotate('+i*45+')'} cy="-37" r="1.7" fill="#243e55"/>)}
      <g data-rotor={number} className={on?'mf-spinning':''}>
        {make(8,i=><path key={i} transform={'rotate('+i*45+')'} d="M-4 -7Q-17 -22 -7 -28Q5 -30 7 -22Q-2 -22 2 -7Z" fill={on?bright:'url(#mf-rotor)'}/>)}
        <circle r="9" fill={trim} stroke="#b5d0e3"/><circle r="4" fill={black}/>
      </g>
    </g>
  </g>
}

export function CrusherArt() {
  return <g>
    <Pad y={53} w={120}/>
    <path d="M-53 -62H53L32 -25H-32Z" fill={steel}/>
    <path d="M-43 -56H43L29 -30H-29Z" fill={blue}/>
    <Flange y={-65} w={114}/>
    <path d="M-10 -34L0 -52L10 -34Z" fill="#ffbb57"/>
    <path d="M0 -47V-40 M0 -38V-36" stroke="#342411" strokeWidth="2"/>
    <path d="M-43 20H43L11 48H-11Z" fill={steel}/>
    <Flange w={26} y={46} h={6}/>
    <rect x="-48" y="-25" width="96" height="51" rx="4" fill={trim}/>
    <rect x="-42" y="-21" width="84" height="42" rx="3" fill="#0a192b"/>
    <rect x="45" y="-15" width="15" height="29" rx="2" fill={blue}/>
    <rect x="47" y="-11" width="12" height="21" fill="url(#mf-ribs)"/>
    {[-20,20].map(x=><g key={x} transform={'translate('+x+' 0)'}>
      <circle r="15" fill={trim} stroke="#b1cadb" strokeWidth="7" strokeDasharray="6 4"/>
      <circle r="9" fill="url(#mf-gear)" stroke="#263e54" strokeWidth="3"/>
      <circle r="5" fill={glass}/>
    </g>)}
    {[-44,44].map(x=><path key={x} d={'M'+x+' 26v23m-8 0h16'} stroke="#8fa8bc" strokeWidth="5"/>)}
  </g>
}
