export const unavailableInstallState = Object.freeze({ installed: false, canPrompt: false, busy: false, outcome: null, error: false })

export function isStandalone(win) {
  return Boolean(win?.navigator?.standalone || win?.matchMedia?.('(display-mode: standalone), (display-mode: window-controls-overlay)').matches)
}

export function installPlatform(navigator = {}) {
  const userAgent = navigator.userAgent || ''
  const appleMobile = /iPad|iPhone|iPod/.test(userAgent)
    || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1)
  if (appleMobile) return 'ios'
  if (/Android/.test(userAgent)) return 'android'
  if (/Macintosh|Mac OS X/.test(userAgent)) return 'mac'
  return 'desktop'
}

// Capture the one-use browser event before auth initialization or lazy pages finish.
// No worker, cache, session access, or persistence is needed for installation.
export function createPwaInstallController(win) {
  let pendingPrompt = null
  let installedEvent = false
  let state = { ...unavailableInstallState, installed: isStandalone(win) }
  const listeners = new Set()
  const media = win.matchMedia?.('(display-mode: standalone), (display-mode: window-controls-overlay)')
  const update = patch => {
    state = { ...state, ...patch }
    listeners.forEach(listener => listener())
  }
  const beforeInstall = event => {
    if (state.installed || typeof event.prompt !== 'function') return
    event.preventDefault()
    pendingPrompt = event
    update({ canPrompt: true, outcome: null, error: false })
  }
  const installed = () => {
    installedEvent = true
    pendingPrompt = null
    update({ installed: true, canPrompt: false, busy: false, outcome: null, error: false })
  }
  const displayChanged = () => update({ installed: installedEvent || isStandalone(win) })
  win.addEventListener('beforeinstallprompt', beforeInstall)
  win.addEventListener('appinstalled', installed)
  media?.addEventListener?.('change', displayChanged)
  return {
    getSnapshot: () => state,
    subscribe(listener) { listeners.add(listener); return () => listeners.delete(listener) },
    async prompt() {
      if (!pendingPrompt || state.installed || state.busy) return null
      const event = pendingPrompt
      pendingPrompt = null
      update({ canPrompt: false, busy: true, outcome: null, error: false })
      try {
        // Call synchronously from the click handler to preserve user activation.
        const promptResult = await event.prompt()
        const choice = event.userChoice ? await event.userChoice : promptResult
        const outcome = choice?.outcome === 'accepted' ? 'accepted' : 'dismissed'
        if (!state.installed) update({ outcome })
        return outcome
      } catch {
        if (!state.installed) update({ error: true })
        return 'error'
      } finally { update({ busy: false }) }
    },
    stop() {
      pendingPrompt = null
      listeners.clear()
      win.removeEventListener('beforeinstallprompt', beforeInstall)
      win.removeEventListener('appinstalled', installed)
      media?.removeEventListener?.('change', displayChanged)
    },
  }
}

export const pwaInstallController = typeof window === 'undefined' ? null : createPwaInstallController(window)
