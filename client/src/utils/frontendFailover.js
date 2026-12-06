export const PRIMARY_FRONTEND_ORIGIN = 'https://farmplast.vercel.app'
export const MSI_FRONTEND_ORIGIN = 'https://msi.tail4626fb.ts.net:9447'
export const CLOUD_SUPABASE_URL = 'https://eeobivvwjzakbweluwtm.supabase.co'
export const SESSION_HANDOFF_PATH = '/farmplast-failover-auth.html'
const sensitiveParameter = /^(?:access[_-]?token|refresh[_-]?token|id[_-]?token|token(?:_hash)?|authorization|api[_-]?key|jwt|code)$/i

export function frontendFailoverUrl(value) {
  const source = new URL(value)
  if (source.origin !== PRIMARY_FRONTEND_ORIGIN) return null
  const destination = new URL(MSI_FRONTEND_ORIGIN)
  destination.pathname = source.pathname
  destination.search = source.search
  for (const key of [...destination.searchParams.keys()]) if (sensitiveParameter.test(key)) destination.searchParams.delete(key)
  return destination.href
}

export function validPrimaryVersion(response, value) {
  return Boolean(response.ok && value?.schema === 1 && value.repository === 'simscope/Farmplast' && /^[0-9a-f]{40}$/.test(value.applicationCommit || ''))
}

export function frontendHandoffUrl(value) {
  const destination = frontendFailoverUrl(value)
  if (!destination) return null
  const safe = new URL(destination), handoff = new URL(SESSION_HANDOFF_PATH, PRIMARY_FRONTEND_ORIGIN)
  handoff.searchParams.set('return', safe.pathname + safe.search)
  return handoff.href
}

export function startFrontendHealthWatcher({window: win = window, fetcher = win.fetch.bind(win), intervalMs = 15000, timeoutMs = 5000, navigate = value => win.location.assign(value)} = {}) {
  if (win.location.origin !== PRIMARY_FRONTEND_ORIGIN) return () => {}
  let failures = 0, stopped = false, checking = false
  const controller = new AbortController()
  const check = async () => {
    if (stopped || checking || win.document.visibilityState === 'hidden') return
    checking = true
    try {
      const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(timeoutMs)])
      const response = await fetcher('/version.json', {cache: 'no-store', redirect: 'error', signal})
      if (!validPrimaryVersion(response, await response.json())) throw Error('Primary frontend unavailable')
      failures = 0
    } catch {
      if (!stopped && ++failures >= 3) {
        const destination = frontendHandoffUrl(win.location.href)
        if (destination) { stopped = true; navigate(destination) }
      }
    } finally { checking = false }
  }
  const timer = win.setInterval(check, intervalMs)
  win.document.addEventListener('visibilitychange', check)
  void check()
  return () => { stopped = true; controller.abort(); win.clearInterval(timer); win.document.removeEventListener('visibilitychange', check) }
}

export async function restorePrimaryFrontendSession({supabase, window: win = window, fetcher = win.fetch.bind(win), timeoutMs = 8000} = {}) {
  if (win.location.origin !== MSI_FRONTEND_ORIGIN || !supabase?.auth) return false
  let timer
  const expiresAt = Date.now() + timeoutMs
  const bounded = promise => Promise.race([promise, new Promise((_, reject) => { timer = win.setTimeout(() => reject(Error('Session recovery timed out')), Math.max(0, expiresAt - Date.now())) })]).finally(() => win.clearTimeout(timer))
  try {
    const response = await bounded(fetcher('/__farmplast__/failover/session', {credentials: 'same-origin', cache: 'no-store', headers: {Accept: 'application/json'}, signal: AbortSignal.timeout(timeoutMs)}))
    if (!response.ok || response.status === 204) return false
    const {session} = await bounded(response.json())
    if (!session || typeof session.access_token !== 'string' || !session.access_token || session.access_token.length > 16000 || typeof session.refresh_token !== 'string' || !session.refresh_token || session.refresh_token.length > 16000) return false
    // Verify against the configured cloud Auth before persisting any received session.
    const verified = await bounded(supabase.auth.getUser(session.access_token))
    if (verified.error || !verified.data?.user?.id) return false
    const restored = await bounded(supabase.auth.setSession({access_token: session.access_token, refresh_token: session.refresh_token}))
    return !restored.error && restored.data?.user?.id === verified.data.user.id
  } catch { return false }
  finally { win.clearTimeout(timer) }
}

export async function initializeFrontendFailover({supabase, window: win = window, enabled = import.meta.env?.VITE_MSI_FRONTEND_FAILOVER_ENABLED === '1', supabaseUrl = import.meta.env?.VITE_SUPABASE_URL, releaseCommit = import.meta.env?.VITE_FARMPLAST_RELEASE_COMMIT} = {}) {
  if (!enabled || supabaseUrl?.replace(/\/$/, '') !== CLOUD_SUPABASE_URL) return () => {}
  if (win.location.origin === MSI_FRONTEND_ORIGIN) {
    await restorePrimaryFrontendSession({supabase, window: win})
    return () => {}
  }
  if (win.location.origin !== PRIMARY_FRONTEND_ORIGIN) return () => {}
  // This registration only changes frontend delivery. It never selects a database.
  if ('serviceWorker' in win.navigator && /^[0-9a-f]{40}$/.test(releaseCommit || '')) void win.navigator.serviceWorker.register('/farmplast-failover-sw.js?v=' + releaseCommit, {scope: '/', updateViaCache: 'none'}).catch(() => {})
  return startFrontendHealthWatcher({window: win})
}
