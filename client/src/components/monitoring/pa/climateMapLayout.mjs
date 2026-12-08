export const legacyMapPositionsKey = 'farmplast.pa.climate.mapPositions.v1'
export const clampMapCoordinate = value => Math.max(7, Math.min(93, value))

export function sanitizeMapPositions(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return {}
  return Object.fromEntries(Object.entries(value)
    .filter(([id, point]) => /^[A-Za-z0-9_-]{1,64}$/.test(id)
      && Number.isFinite(point?.x) && Number.isFinite(point?.y))
    .slice(0, 128)
    .map(([id, point]) => [id, { x: clampMapCoordinate(point.x), y: clampMapCoordinate(point.y) }]))
}

export function readLegacyMapPositions() {
  try { return sanitizeMapPositions(JSON.parse(localStorage.getItem(legacyMapPositionsKey))) }
  catch { return {} }
}

export function createClimateMapLayoutStore(client) {
  function layout(data) {
    if (!data || !Number.isSafeInteger(data.revision) || data.revision < 0) {
      throw Error('Shared zone positions unavailable.')
    }
    return { positions: sanitizeMapPositions(data.positions), revision: data.revision }
  }
  return {
    async read() {
      const { data, error } = await client.from('pa_climate_map_layout')
        .select('positions,revision').eq('id', 'pa').single()
      if (error) throw error
      return layout(data)
    },
    async save(positions, revision) {
      const { data, error } = await client.from('pa_climate_map_layout')
        .update({ positions: sanitizeMapPositions(positions) })
        .eq('id', 'pa').eq('revision', revision).select('positions,revision').maybeSingle()
      if (error) throw error
      if (!data) {
        const conflict = Error('Positions changed on another computer. Cancel and move zones again.')
        conflict.code = 'MAP_LAYOUT_CONFLICT'
        throw conflict
      }
      return layout(data)
    },
  }
}

// Keep open viewers current without a realtime publication or overlapping reads.
export function watchClimateMapLayout({ store, onLayout, onError, window: win = window,
  document: doc = document, intervalMs = 15000 }) {
  let stopped = false, reading = false
  async function refresh() {
    if (stopped || reading || doc.visibilityState === 'hidden') return
    reading = true
    try {
      const next = await store.read()
      if (!stopped) onLayout(next)
    } catch (error) {
      if (!stopped) onError(error)
    } finally { reading = false }
  }
  const interval = win.setInterval(refresh, intervalMs)
  win.addEventListener('focus', refresh)
  doc.addEventListener('visibilitychange', refresh)
  void refresh()
  return {
    refresh,
    stop() {
      stopped = true
      win.clearInterval(interval)
      win.removeEventListener('focus', refresh)
      doc.removeEventListener('visibilitychange', refresh)
    },
  }
}
