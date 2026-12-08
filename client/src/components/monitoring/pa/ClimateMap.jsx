import { useEffect, useRef, useState } from 'react'
import { supabase } from '../../../lib/supabase'
import { useAuth } from '../../../context/useAuth'
import { clampMapCoordinate as clamp, createClimateMapLayoutStore, legacyMapPositionsKey,
  readLegacyMapPositions, watchClimateMapLayout } from './climateMapLayout.mjs'
import './climateMap.css'

const sharedLayoutStore = createClimateMapLayoutStore(supabase)

export default function ClimateMap({ zones, onOpen, layoutStore = sharedLayoutStore }) {
  const { profile } = useAuth()
  const canEdit = profile?.role === 'admin'
  const [layout, setLayout] = useState(null)
  const [draft, setDraft] = useState(null)
  const [saving, setSaving] = useState(false)
  const [loadError, setLoadError] = useState('')
  const [notice, setNotice] = useState('')
  const [showMap, setShowMap] = useState(() => typeof window === 'undefined' || !window.matchMedia('(max-width: 600px)').matches)
  const [legacyPositions] = useState(readLegacyMapPositions)
  const editing = canEdit && draft !== null
  const positions = (editing ? draft : null) ?? (layout?.revision === 0 ? legacyPositions : layout?.positions) ?? {}
  const draftRevision = useRef(null)
  const surface = useRef(null)
  const drag = useRef(null)
  useEffect(() => {
    const watcher = watchClimateMapLayout({ store: layoutStore,
      onLayout(next) {
        setLayout(current => current && current.revision > next.revision ? current : next)
        setLoadError('')
      },
      onError() { setLoadError('Could not load shared zone positions. Retrying…') },
    })
    return () => watcher.stop()
  }, [layoutStore])
  function startEditing() {
    if (!canEdit || !layout) return
    setShowMap(true)
    draftRevision.current = layout.revision
    setDraft({ ...positions })
    setNotice('')
  }
  function move(event) {
    if (!drag.current || saving || !canEdit) return
    const bounds = surface.current.getBoundingClientRect()
    const { id, offsetX, offsetY } = drag.current
    setDraft(current => ({ ...current, [id]: {
      x: clamp((event.clientX - bounds.left - offsetX) / bounds.width * 100),
      y: clamp((event.clientY - bounds.top - offsetY) / bounds.height * 100),
    } }))
  }
  async function save() {
    if (saving || !canEdit || !editing) return
    drag.current = null
    setSaving(true)
    setNotice('')
    try {
      const saved = await layoutStore.save(draft, draftRevision.current)
      setLayout(current => current && current.revision > saved.revision ? current : saved)
      setDraft(null)
      setLoadError('')
      setNotice('Positions saved for everyone.')
      try { localStorage.removeItem(legacyMapPositionsKey) } catch { /* Shared save already succeeded. */ }
    } catch (error) {
      setNotice(error.code === 'MAP_LAYOUT_CONFLICT'
        ? 'Positions changed on another computer. Cancel and move zones again.'
        : 'Could not save shared positions. Please try again.')
      if (error.code === 'MAP_LAYOUT_CONFLICT') {
        try {
          const latest = await layoutStore.read()
          setLayout(current => current && current.revision > latest.revision ? current : latest)
        } catch { /* Keep the draft; background refresh will retry. */ }
      }
    } finally { setSaving(false) }
  }
  return <section className="cl-map" aria-label="Plant climate map">
    <div className="cl-map-toolbar"><h2>Plant temperatures</h2>
      <div className="cl-map-actions">
        {!editing && <button type="button" aria-pressed={showMap} onClick={() => setShowMap(current => !current)}>{showMap ? 'Show zones' : 'Show map'}</button>}
        {canEdit && <>
        {editing && <button type="button" disabled={saving} onClick={() => {
          drag.current = null; setDraft(null); setNotice('')
        }}>Cancel</button>}
        <button type="button" disabled={!layout || saving} onClick={() => editing ? save() : startEditing()}>
          {saving ? 'Saving…' : editing ? 'Save positions' : 'Move zones'}</button>
        </>}
      </div>
    </div>
    <p>{editing ? 'Drag zones to their locations. Arrow keys adjust the selected marker.' : 'Select a temperature to control its zone.'}</p>
    {!layout && !loadError && <p role="status">Loading shared zone positions…</p>}
    {loadError && <p role="alert">{loadError}</p>}
    {canEdit && layout?.revision === 0 && Object.keys(legacyPositions).length > 0 && !editing
      && <p role="status">Your previous positions are ready. Use Move zones and Save positions to share them with everyone.</p>}
    {showMap && <p className="cl-map-scroll-hint">Swipe horizontally to see the full floor plan.</p>}
    <div hidden={!showMap} className="cl-map-scroll" role="region" aria-label="Scrollable plant floor plan" tabIndex={showMap ? 0 : -1}><div className="cl-map-surface" ref={surface}>
      <img src="/pa-climate/plant-layout.jpg" alt="Pennsylvania plant floor plan" draggable="false" />
      {zones.map((zone, index) => {
        const point = positions[zone.id] || { x: 18 + index % 4 * 21, y: 25 + Math.floor(index / 4) * 20 }
        const hasBoth = Number.isFinite(zone.temperatureF) && Number.isFinite(zone.secondTemperatureF)
        const label = hasBoth ? ((zone.temperatureF + zone.secondTemperatureF) / 2).toFixed(1) + ' °F' : '— °F'
        return <button key={zone.id} type="button" className={'cl-map-marker' + (editing ? ' is-moving' : '')}
          style={{ left: clamp(point.x) + '%', top: clamp(point.y) + '%' }}
          aria-label={zone.name + ', average ' + label + (editing ? ', move with arrow keys' : ', open controls')}
          onClick={() => { if (!editing) onOpen(zone.id) }}
          onPointerDown={event => {
            if (!editing || saving || !canEdit) return
            event.preventDefault()
            event.currentTarget.focus()
            const bounds = surface.current.getBoundingClientRect()
            drag.current = { id: zone.id, offsetX: event.clientX - bounds.left - bounds.width * point.x / 100,
              offsetY: event.clientY - bounds.top - bounds.height * point.y / 100 }
            event.currentTarget.setPointerCapture(event.pointerId)
          }} onPointerMove={move} onPointerUp={() => { drag.current = null }} onPointerCancel={() => { drag.current = null }}
          onKeyDown={event => {
            if (!editing || saving || !canEdit || !['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown'].includes(event.key)) return
            event.preventDefault()
            const step = event.shiftKey ? 2 : 0.5
            setDraft(current => ({ ...current, [zone.id]: {
              x: clamp(point.x + (event.key === 'ArrowRight' ? step : event.key === 'ArrowLeft' ? -step : 0)),
              y: clamp(point.y + (event.key === 'ArrowDown' ? step : event.key === 'ArrowUp' ? -step : 0)),
            } }))
          }}><span>{zone.name}</span><strong>{label}</strong>
          <small>{hasBoth ? 'Average · 2 sensors' : zone.connection === 'ONLINE' ? 'Two readings required' : zone.connection || 'NO DATA'}</small>
        </button>
      })}
    </div></div>
    {!showMap && <div className="cl-zone-list" aria-label="Climate zones">
      {zones.map(zone => {
        const hasBoth = Number.isFinite(zone.temperatureF) && Number.isFinite(zone.secondTemperatureF)
        const label = hasBoth ? ((zone.temperatureF + zone.secondTemperatureF) / 2).toFixed(1) + ' °F' : '— °F'
        return <button key={zone.id} type="button" className="cl-zone-list-item" onClick={() => onOpen(zone.id)}
          aria-label={zone.name + ', average ' + label + ', open controls'}>
          <span>{zone.name}</span><strong>{label}</strong>
          <small>{hasBoth ? 'Average · 2 sensors' : zone.connection || 'NO DATA'}</small>
        </button>
      })}
    </div>}
    {notice && <p role="status">{notice}</p>}
  </section>
}
