import test from 'node:test'
import assert from 'node:assert/strict'
import {
  createClimateMapLayoutStore, legacyMapPositionsKey, readLegacyMapPositions,
  sanitizeMapPositions, watchClimateMapLayout,
} from '../src/components/monitoring/pa/climateMapLayout.mjs'

const positions = { 'pa-zone-1': { x: 23.5, y: 81 }, 'pa-zone-9': { x: 7, y: 93 } }
const tick = () => new Promise(resolve => setImmediate(resolve))

function fakeClient(response) {
  const calls = []
  const query = Object.fromEntries(['from', 'select', 'eq', 'update'].map(method => [method,
    (...args) => { calls.push([method, ...args]); return query },
  ]))
  for (const method of ['single', 'maybeSingle']) query[method] = async () => {
    calls.push([method]); return response
  }
  return { calls, store: createClimateMapLayoutStore(query) }
}

function eventTarget() {
  const listeners = new Map()
  return {
    listeners,
    addEventListener(name, fn) {
      if (!listeners.has(name)) listeners.set(name, new Set())
      listeners.get(name).add(fn)
    },
    removeEventListener(name, fn) { listeners.get(name)?.delete(fn) },
    async fire(name) { await Promise.all([...(listeners.get(name) || [])].map(fn => fn())) },
  }
}

function fakeSurfaces() {
  const win = eventTarget(), doc = Object.assign(eventTarget(), { visibilityState: 'visible' })
  const intervals = new Map(), cleared = []
  win.setInterval = (fn, delay) => { intervals.set(1, { fn, delay }); return 1 }
  win.clearInterval = id => { cleared.push(id); intervals.delete(id) }
  return { win, doc, intervals, cleared }
}

function deferred() {
  let resolve, reject
  const promise = new Promise((yes, no) => { resolve = yes; reject = no })
  return { promise, resolve, reject }
}

test('reads one common PA layout, with server revision and dynamic zone IDs', async () => {
  const { store, calls } = fakeClient({ data: { positions, revision: 6 }, error: null })
  assert.deepEqual(await store.read(), { positions, revision: 6 })
  assert.deepEqual(calls, [
    ['from', 'pa_climate_map_layout'], ['select', 'positions,revision'], ['eq', 'id', 'pa'], ['single'],
  ])
})

test('save writes positions only, compares the editor revision, and returns server confirmation', async () => {
  const { store, calls } = fakeClient({ data: { positions, revision: 7 }, error: null })
  assert.deepEqual(await store.save(positions, 6), { positions, revision: 7 })
  assert.deepEqual(calls, [
    ['from', 'pa_climate_map_layout'], ['update', { positions }], ['eq', 'id', 'pa'],
    ['eq', 'revision', 6], ['select', 'positions,revision'], ['maybeSingle'],
  ])
})

test('stale save with no matching row reports a conflict instead of success', async () => {
  const { store } = fakeClient({ data: null, error: null })
  await assert.rejects(store.save(positions, 6), error => {
    assert.equal(error.code, 'MAP_LAYOUT_CONFLICT')
    assert.match(error.message, /changed on another computer/)
    return true
  })
})

test('database or transport errors propagate for both reading and saving', async () => {
  for (const error of [Object.assign(Error('permission denied'), { code: '42501' }), Error('offline')]) {
    const { store } = fakeClient({ data: null, error })
    await assert.rejects(store.read(), received => received === error)
    await assert.rejects(store.save(positions, 0), received => received === error)
  }
})

test('a response without a valid server revision cannot confirm a read or save', async () => {
  for (const revision of [undefined, null, -1, 1.5, '1', NaN, Infinity, Number.MAX_SAFE_INTEGER + 1]) {
    const { store } = fakeClient({ data: { positions, revision }, error: null })
    await assert.rejects(store.read(), /Shared zone positions unavailable/)
    await assert.rejects(store.save(positions, 0), /Shared zone positions unavailable/)
  }
  await assert.rejects(fakeClient({ data: null }).store.read(), /Shared zone positions unavailable/)
})

test('legacy coordinates keep finite points, clamp edges, reject invalid IDs and limit payload size', () => {
  const value = {
    'pa-zone-1': { x: -100, y: 101, ignored: 'old browser data' },
    'pa-zone-2': { x: 26.5, y: 70 },
    'bad.id': { x: 30, y: 30 },
    missing: { x: 20 }, text: { x: '20', y: 20 }, infinity: { x: Infinity, y: 20 },
    nan: { x: 20, y: NaN }, empty: null,
  }
  assert.deepEqual(sanitizeMapPositions(value), {
    'pa-zone-1': { x: 7, y: 93 }, 'pa-zone-2': { x: 26.5, y: 70 },
  })
  for (const bad of [null, undefined, [], 'positions', 10]) assert.deepEqual(sanitizeMapPositions(bad), {})
  assert.equal(Object.keys(sanitizeMapPositions(Object.fromEntries(Array.from({ length: 200 },
    (_, index) => ['zone-' + index, { x: 20, y: 30 }])))).length, 128)
})

test('legacy browser positions are only read and survive unavailable or malformed storage', () => {
  const original = Object.getOwnPropertyDescriptor(globalThis, 'localStorage')
  const reads = []
  try {
    Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: {
      getItem(key) { reads.push(key); return JSON.stringify(positions) },
    } })
    assert.deepEqual(readLegacyMapPositions(), positions)
    assert.deepEqual(reads, [legacyMapPositionsKey])
    globalThis.localStorage.getItem = () => '{malformed'
    assert.deepEqual(readLegacyMapPositions(), {})
    globalThis.localStorage.getItem = () => { throw Error('Storage denied') }
    assert.deepEqual(readLegacyMapPositions(), {})
  } finally {
    if (original) Object.defineProperty(globalThis, 'localStorage', original)
    else delete globalThis.localStorage
  }
})

test('watcher loads immediately and refreshes on poll, focus, and visibility restoration', async () => {
  const { win, doc, intervals, cleared } = fakeSurfaces()
  const layouts = [], errors = []
  let reads = 0
  const watcher = watchClimateMapLayout({
    store: { async read() { return { positions, revision: reads++ } } },
    onLayout: row => layouts.push(row), onError: error => errors.push(error), window: win, document: doc,
  })
  await tick()
  assert.equal(reads, 1)
  assert.equal(intervals.get(1).delay, 15000)
  await intervals.get(1).fn()
  await win.fire('focus')
  assert.equal(reads, 3)
  doc.visibilityState = 'hidden'
  await intervals.get(1).fn()
  await win.fire('focus')
  await doc.fire('visibilitychange')
  assert.equal(reads, 3)
  doc.visibilityState = 'visible'
  await doc.fire('visibilitychange')
  assert.equal(reads, 4)
  assert.deepEqual(layouts.map(row => row.revision), [0, 1, 2, 3])
  assert.deepEqual(errors, [])
  watcher.stop()
  await watcher.refresh()
  await win.fire('focus')
  await doc.fire('visibilitychange')
  assert.equal(reads, 4)
  assert.deepEqual(cleared, [1])
  assert.equal(intervals.size, 0)
  assert.equal(win.listeners.get('focus').size, 0)
  assert.equal(doc.listeners.get('visibilitychange').size, 0)
})

test('watcher serializes overlapping triggers and ignores a response after cleanup', async () => {
  const { win, doc, intervals } = fakeSurfaces()
  const pending = deferred(), layouts = []
  let reads = 0
  const watcher = watchClimateMapLayout({
    store: { read() { reads++; return pending.promise } },
    onLayout: row => layouts.push(row), onError: assert.fail, window: win, document: doc,
  })
  await intervals.get(1).fn()
  await win.fire('focus')
  await watcher.refresh()
  assert.equal(reads, 1)
  watcher.stop()
  pending.resolve({ positions, revision: 4 })
  await tick()
  assert.deepEqual(layouts, [])
})

test('watcher reports load failure, retries successfully, and suppresses late failure after cleanup', async () => {
  const { win, doc } = fakeSurfaces(), errors = [], layouts = [], pending = deferred()
  const offline = Error('Offline')
  let reads = 0
  const watcher = watchClimateMapLayout({
    store: { async read() {
      reads++
      if (reads === 1) throw offline
      if (reads === 2) return { positions, revision: 2 }
      return pending.promise
    } },
    onLayout: row => layouts.push(row), onError: error => errors.push(error), window: win, document: doc,
  })
  await tick()
  assert.deepEqual(errors, [offline])
  await watcher.refresh()
  assert.deepEqual(layouts, [{ positions, revision: 2 }])
  const lastRefresh = watcher.refresh()
  watcher.stop()
  pending.reject(Error('Late error'))
  await lastRefresh
  assert.deepEqual(errors, [offline])
})
