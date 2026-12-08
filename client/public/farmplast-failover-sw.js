/* Frontend delivery only: fixed MSI CloudWeb origin, never the standby database. */
const PRIMARY = 'https://farmplast.vercel.app'
const MSI = 'https://msi.tail4626fb.ts.net:9447'
const VERSION = new URL(self.location.href).searchParams.get('v')
const CACHE = 'farmplast-frontend-session-' + (/^[0-9a-f]{40}$/.test(VERSION || '') ? VERSION : 'v1')
const BRIDGE = ['/farmplast-failover-auth.html', '/farmplast-failover-auth.js']
const SENSITIVE = /^(?:access[_-]?token|refresh[_-]?token|id[_-]?token|token(?:_hash)?|authorization|api[_-]?key|jwt|code)$/i

self.addEventListener('install', event => {
  if (self.location.origin !== PRIMARY) return
  event.waitUntil(caches.open(CACHE).then(cache => cache.addAll(BRIDGE)).then(() => self.skipWaiting()))
})
self.addEventListener('activate', event => {
  if (self.location.origin !== PRIMARY) return
  event.waitUntil(Promise.all([caches.keys().then(keys => Promise.all(keys.filter(key => key.startsWith('farmplast-frontend-session-') && key !== CACHE).map(key => caches.delete(key)))), self.clients.claim()]))
})
self.addEventListener('fetch', event => {
  const url = new URL(event.request.url)
  if (self.location.origin !== PRIMARY || url.origin !== PRIMARY || event.request.method !== 'GET') return
  if (BRIDGE.includes(url.pathname)) {
    event.respondWith(caches.open(CACHE).then(async cache => (await cache.match(url.pathname)) || fetch(event.request)))
    return
  }
  if (event.request.mode !== 'navigate') return
  event.respondWith((async () => {
    const controller = new AbortController(), timer = setTimeout(() => controller.abort(), 5000)
    try {
      const response = await fetch(event.request, {signal: controller.signal})
      if (response.status < 500 && ![402, 404, 408, 410, 429].includes(response.status)) return response
    } catch { /* An installed worker can serve a redirect even when Vercel cannot. */ }
    finally { clearTimeout(timer) }
    // Keep the primary origin for this cached top-level page, so it can read
    // its own unpartitioned session and send it only in a native HTTPS POST.
    const cached = await (await caches.open(CACHE)).match('/farmplast-failover-auth.html')
    if (cached) return cached
    const destination = new URL(MSI)
    destination.pathname = url.pathname
    destination.search = url.search
    for (const key of [...destination.searchParams.keys()]) if (SENSITIVE.test(key)) destination.searchParams.delete(key)
    return Response.redirect(destination.href, 302)
  })())
})
