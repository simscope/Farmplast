import { useEffect, useState } from 'react'
import { useAuth } from '../context/useAuth'
import { supabase } from '../lib/supabase'
import { createEmbeddedSacsHandoff, getSacsLoginUrl } from '../utils/sacsEmbed.mjs'
import './safety.css'

const adminUrl = import.meta.env.VITE_SACS_ADMIN_URL

function SafetySession() {
  const [attempt, setAttempt] = useState(0)
  const [view, setView] = useState({ status: 'loading', src: null })
  let loginUrl
  try { loginUrl = getSacsLoginUrl(adminUrl, window.location.origin) } catch { /* Show the unavailable state. */ }

  useEffect(() => {
    let active = true
    const controller = new AbortController()
    const timeout = setTimeout(() => controller.abort(), 20000)
    createEmbeddedSacsHandoff({ adminUrl, origin: window.location.origin, client: supabase, signal: controller.signal })
      .then(src => { if (active) setView({ status: 'ready', src }) })
      .catch(error => {
        if (active) setView({ status: [401, 403].includes(error.status) ? 'denied' : 'error', src: null })
      })
      .finally(() => clearTimeout(timeout))
    return () => { active = false; clearTimeout(timeout); controller.abort() }
  }, [attempt])

  function retry() {
    setView({ status: 'loading', src: null })
    setAttempt(value => value + 1)
  }

  return <section className="farmplast-safety-page" aria-label="Safety">
    {view.src ? <iframe className="farmplast-safety-frame" src={view.src} title="SACS Safety" referrerPolicy="no-referrer" />
      : <div className="farmplast-safety-state">
        <h1>Safety</h1>
        {view.status === 'loading' ? <p role="status">Opening SACS…</p>
          : <>
            <p role="alert">{view.status === 'denied' ? 'Safety access is unavailable for this account.' : 'Unable to open Safety. Please try again.'}</p>
            <div className="farmplast-safety-actions">
              <button type="button" onClick={retry}>Try again</button>
              {view.status !== 'denied' && loginUrl && <button type="button" onClick={() => setView({ status: 'ready', src: loginUrl })}>Sign in to SACS</button>}
            </div>
          </>}
      </div>}
  </section>
}

export default function SafetyPage() {
  const { user } = useAuth()
  return user ? <SafetySession key={user.id} /> : null
}
