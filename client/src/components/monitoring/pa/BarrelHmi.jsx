import { useEffect, useRef, useState } from 'react'
import { Link, Navigate, useLocation } from 'react-router-dom'
import { useAuth } from '../../../context/useAuth'
import panelUrl from '../../../assets/pa-hmi-v82.wasm?url'
import { mountMaterialFlow } from './materialFlow'
import { watchMaterialFlow } from './materialFlowLive'
import { flowMode, flowRoute } from './materialFlowMode'
import './barrelHmi.css'

const messages = {
  connecting: 'Connecting to the PLC…',
  paused: 'Refreshing PLC data…',
  offline: 'PLC offline. Waiting for fresh readings.',
  unavailable: 'Live data unavailable. Reconnecting…',
  invalid: 'Invalid PLC data. Waiting for a new reading.',
  denied: 'PA operator access is required to view live readings.',
  expired: 'Session expired. Sign in again to view live readings.',
  failed: 'Material Flow could not load. Refresh the page to try again.',
}

export default function BarrelHmi() {
  const { user, session, loading } = useAuth()
  const { search } = useLocation()
  const mode = flowMode(search, user, loading)
  if (!mode || (mode === 'live' && loading && !user)) {
    return <main lang="en" className="pa-material-flow" aria-busy="true">Loading…</main>
  }
  if (mode === 'simulation') return <Panel key="simulation" />
  // Keep a live visit in live mode if the operator later signs out in another tab.
  if (new URLSearchParams(search).get('mode') !== 'live') return <Navigate replace to="?mode=live" />
  if (!user?.id || !session?.access_token || session.user?.id !== user.id) {
    return <main lang="en" className="pa-material-flow">
      <Link className="farmplast-account-link" to="/login" state={{ returnTo: flowRoute + '?mode=live' }}>
        Sign in to view live PLC data
      </Link>
    </main>
  }
  return <Panel key={user.id} token={session.access_token} />
}

function Panel({ token }) {
  const canvas = useRef(null)
  const [status, setStatus] = useState(token ? 'connecting' : 'simulation')

  useEffect(() => {
    const controller = new AbortController()
    let view, unsubscribe
    function dispose() {
      view?.dispose()
      view = null
    }
    async function start() {
      const response = await fetch(panelUrl, { signal: controller.signal })
      if (!response.ok) throw new Error('HMI unavailable')
      const module = await WebAssembly.compile(await response.arrayBuffer())
      if (controller.signal.aborted) return
      const mount = snapshot => mountMaterialFlow(canvas.current, new WebAssembly.Instance(module).exports, snapshot)
      if (!token) {
        view = mount()
        return
      }
      setStatus('connecting')
      unsubscribe = watchMaterialFlow({
        token,
        onFrame(snapshot) {
          try {
            if (view) view.applyFrame(snapshot)
            else view = mount(snapshot)
            setStatus('live')
            return true
          } catch { return false }
        },
        onStatus(next) {
          dispose()
          setStatus(next)
        },
      })
    }
    start().catch(() => { if (!controller.signal.aborted) setStatus('failed') })
    return () => {
      controller.abort()
      unsubscribe?.()
      dispose()
    }
  }, [token])

  return <main lang="en" className="pa-material-flow" data-state={status} aria-label="Material Flow">
    {messages[status] && <div className="pa-material-status" role="status">
      {['offline', 'unavailable', 'invalid'].includes(status) && <strong>OFFLINE</strong>}
      <p>{messages[status]}</p>
    </div>}
    <canvas ref={canvas} width="1280" height="637" tabIndex={0} role="application"
      hidden={Boolean(messages[status])}
      aria-label={token ? 'Material Flow HMI v8.2 — Live · Read only' : 'Material Flow HMI v8.2 — Simulation'} />
  </main>
}
