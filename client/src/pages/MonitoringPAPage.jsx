import { Link } from 'react-router-dom'
import { ArrowUpRight, Snowflake, Workflow, Zap, Thermometer } from 'lucide-react'
import PlantSummary from '../components/monitoring/pa/PlantSummary'
import AlarmSummary from '../components/monitoring/pa/AlarmSummary'
import StatusBadge from '../components/monitoring/pa/StatusBadge'
import { getPaPlant } from '../components/monitoring/pa/plant'
import '../components/monitoring/pa/pa.css'

function MaterialPreview() {
  return <svg aria-hidden="true" className="pa-flow-preview" viewBox="0 0 210 100" fill="none">
    <defs>
      <linearGradient id="pa-vessel">
        <stop stopColor="#536d86"/><stop offset=".36" stopColor="#e0ebf5"/>
        <stop offset=".6" stopColor="#abc1d3"/><stop offset="1" stopColor="#4c6581"/>
      </linearGradient>
      <linearGradient id="pa-air"><stop stopColor="#489ee4" stopOpacity="0"/><stop offset=".48" stopColor="#489ee4"/></linearGradient>
      <linearGradient id="pa-resin"><stop stopColor="#f9ae4c" stopOpacity="0"/><stop offset=".48" stopColor="#f9ae4c"/></linearGradient>
    </defs>
    <g strokeWidth="3" strokeLinejoin="round">
      <path d="M5 49H56V16H122V32M56 49V68H20" stroke="url(#pa-air)"/>
      <path d="M0 84H122V72M136 27H181V67H210" stroke="url(#pa-resin)"/>
    </g>
    <g fill="#142c43" stroke="#8bb6ce" strokeWidth="1.5">
      <circle cx="56" cy="49" r="5"/><circle cx="83" cy="16" r="5"/><circle cx="181" cy="50" r="5"/>
    </g>
    <g fill="url(#pa-vessel)">
      <rect x="118" y="20" width="8" height="16"/><rect x="108" y="21" width="28" height="10" rx="3"/>
      <path d="M94 43C94 31 150 31 150 43V65L126 80H118L94 65Z"/>
      <path d="M95 62V88M149 62V88" stroke="#9db6c9" strokeWidth="3"/>
      <rect x="91" y="41" width="62" height="3" rx="1"/><rect x="91" y="64" width="62" height="3" rx="1"/>
      <rect x="101" y="47" width="42" height="14" rx="3" fill="#0e253b"/>
      <path d="M107 54H137" stroke="#50cfe8" strokeWidth="5" strokeDasharray="3 2"/>
    </g>
  </svg>
}

export default function MonitoringPAPage() {
  const plant = getPaPlant()
  const sections = [
    { id: 'chillers', title: 'Chillers', summary: plant.chillers.length ? `${plant.chillers.length} chillers` : 'No PA chillers configured', icon: <Snowflake size={24} aria-hidden="true" />, status: 'NOT CONFIGURED' },
    { id: 'barrels', title: 'Material Flow', summary: 'Material transfer and mixing', icon: <Workflow size={24} aria-hidden="true" />, status: 'LIVE / SIMULATION' },
    { id: 'machines', title: 'Machine Power', summary: `${plant.machines.length} machines`, icon: <Zap size={24} aria-hidden="true" /> },
    { id: 'climate', title: 'Climate', summary: `${plant.climateZones.length} zones`, icon: <Thermometer size={24} aria-hidden="true" /> },
  ]
  return <main className="pa-dashboard pa-overview"><div className="pa-container">
    <header className="pa-header">
      <div><p className="pa-eyebrow">PENNSYLVANIA</p><h1>PA PLANT</h1><p className="pa-muted">Plant overview · Monitoring only</p></div>
    </header>
    <PlantSummary plant={plant} />
    <AlarmSummary alarms={plant.alarms} />
    <nav className="pa-section-nav" aria-label="PA equipment sections">
      {sections.map(({ id, title, summary, icon, status }) => <Link key={id} className="pa-section-link" to={`/monitoring/pa/${id}`}>
        {id === 'barrels' && <MaterialPreview/>}
        <div className="pa-section-title">{icon}<h2>{title}</h2></div>
        <p className="pa-section-count">{summary}</p>
        <div className="pa-section-bottom"><StatusBadge status={status} /><span className="pa-open">OPEN <ArrowUpRight size={18} aria-hidden="true" /></span></div>
      </Link>)}
    </nav>
  </div></main>
}
