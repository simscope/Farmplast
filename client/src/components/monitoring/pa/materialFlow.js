const storageKey = 'farmplast.pa.material-flow.v8.2.settings'
const pageNames = [
  'Overview', 'Mixer', 'Recipe', 'Central tank', 'Pump', 'Machine', 'Silo', 'Valve',
  'Help', 'Number pad', 'Settings', 'Trends', 'Equipment', 'Events', 'Connection',
  'Diagnostics', 'P1 outputs',
]

// Keep the complete dialog including Save/Cancel. Service has its own navigation.
export function displayArea(page) {
  if (page === 0) return { top: 74, height: 637 }
  if (page < 11) return { top: 75, height: 650 }
  return { top: 0, height: 800 }
}

// object-fit: contain can add margins on either axis. Return coordinates on
// the original panel; clicks on the margins must never land on a control.
export function panelPoint(rect, area, clientX, clientY) {
  const scale = Math.min(rect.width / 1280, rect.height / area.height)
  const x = Math.floor((clientX - rect.left - (rect.width - 1280 * scale) / 2) / scale)
  const y = Math.floor((clientY - rect.top - (rect.height - area.height * scale) / 2) / scale)
  return [x, y + area.top]
}

function settingsBuffer(panel) {
  return new Uint8Array(panel.memory.buffer, panel.settings(), panel.settingsSize())
}

function restoreSettings(panel) {
  try {
    const saved = sessionStorage.getItem(storageKey)
    if (!saved) return
    const bytes = Uint8Array.from(atob(saved), char => char.charCodeAt(0))
    // The firmware also validates the record, its checksum and language at boot.
    if (bytes.length === panel.settingsSize()) settingsBuffer(panel).set(bytes)
  } catch { /* Storage may be unavailable in private browsing. */ }
}

export function mountMaterialFlow(canvas, panel) {
  restoreSettings(panel)
  const start = panel.init()
  const context = canvas.getContext('2d', { alpha: false })
  if (!start || !context) throw new Error('HMI initialization failed')
  const frame = new Uint16Array(panel.memory.buffer, start, 1280 * 800)
  let revision = panel.revision()
  let page, area, image, pointer = null

  function draw() {
    if (page !== panel.page()) {
      page = panel.page()
      area = displayArea(page)
      canvas.height = area.height
      image = context.createImageData(1280, area.height)
      canvas.dataset.page = String(page)
      const number = [1, 2, 4, 5, 6].includes(page) ? ' ' + (panel.unit() + 1) : ''
      canvas.setAttribute('aria-label', `Material Flow HMI v8.2 — Simulation — ${pageNames[page]}${number}`)
    }
    const dst = image.data
    // Match the original panel preview's 16-bit RGB565 conversion.
    for (let i = area.top * 1280, j = 0; j < dst.length; i++) {
      const pixel = frame[i]
      dst[j++] = (pixel >> 11) * 255 / 31
      dst[j++] = ((pixel >> 5) & 63) * 255 / 63
      dst[j++] = (pixel & 31) * 255 / 31
      dst[j++] = 255
    }
    context.putImageData(image, 0, 0)
    canvas.style.filter = 'brightness(' + (0.48 + panel.brightness() * 0.0052) + ')'
    if (revision !== panel.revision()) {
      revision = panel.revision()
      try {
        sessionStorage.setItem(storageKey, btoa(String.fromCharCode(...settingsBuffer(panel))))
      } catch { /* Continue with the in-memory settings for this visit. */ }
    }
  }

  draw()
  const events = new AbortController()
  const on = (name, handler) => canvas.addEventListener(name, handler, { signal: events.signal })
  const point = event => panelPoint(canvas.getBoundingClientRect(), area, event.clientX, event.clientY)

  on('pointerdown', event => {
    if (!event.isPrimary || event.button !== 0 || pointer !== null) return
    const [x, y] = point(event)
    if (panel.target(x, y) < 0) return
    pointer = event.pointerId
    canvas.setPointerCapture(pointer)
    if (panel.press(x, y)) draw()
  })
  on('pointermove', event => {
    const [x, y] = point(event)
    if (pointer === event.pointerId) {
      if (panel.drag(x, y)) draw()
    } else if (pointer === null) {
      canvas.style.cursor = panel.target(x, y) >= 0 ? 'pointer' : 'default'
    }
  })
  on('pointerup', event => {
    if (pointer !== event.pointerId) return
    pointer = null
    if (panel.release(...point(event))) draw()
  })
  on('lostpointercapture', event => {
    if (pointer !== event.pointerId) return
    pointer = null
    panel.release(-1, -1)
  })
  on('keydown', event => {
    if (event.ctrlKey || event.altKey || event.metaKey || pointer !== null) return
    const code = /^\d$/.test(event.key) ? event.key.charCodeAt(0)
      : { Escape: 27, Backspace: 8, Delete: 46, Enter: 13 }[event.key]
    if (code && panel.key(code)) {
      event.preventDefault()
      draw()
    }
  })
  // The paired V8.2 preview advances in 50 ms increments. Only dirty frames
  // require a canvas upload. Never run a background equipment simulation.
  const timer = setInterval(() => {
    if (!document.hidden && panel.step()) draw()
  }, 50)
  return () => {
    clearInterval(timer)
    events.abort()
  }
}
