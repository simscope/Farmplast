import { readFlowState, readDialog } from './hmiVectorData.js'

const storageKey = 'farmplast.pa.material-flow.v8.2.settings'

function settingsBuffer(panel) {
  return new Uint8Array(panel.memory.buffer, panel.settings(), panel.settingsSize())
}

function restoreSettings(panel) {
  try {
    const saved = sessionStorage.getItem(storageKey)
    if (!saved) return
    const bytes = Uint8Array.from(atob(saved), char => char.charCodeAt(0))
    if (bytes.length === panel.settingsSize()) settingsBuffer(panel).set(bytes)
  } catch { /* Storage may be unavailable in private browsing. */ }
}

// The native panel owns the state machine. React draws independent, scalable
// equipment and controls. No screen pixels cross this boundary.
export function mountMaterialFlow(publish, panel, firstFrame) {
  const live = firstFrame !== undefined
  if (!live) restoreSettings(panel)
  if (!(live ? panel.initLive() : panel.init())) throw new Error('HMI initialization failed')
  let revision = live ? 0 : panel.revision()
  let lastDiagram, diagram, disposed = false

  function update() {
    if (disposed) return
    const next = readFlowState(panel)
    const signature = JSON.stringify(next)
    if (signature !== lastDiagram) {
      diagram = next
      lastDiagram = signature
    }
    if (!live && revision !== panel.revision()) {
      revision = panel.revision()
      try {
        sessionStorage.setItem(storageKey, btoa(String.fromCharCode(...settingsBuffer(panel))))
      } catch { /* Continue with the in-memory settings for this visit. */ }
    }
    const dialog = panel.page() ? readDialog(panel) : null
    publish({ diagram, dialog, brightness: live ? 1 : 0.48 + panel.brightness() * 0.0052 })
  }

  function applyFrame(encoded) {
    const bytes = Uint8Array.from(atob(encoded), char => char.charCodeAt(0))
    if (!live || bytes.length !== panel.liveSize()) throw new Error('Unexpected R8 snapshot size')
    new Uint8Array(panel.memory.buffer, panel.liveBuffer(), bytes.length).set(bytes)
    if (panel.liveApply() !== 1) throw new Error('Invalid R8 snapshot')
    update()
  }

  if (live) applyFrame(firstFrame)
  else update()
  const timer = setInterval(() => {
    if (!document.hidden && panel.step()) update()
  }, 50)

  return {
    applyFrame,
    tap(x, y) {
      if (panel.target(x, y) < 0) return
      panel.press(x, y)
      panel.release(x, y)
      update()
    },
    drag(stage, x, y) {
      if (stage === 'start') panel.press(x, y)
      else if (stage === 'move') panel.drag(x, y)
      else if (stage === 'cancel') panel.release(-1, -1)
      else panel.release(x, y)
      update()
    },
    key(code) {
      if (!code || !panel.key(code)) return false
      update()
      return true
    },
    dispose() {
      disposed = true
      clearInterval(timer)
    },
  }
}
