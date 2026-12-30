import { useEffect, useRef, useState } from 'react'
import panelUrl from '../../../assets/pa-hmi-v82.wasm?url'
import { materialFlowReadings, paintMaterialFlow } from './materialFlow'
import './barrelHmi.css'

async function loadPanel() {
  const response = await fetch(panelUrl)
  if (!response.ok) throw new Error('HMI unavailable')
  const { instance } = await WebAssembly.instantiate(await response.arrayBuffer())
  return instance.exports
}

export default function BarrelHmi({ plant }) {
  const canvas = useRef(null)
  const panel = useRef(null)
  const [failed, setFailed] = useState(false)
  const { values, description } = materialFlowReadings(plant)

  useEffect(() => {
    let current = true
    panel.current ??= loadPanel()
    panel.current.then(renderer => {
      if (current && canvas.current) paintMaterialFlow(canvas.current, renderer, values)
    }).catch(() => { if (current) setFailed(true) })
    return () => { current = false }
  }, [values])

  return <main lang="en" className="pa-material-flow" aria-label="Material Flow">
    {failed
      ? <p role="alert">Material Flow could not load. Refresh the page to try again.</p>
      : <canvas ref={canvas} width="1280" height="637" role="img" aria-label={description} />}
  </main>
}
