import { useEffect, useRef } from 'react'
import { Link, useLocation } from 'react-router-dom'
import { Archive, ChevronRight, Database, Factory, Fingerprint, Home, Menu, ReceiptText, Users, X } from 'lucide-react'
import { useAuth } from '../context/useAuth'
import PwaInstall from './PwaInstall'
import './appShell.css'

const reserveBuild = import.meta.env.VITE_PAYROLL_STANDBY === '1'
const mainLinks = [
  { to: '/', label: 'Home', short: 'Home', icon: Home },
  { to: '/dashboard', label: 'Employees', short: 'Employees', icon: Users },
  { to: '/dashboard#payroll', label: 'Payroll & checks', icon: ReceiptText },
  { to: '/monitoring/nj', label: 'Monitoring NJ', short: 'NJ', icon: Factory },
  { to: '/monitoring/pa', label: 'Monitoring PA', short: 'PA', icon: Factory },
]
const adminLinks = [
  { to: '/employees/former', label: 'Former employees', icon: Archive },
  { to: '/employees/zkt-review', label: 'ZKT attendance', icon: Fingerprint },
  { to: '/admin/backup', label: 'Database backup', icon: Database },
]

function isSelected(to, pathname, hash) {
  if (to.includes('#')) return pathname === '/dashboard' && hash === '#payroll'
  if (to === '/') return pathname === '/'
  if (to === '/dashboard') return (pathname === '/dashboard' && hash !== '#payroll')
    || (pathname.startsWith('/employees/') && !['/employees/former', '/employees/zkt-review'].includes(pathname))
  return pathname === to || pathname.startsWith(to + '/')
}

function routeLabel(pathname, hash) {
  if (pathname === '/dashboard') return hash === '#payroll' ? 'Payroll & checks' : 'Employees'
  if (pathname === '/login') return 'Sign in'
  if (pathname === '/employees/former') return 'Former employees'
  if (pathname === '/employees/zkt-review') return 'ZKT attendance'
  if (pathname.endsWith('/paystub')) return 'Pay stub'
  if (pathname.startsWith('/employees/')) return 'Employee details'
  if (pathname === '/admin/backup') return 'Database backup'
  if (pathname.startsWith('/monitoring/nj/chiller-')) return 'Chiller HMI'
  if (pathname.startsWith('/monitoring/nj/barrel-')) return 'Material barrel'
  if (pathname.endsWith('/climate/programming')) return 'Climate diagnostics'
  if (pathname.endsWith('/climate')) return 'Climate control'
  if (pathname.endsWith('/machines')) return 'Machine power'
  if (pathname.endsWith('/barrels')) return 'Barrels / Mixers'
  if (pathname.endsWith('/chillers')) return 'Chillers'
  if (pathname.startsWith('/monitoring/pa')) return 'Monitoring PA'
  if (pathname.startsWith('/monitoring/nj')) return 'Monitoring NJ'
  if (pathname === '/monitoring') return 'Monitoring'
  return 'Home'
}

function ScrollToRoute() {
  const { pathname, hash } = useLocation()
  useEffect(() => {
    if (!hash) {
      window.scrollTo(0, 0)
      return
    }
    let id
    try { id = decodeURIComponent(hash.slice(1)) } catch { return }
    const jump = () => {
      const target = document.getElementById(id)
      if (!target) return false
      target.scrollIntoView({ block: 'start' })
      return true
    }
    if (jump()) return
    const observer = new MutationObserver(() => { if (jump()) observer.disconnect() })
    observer.observe(document.getElementById('farmplast-route'), { childList: true, subtree: true })
    const timer = setTimeout(() => observer.disconnect(), 10000)
    return () => { clearTimeout(timer); observer.disconnect() }
  }, [pathname, hash])
  return null
}

export default function AppShell({ children }) {
  const { user, profile } = useAuth()
  const { pathname, hash } = useLocation()
  const menu = useRef(null)
  const available = mainLinks.filter(link => !reserveBuild || link.to.startsWith('/dashboard'))
  const administrative = profile?.role === 'admin' ? adminLinks : []
  const bottomLinks = available.filter(link => !link.to.includes('#'))
  const label = routeLabel(pathname, hash)

  function navLink(link, mobile = false) {
    const Icon = link.icon
    const active = isSelected(link.to, pathname, hash)
    return <Link key={link.to} to={link.to} className={'farmplast-nav-link' + (active ? ' is-active' : '')}
      aria-current={active ? 'page' : undefined} onClick={() => menu.current?.close()}>
      <Icon size={mobile ? 21 : 18} aria-hidden="true" /><span>{mobile ? link.short : link.label}</span>
    </Link>
  }

  return <div className="farmplast-app">
    <ScrollToRoute />
    <a className="farmplast-skip-link" href="#farmplast-route">Skip to content</a>
    <aside className="farmplast-sidebar" aria-label="Farmplast navigation">
      <Link className="farmplast-brand" to={reserveBuild ? '/dashboard' : '/'}><Factory aria-hidden="true" size={26} />Farmplast</Link>
      <div className="farmplast-nav-group">Workspace</div>
      <nav aria-label="Main navigation">{available.map(link => navLink(link))}</nav>
      {administrative.length > 0 && <><div className="farmplast-nav-group">Administration</div>
        <nav aria-label="Administration">{administrative.map(link => navLink(link))}</nav></>}
      <div className="farmplast-sidebar-footer">New Jersey / Pennsylvania</div>
    </aside>
    <div className="farmplast-workspace">
      <header className="farmplast-topbar">
        <Link className="farmplast-mobile-brand" to={reserveBuild ? '/dashboard' : '/'} aria-label="Farmplast home"><Factory size={22} aria-hidden="true" /><span>Farmplast</span></Link>
        <div className="farmplast-breadcrumb"><span>Farmplast</span><ChevronRight size={15} aria-hidden="true" /><strong>{label}</strong></div>
        <div className="farmplast-topbar-actions"><PwaInstall /><Link to={user ? '/dashboard' : '/login'} className="farmplast-account-link">{user ? 'Account' : 'Sign in'}</Link></div>
      </header>
      <div id="farmplast-route" className="farmplast-route" tabIndex={-1}>{children}</div>
    </div>
    <nav className="farmplast-bottom-nav" aria-label="Mobile navigation" style={{ '--farmplast-nav-count': bottomLinks.length + 1 }}>
      {bottomLinks.map(link => navLink(link, true))}
      <button type="button" className={'farmplast-nav-link' + (administrative.some(link => isSelected(link.to, pathname, hash)) ? ' is-active' : '')}
        aria-haspopup="dialog" onClick={() => menu.current?.showModal()}><Menu size={21} aria-hidden="true" /><span>More</span></button>
    </nav>
    <dialog ref={menu} className="farmplast-menu-dialog" aria-label="All Farmplast sections"
      onClick={event => { if (event.target === event.currentTarget) menu.current.close() }}>
      <div className="farmplast-menu-heading"><h2>Farmplast</h2><button type="button" aria-label="Close navigation" onClick={() => menu.current.close()}><X size={22} /></button></div>
      <nav aria-label="All sections">{available.map(link => navLink(link))}{administrative.map(link => navLink(link))}
        <Link className="farmplast-nav-link" to={user ? '/dashboard' : '/login'} onClick={() => menu.current.close()}><Users size={18} aria-hidden="true" />{user ? 'Account' : 'Sign in'}</Link>
      </nav>
    </dialog>
  </div>
}
