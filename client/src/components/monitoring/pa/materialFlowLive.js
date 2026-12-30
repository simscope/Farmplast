const staleMs = 3500

// The gateway reports sample age at the time it answers. Include the full
// round trip so that slow responses never extend a sample's lifetime.
export function watchMaterialFlow({ token, onFrame, onStatus, page = document, fetcher = fetch, now = () => performance.now() }) {
  if (!token) throw new Error('Sign in to view the PLC')
  let request, pollTimer, expiryTimer, lastFrameId, showing = false

  function reset(status) {
    clearTimeout(expiryTimer)
    showing = false
    onStatus(status)
  }

  async function poll() {
    const controller = new AbortController()
    request = controller
    const started = now()
    const timeout = setTimeout(() => controller.abort(), 2500)
    let interval = 2000
    try {
      const response = await fetcher('/api/pa-climate-msi?view=material-flow', {
        method: 'GET', cache: 'no-store', redirect: 'error', signal: controller.signal,
        headers: { Authorization: 'Bearer ' + token },
      })
      if (request !== controller || controller.signal.aborted) return
      if (response.status === 401 || response.status === 403) {
        interval = 30000
        return reset(response.status === 401 ? 'expired' : 'denied')
      }
      if (!response.ok) return reset('unavailable')
      const sample = await response.json()
      if (request !== controller || controller.signal.aborted) return
      if (sample?.online !== true || !Number.isFinite(sample.ageMs) || sample.ageMs < 0 ||
          typeof sample.frame !== 'string' || !sample.frame || sample.frame.length > 344) return reset('offline')
      const remaining = staleMs - sample.ageMs - (now() - started)
      if (remaining <= 0) return reset('offline')
      interval = 500
      // The first 12 bytes include the boot ID and sequence number. A second
      // read of one PLC sequence cannot restart its watchdog, even after expiry.
      const frameId = sample.frame.slice(0, 16)
      if (frameId === lastFrameId) return
      if (!onFrame(sample.frame)) return reset('invalid')
      lastFrameId = frameId
      showing = true
      clearTimeout(expiryTimer)
      expiryTimer = setTimeout(() => reset('offline'), remaining)
    } catch {
      if (request === controller && !showing) reset('unavailable')
    } finally {
      clearTimeout(timeout)
      if (request === controller) {
        request = null
        pollTimer = setTimeout(poll, Math.max(50, interval - (now() - started)))
      }
    }
  }

  function stop() {
    clearTimeout(pollTimer)
    clearTimeout(expiryTimer)
    request?.abort()
    request = null
    showing = false
    lastFrameId = null
  }
  function visibilityChanged() {
    stop()
    if (page.hidden) onStatus('paused')
    else void poll()
  }
  page.addEventListener('visibilitychange', visibilityChanged)
  visibilityChanged()
  return () => {
    stop()
    page.removeEventListener('visibilitychange', visibilityChanged)
  }
}
