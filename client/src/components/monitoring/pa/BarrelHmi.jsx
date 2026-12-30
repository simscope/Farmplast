import { useCallback, useEffect, useRef, useState } from 'react'
import { Link, Navigate, useLocation } from 'react-router-dom'
import { useAuth } from '../../../context/useAuth'
import panelUrl from '../../../assets/pa-hmi-v82.wasm?url'
import { mountMaterialFlow } from './materialFlow'
import { watchMaterialFlow } from './materialFlowLive'
import { flowMode, flowRoute } from './materialFlowMode'
import FlowDiagram from './FlowDiagram'
import FlowDialog from './FlowDialog'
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
  const controls = useRef(null)
  const [status, setStatus] = useState(token ? 'connecting' : 'simulation')
  const [scene, setScene] = useState(null)
  const [offlinePart, showPart] = useState(null)
  const open = useCallback((x, y, label) => {
    if (controls.current) controls.current.tap(x, y)
    else showPart(label)
  }, [])
  const drag = useCallback((...args) => controls.current?.drag(...args), [])

  useEffect(() => {
    const controller = new AbortController()
    let unsubscribe
    function dispose() {
      controls.current?.dispose()
      controls.current = null
    }
    async function start() {
      const response = await fetch(panelUrl, { signal: controller.signal })
      if (!response.ok) throw new Error('HMI unavailable')
      const module = await WebAssembly.compile(await response.arrayBuffer())
      if (controller.signal.aborted) return
      const mount = snapshot => mountMaterialFlow(setScene, new WebAssembly.Instance(module).exports, snapshot)
      if (!token) {
        controls.current = mount()
        return
      }
      setStatus('connecting')
      unsubscribe = watchMaterialFlow({
        token,
        onFrame(snapshot) {
          try {
            if (controls.current) controls.current.applyFrame(snapshot)
            else controls.current = mount(snapshot)
            showPart(null)
            setStatus('live')
            return true
          } catch { return false }
        },
        onStatus(next) {
          dispose()
          setScene(null)
          setStatus(next)
        },
      })
    }
    function keyboard(event) {
      if (event.ctrlKey || event.altKey || event.metaKey || event.defaultPrevented) return
      if (event.key === 'Escape') showPart(null)
      if (event.target.closest?.('input, select, a, button, [data-cmd]') && event.key === 'Enter') return
      const code = /^\d$/.test(event.key) ? event.key.charCodeAt(0)
        : { Escape: 27, Backspace: 8, Delete: 46, Enter: 13 }[event.key]
      if (code && controls.current?.key(code)) event.preventDefault()
    }
    document.addEventListener('keydown', keyboard, { signal: controller.signal })
    start().catch(() => { if (!controller.signal.aborted) setStatus('failed') })
    return () => {
      controller.abort()
      unsubscribe?.()
      dispose()
    }
  }, [token])

  const offline = ['offline', 'unavailable', 'invalid'].includes(status)
  const dialog = scene?.dialog
  const dim = scene && scene.brightness < 1
  return <main lang="en" className="pa-material-flow" data-state={status}
    data-page={dialog?.page ?? 0} data-mask={scene?.diagram.outputMask}
    style={dim ? {filter: 'brightness(' + scene.brightness + ')'} : undefined}
    aria-label={'Material Flow · ' + (token ? 'Live · Read only' : 'Simulation')}>
    {messages[status] && !offline && <div className="pa-material-status" role="status">{messages[status]}</div>}
    {(offline || !messages[status]) && <div className="pa-material-stage" inert={dialog || offlinePart ? true : undefined}>
      {offline && <div className="pa-material-offline" role="status">
        <strong>OFFLINE</strong><span>{status === 'offline' ? 'Waiting for PLC readings' : messages[status]}</span>
      </div>}
      <div className="pa-material-art">
        {(offline || scene) && <FlowDiagram flow={scene?.diagram} open={open}/>}
      </div>
    </div>}
    {dialog && <FlowDialog dialog={dialog} onTap={open} onDrag={drag}/>}
    {offline && offlinePart && <div className="pa-offline-details" onClick={e=>{
      if (e.target === e.currentTarget) showPart(null)
    }}>
      <section role="dialog" aria-modal="true" aria-label={offlinePart}>
        <h2>{offlinePart}</h2>
        <p>PLC offline. Live readings will appear when the controller reconnects.</p>
        <button type="button" autoFocus onClick={()=>showPart(null)}>Done</button>
      </section>
    </div>}
  </main>
}
