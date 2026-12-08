import { useEffect, useId, useRef, useState, useSyncExternalStore } from 'react'
import { Download, Share2, X } from 'lucide-react'
import { installPlatform, pwaInstallController, unavailableInstallState } from '../utils/pwaInstall.mjs'
import './PwaInstall.css'

const noSubscription = () => () => {}
const serverSnapshot = () => unavailableInstallState

export default function PwaInstall({ controller = pwaInstallController }) {
  const state = useSyncExternalStore(controller?.subscribe || noSubscription,
    controller?.getSnapshot || serverSnapshot, serverSnapshot)
  const [guideOpen, setGuideOpen] = useState(false)
  const dialog = useRef(null)
  const titleId = useId()
  const platform = installPlatform(typeof navigator === 'undefined' ? {} : navigator)
  useEffect(() => {
    if (guideOpen && !state.installed) dialog.current?.showModal()
    else dialog.current?.close()
  }, [guideOpen, state.installed])
  if (state.installed) return null

  async function install() {
    if (state.canPrompt) {
      const result = await controller.prompt()
      if (result === 'error') setGuideOpen(true)
    } else setGuideOpen(true)
  }

  return <>
    <button type="button" className="fpi-button" onClick={install} disabled={state.busy}
      aria-label="Install Farmplast app" title="Install Farmplast app">
      <Download size={16} aria-hidden="true" />
      <span>{state.busy ? 'Opening…' : 'Install app'}</span>
    </button>
    <dialog className="fpi-dialog" ref={dialog} aria-labelledby={titleId} onClose={() => setGuideOpen(false)}
      onClick={event => { if (event.target === event.currentTarget) dialog.current.close() }}>
      <div className="fpi-heading"><div><p>FARMPLAST</p><h2 id={titleId}>Install Farmplast</h2></div>
        <button type="button" aria-label="Close installation guide" onClick={() => dialog.current.close()}><X size={20} /></button>
      </div>
      <p className="fpi-intro">Open Farmplast from your home screen or desktop in its own app window.</p>
      {state.error && <p className="fpi-notice" role="status">The browser could not open installation. Use its menu below.</p>}
      {state.outcome === 'accepted' && <p className="fpi-notice" role="status">Follow your browser’s remaining installation steps.</p>}
      {platform === 'ios' ? <ol>
        <li>Open this site in <strong>Safari</strong>.</li>
        <li>Tap the page menu, then <strong>Share</strong> <Share2 size={16} aria-hidden="true" />. In some Safari layouts, Share is already in the toolbar.</li>
        <li>Choose <strong>Add to Home Screen</strong>. If it is missing, find it under <strong>Edit Actions</strong>.</li>
        <li>Keep <strong>Open as Web App</strong> on if shown, then tap <strong>Add</strong>.</li>
      </ol> : platform === 'android' ? <ol>
        <li>Open this site in <strong>Chrome</strong> or another browser that supports web apps.</li>
        <li>Open the browser menu and choose <strong>Install app</strong> or <strong>Add to Home screen</strong>.</li>
        <li>Confirm installation in the browser.</li>
      </ol> : <ol>
        <li>In <strong>Chrome</strong> or <strong>Edge</strong>, use the install icon in the address bar, or open the browser menu and find <strong>Install Farmplast</strong> / <strong>Install this site as an app</strong>.</li>
        {platform === 'mac' && <li>In recent <strong>Safari</strong> versions, choose <strong>File → Add to Dock</strong>.</li>}
        <li>Confirm in your browser, then launch Farmplast from your apps.</li>
      </ol>}
      <p className="fpi-footnote">Installation options depend on your browser. Internet access is required for live data.</p>
      <button type="button" className="fpi-done" onClick={() => dialog.current.close()}>Got it</button>
    </dialog>
  </>
}
