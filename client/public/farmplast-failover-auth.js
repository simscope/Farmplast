/* Cached top-level primary page. Auth credentials travel only in an HTTPS POST body. */
(() => {
  const PRIMARY = 'https://farmplast.vercel.app'
  const MSI = 'https://msi.tail4626fb.ts.net:9447'
  const SENSITIVE = /^(?:access[_-]?token|refresh[_-]?token|id[_-]?token|token(?:_hash)?|authorization|api[_-]?key|jwt|code)$/i
  if (location.origin !== PRIMARY || window.parent !== window) return
  const current = new URL(location.href)
  const requested = current.pathname === '/farmplast-failover-auth.html' ? current.searchParams.get('return') || '/dashboard' : current.pathname + current.search
  const destination = new URL(MSI)
  try {
    const safe = new URL(requested, PRIMARY)
    if (safe.origin === PRIMARY && !requested.includes('\\') && !safe.pathname.startsWith('//') && safe.pathname !== '/farmplast-failover-auth.html') {
      destination.pathname = safe.pathname
      destination.search = safe.search
    }
  } catch { /* An invalid return route goes to the default MSI entry. */ }
  for (const key of [...destination.searchParams.keys()]) if (SENSITIVE.test(key)) destination.searchParams.delete(key)
  let session = null
  try { session = JSON.parse(localStorage.getItem('sb-eeobivvwjzakbweluwtm-auth-token') || 'null') } catch { /* No readable primary session. */ }
  if (typeof session?.access_token !== 'string' || !session.access_token || session.access_token.length > 16000 || typeof session?.refresh_token !== 'string' || !session.refresh_token || session.refresh_token.length > 16000) {
    location.replace(destination.href)
    return
  }
  const form = document.createElement('form')
  form.method = 'POST'
  form.action = MSI + '/__farmplast__/failover/accept'
  for (const [name, value] of Object.entries({access_token: session.access_token, refresh_token: session.refresh_token, return_path: destination.pathname + destination.search})) {
    const input = document.createElement('input')
    input.type = 'hidden'; input.name = name; input.value = value; form.appendChild(input)
  }
  document.body.appendChild(form)
  form.submit()
})()
