import { useEffect, useRef } from 'react'
import { Link, useLocation, useNavigate } from 'react-router-dom'
import { Archive, ChevronRight, Database, Factory, LogOut, Menu, RefreshCw, ShieldCheck, Users, X } from 'lucide-react'
import { useAuth } from '../context/useAuth'
import { flowMode, flowRoute, rememberFlowMode } from './monitoring/pa/materialFlowMode'
import PwaInstall from './PwaInstall'
import './appShell.css'

const reserveBuild = import.meta.env.VITE_PAYROLL_STANDBY === '1'
const mainLinks = [
  { to: '/dashboard', label: 'Employees', short: 'Employees', icon: Users },
  { to: '/monitoring/nj', label: 'Monitoring NJ', short: 'NJ', icon: Factory },
  { to: '/monitoring/pa', label: 'Monitoring PA', short: 'PA', icon: Factory },
  { to: '/safety', label: 'Safety', short: 'Safety', icon: ShieldCheck, adminOnly: true },
]
const adminLinks = [
  { to: '/employees/former', label: 'Former employees', icon: Archive },
  { to: '/admin/backup', label: 'Database backup', icon: Database },
]

function isSelected(to, pathname) {
  if (to === '/dashboard') return pathname === '/dashboard'
    || (pathname.startsWith('/employees/') && !['/employees/former', '/employees/zkt-review'].includes(pathname))
  return pathname === to || pathname.startsWith(to + '/')
}

function routeLabel(pathname) {
  if (pathname === '/dashboard') return 'Employees'
  if (pathname === '/safety') return 'Safety'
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
  if (pathname.endsWith('/barrels')) return 'Material Flow'
  if (pathname.endsWith('/chillers')) return 'Chillers'
  if (pathname.startsWith('/monitoring/pa')) return 'Monitoring PA'
  if (pathname.startsWith('/monitoring/nj')) return 'Monitoring NJ'
  if (pathname === '/monitoring') return 'Monitoring'
  return 'Farmplast'
}

function RefreshBrand({ className, children }) {
  return <button type="button" className={`farmplast-refresh ${className}`}
    aria-label="Farmplast — refresh page" title="Refresh page" onClick={() => window.location.reload()}>
    {children}
  </button>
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
  const { user, profile, signOut, loading } = useAuth()
  const { pathname, search } = useLocation()
  const navigate = useNavigate()
  const menu = useRef(null)
  const available = mainLinks.filter(link => (!reserveBuild || link.to.startsWith('/dashboard'))
    && (!link.adminOnly || (user && profile?.role === 'admin')))
  const administrative = profile?.role === 'admin' ? adminLinks : []
  const bottomLinks = available
  const moreSelected = administrative.some(link => isSelected(link.to, pathname))
  const label = routeLabel(pathname)
  const materialFlow = pathname === flowRoute
  const mode = materialFlow && flowMode(search, user, loading)

  async function handleLogout() {
    menu.current?.close()
    await signOut()
    navigate('/login', { replace: true })
  }

  function logoutButton() {
    return user && <button type="button" className="farmplast-nav-link farmplast-logout-button" onClick={handleLogout}>
      <LogOut size={18} aria-hidden="true" /><span>Logout</span>
    </button>
  }

  function navLink(link, mobile = false) {
    const Icon = link.icon
    const active = isSelected(link.to, pathname)
    return <Link key={link.to} to={link.to} className={'farmplast-nav-link' + (active ? ' is-active' : '')}
      aria-current={active ? 'page' : undefined} onClick={() => menu.current?.close()}>
      <Icon size={mobile ? 21 : 18} aria-hidden="true" /><span>{mobile ? link.short : link.label}</span>
    </Link>
  }

  return <div className="farmplast-app">
    <ScrollToRoute />
    <a className="farmplast-skip-link" href="#farmplast-route">Skip to content</a>
    <aside className="farmplast-sidebar" aria-label="Farmplast navigation">
      <RefreshBrand className="farmplast-brand"><Factory aria-hidden="true" size={26} />Farmplast</RefreshBrand>
      <div className="farmplast-nav-group">Workspace</div>
      <nav aria-label="Main navigation">{available.map(link => navLink(link))}</nav>
      {administrative.length > 0 && <><div className="farmplast-nav-group">Administration</div>
        <nav aria-label="Administration">{administrative.map(link => navLink(link))}</nav></>}
      <div className="farmplast-sidebar-footer">
        {logoutButton()}
        <div className="farmplast-sidebar-location">New Jersey / Pennsylvania</div>
      </div>
    </aside>
    <div className="farmplast-workspace">
      <header className={'farmplast-topbar' + (materialFlow ? ' has-flow-mode' : '')}>
        <RefreshBrand className="farmplast-mobile-brand"><RefreshCw size={19} aria-hidden="true" /><span>Farmplast</span></RefreshBrand>
        <div className="farmplast-breadcrumb">
          <RefreshBrand className="farmplast-breadcrumb-brand">Farmplast<RefreshCw size={14} aria-hidden="true" /></RefreshBrand>
          <ChevronRight size={15} aria-hidden="true" /><strong>{label}</strong>
        </div>
        {materialFlow && <nav className="farmplast-flow-mode" aria-label="Material Flow mode">
          <Link to="?mode=live" replace title="Read-only PLC monitoring"
            aria-current={mode === 'live' ? 'page' : undefined}
            onClick={() => rememberFlowMode('live', user)}>Live</Link>
          <Link to="?mode=simulation" replace title="Runs in this tab without a connection to plant equipment"
            aria-current={mode === 'simulation' ? 'page' : undefined}
            onClick={() => rememberFlowMode('simulation', user)}>Simulation</Link>
        </nav>}
        <div className="farmplast-topbar-actions"><PwaInstall /><Link to={user ? '/dashboard' : '/login'}
          state={materialFlow && !user ? { returnTo: flowRoute + '?mode=live' } : undefined}
          className="farmplast-account-link">{user ? 'Account' : 'Sign in'}</Link></div>
      </header>
      <div id="farmplast-route" className="farmplast-route" tabIndex={-1}>{children}</div>
    </div>
    <nav className="farmplast-bottom-nav" aria-label="Mobile navigation" style={{ '--farmplast-nav-count': bottomLinks.length + 1 }}>
      {bottomLinks.map(link => navLink(link, true))}
      <button type="button" className={'farmplast-nav-link' + (moreSelected ? ' is-active' : '')}
        aria-haspopup="dialog" onClick={() => menu.current?.showModal()}><Menu size={21} aria-hidden="true" /><span>More</span></button>
    </nav>
    <dialog ref={menu} className="farmplast-menu-dialog" aria-label="All Farmplast sections"
      onClick={event => { if (event.target === event.currentTarget) menu.current.close() }}>
      <div className="farmplast-menu-heading"><h2>Farmplast</h2><button type="button" aria-label="Close navigation" onClick={() => menu.current.close()}><X size={22} /></button></div>
      <nav aria-label="All sections">{available.map(link => navLink(link))}{administrative.map(link => navLink(link))}
        <Link className="farmplast-nav-link" to={user ? '/dashboard' : '/login'} onClick={() => menu.current.close()}><Users size={18} aria-hidden="true" />{user ? 'Account' : 'Sign in'}</Link>
      </nav>
      {user && <div className="farmplast-menu-footer">{logoutButton()}</div>}
    </dialog>
  </div>
}
