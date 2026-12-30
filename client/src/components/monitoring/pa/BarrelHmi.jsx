import { useEffect, useRef, useState } from 'react'
import panelUrl from '../../../assets/pa-hmi-v82.wasm?url'
import { mountMaterialFlow } from './materialFlow'
import './barrelHmi.css'

export default function BarrelHmi() {
  const canvas = useRef(null)
  const [failed, setFailed] = useState(false)

  useEffect(() => {
    const controller = new AbortController()
    let detach
    async function start() {
      const response = await fetch(panelUrl, { signal: controller.signal })
      if (!response.ok) throw new Error('HMI unavailable')
      const { instance } = await WebAssembly.instantiate(await response.arrayBuffer())
      if (!controller.signal.aborted) detach = mountMaterialFlow(canvas.current, instance.exports)
    }
    start().catch(() => { if (!controller.signal.aborted) setFailed(true) })
    return () => {
      controller.abort()
      detach?.()
    }
  }, [])

  return <main lang="en" className="pa-material-flow" aria-label="Material Flow">
    {failed
      ? <p role="alert">Material Flow could not load. Refresh the page to try again.</p>
      : <canvas ref={canvas} width="1280" height="637" tabIndex={0} role="application"
          aria-label="Material Flow HMI v8.2 — Simulation" />}
  </main>
}
