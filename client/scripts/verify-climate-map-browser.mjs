// Two isolated browsers share a synthetic backend. No production traffic.
import assert from 'node:assert/strict'
import {createRequire} from 'node:module'
import {fileURLToPath, pathToFileURL} from 'node:url'

const client = fileURLToPath(new URL('../', import.meta.url))
const require = createRequire(client + '/package.json')
const runtime = createRequire('C:/Users/Owner/.cache/codex-runtimes/codex-primary-runtime/dependencies/node/package.json')
const {chromium} = runtime('playwright')
const {createServer} = await import(pathToFileURL(require.resolve('vite')).href)
const origin = 'http://127.0.0.1:4229'
process.env.VITE_SUPABASE_URL = origin
process.env.VITE_SUPABASE_ANON_KEY = 'synthetic-public-key'
const server = await createServer({root: client, server: {host: '127.0.0.1', port: 4229, strictPort: true}})
await server.listen()
const browser = await chromium.launch({headless: true, channel: 'msedge'})
const contexts = [], errors = [], unexpected = [], stories = []
const legacyKey = 'farmplast.pa.climate.mapPositions.v1'
const state = {
  layout: {positions: {'pa-zone-1': {x: 20, y: 30}}, revision: 1},
  saves: [], reads: [], failedReads: new Set(), failedSaves: new Set(), heldReads: new Map(),
}

async function open(clientId, {viewer = false, legacy} = {}) {
  const context = await browser.newContext({viewport: {width: 1280, height: 900}, serviceWorkers: 'block'})
  contexts.push(context)
  if (legacy) await context.addInitScript(({key, positions}) => localStorage.setItem(key, JSON.stringify(positions)), {key: legacyKey, positions: legacy})
  await context.routeWebSocket('**/*', socket => socket.url().startsWith('ws://127.0.0.1:4229/') ? socket.connectToServer() : socket.close())
  await context.route('**/*', async route => {
    const req = route.request(), url = new URL(req.url())
    if (url.origin !== origin) { unexpected.push(url.href); return route.abort() }
    if (url.pathname !== '/__synthetic__/climate-map') return route.continue()
    const id = url.searchParams.get('client')
    const respond = (status, value) => route.fulfill({status, contentType: 'application/json', headers: {'Cache-Control': 'no-store'}, body: JSON.stringify(value)})
    if (req.method() === 'GET') {
      state.reads.push(id)
      if (state.heldReads.has(id)) await state.heldReads.get(id).promise
      if (state.failedReads.has(id)) return respond(503, {error: 'Synthetic read outage'})
      return respond(200, state.layout)
    }
    assert.equal(req.method(), 'PATCH')
    const payload = req.postDataJSON()
    state.saves.push({id, ...payload})
    if (state.failedSaves.has(id)) return respond(503, {error: 'Synthetic save outage'})
    if (payload.revision !== state.layout.revision) return respond(409, {code: 'MAP_LAYOUT_CONFLICT', error: 'Synthetic stale revision'})
    state.layout = {positions: structuredClone(payload.positions), revision: payload.revision + 1}
    return respond(200, state.layout)
  })
  const page = await context.newPage()
  page.setDefaultTimeout(15000)
  page.on('pageerror', error => errors.push(error.message))
  await page.goto(origin + '/tests/fixtures/climate-map.html?client=' + clientId + (viewer ? '&viewer=1' : ''))
  return page
}
const marker = page => page.locator('.cl-map-marker').first()
const move = page => page.getByRole('button', {name: 'Move zones', exact: true})
const save = page => page.getByRole('button', {name: 'Save positions', exact: true})
const cancel = page => page.getByRole('button', {name: 'Cancel', exact: true})
async function at(page, x, y) {
  await page.waitForFunction(([x, y]) => {
    const point = document.querySelector('.cl-map-marker')
    return point && Math.abs(parseFloat(point.style.left) - x) < .001 && Math.abs(parseFloat(point.style.top) - y) < .001
  }, [x, y])
}
async function focus(page) { await page.evaluate(() => window.dispatchEvent(new Event('focus'))) }
async function nudge(page, key = 'ArrowRight') { await marker(page).focus(); await marker(page).press(key) }
async function status(page, text) { await page.locator('[role="status"],[role="alert"]').filter({hasText: text}).waitFor() }

try {
  const admin = await open('admin'), viewer = await open('viewer', {viewer: true})
  await Promise.all([at(admin, 20, 30), at(viewer, 20, 30)])
  assert.equal(await move(viewer).count(), 0)
  await marker(viewer).click()
  assert.equal(await viewer.getByLabel('Selected zone').textContent(), 'pa-zone-1')
  await move(admin).click(); await nudge(admin); await at(admin, 20.5, 30)
  await save(admin).click(); await status(admin, 'Positions saved for everyone.')
  assert.equal(state.layout.revision, 2)
  await focus(viewer); await at(viewer, 20.5, 30)
  stories.push('Saving in one browser is visible in an independent public viewer; viewers cannot edit.')

  await viewer.clock.install()
  state.layout = {positions: {'pa-zone-1': {x: 22, y: 32}}, revision: 3}
  await viewer.clock.fastForward(16000); await at(viewer, 22, 32)
  stories.push('Already-open viewers refresh the shared layout on the polling interval.')

  await focus(admin); await at(admin, 22, 32)
  const otherAdmin = await open('other-admin')
  await at(otherAdmin, 22, 32)
  await move(admin).click(); await nudge(admin); await at(admin, 22.5, 32)
  await move(otherAdmin).click(); await nudge(otherAdmin, 'ArrowDown'); await save(otherAdmin).click()
  await status(otherAdmin, 'Positions saved for everyone.')
  await focus(admin)
  await admin.waitForFunction(() => window.climateMapFixture.reads >= 3)
  await save(admin).click(); await status(admin, 'Positions changed on another computer.')
  await at(admin, 22.5, 32)
  assert.equal(state.layout.positions['pa-zone-1'].x, 22)
  assert.equal(state.layout.positions['pa-zone-1'].y, 32.5)
  await cancel(admin).click(); await at(admin, 22, 32.5)
  await move(admin).click(); await save(admin).click(); await status(admin, 'Positions saved for everyone.')
  stories.push('Stale edits cannot overwrite another editor; the draft survives, Cancel restores the latest layout, and editing can resume immediately.')

  state.failedSaves.add('admin')
  await move(admin).click(); await nudge(admin); await save(admin).click()
  await status(admin, 'Could not save shared positions.')
  await at(admin, 22.5, 32.5)
  assert.equal(await save(admin).isEnabled(), true)
  state.failedSaves.delete('admin')
  await save(admin).click(); await status(admin, 'Positions saved for everyone.')
  await focus(viewer); await at(viewer, 22.5, 32.5)
  stories.push('A failed save retains the editable draft and succeeds after recovery.')

  let releaseRead
  state.heldReads.set('loading', {promise: new Promise(resolve => {releaseRead = resolve})})
  const loading = await open('loading')
  await move(loading).waitFor()
  assert.equal(await move(loading).isDisabled(), true)
  await status(loading, 'Loading shared zone positions')
  assert.equal(await loading.locator('.cl-map-marker').count(), 2)
  await marker(loading).click()
  assert.equal(await loading.getByLabel('Selected zone').textContent(), 'pa-zone-1')
  releaseRead(); state.heldReads.delete('loading')
  await at(loading, 22.5, 32.5)
  assert.equal(await move(loading).isEnabled(), true)
  state.failedReads.add('read-failure')
  const broken = await open('read-failure')
  await status(broken, 'Could not load shared zone positions.')
  assert.equal(await move(broken).isDisabled(), true)
  assert.equal(await broken.locator('.cl-map-marker').count(), 2)
  state.failedReads.delete('read-failure'); await focus(broken); await at(broken, 22.5, 32.5)
  stories.push('Loading and failed initial reads prevent layout edits while keeping zone controls accessible; recovery never publishes defaults.')

  // Use new clients after resetting the synthetic server to its never-saved state.
  state.layout = {positions: {}, revision: 0}
  const oldPositions = {'pa-zone-1': {x: 45, y: 50}, 'pa-zone-2': {x: 65, y: 60}}
  const legacy = await open('legacy', {legacy: oldPositions})
  await at(legacy, 45, 50)
  const cleanViewer = await open('clean-viewer', {viewer: true})
  await at(cleanViewer, 18, 25)
  const savesBefore = state.saves.length
  await move(legacy).click(); await save(legacy).click(); await status(legacy, 'Positions saved for everyone.')
  assert.equal(state.saves.length, savesBefore + 1)
  assert.deepEqual(state.layout.positions, oldPositions)
  await focus(cleanViewer); await at(cleanViewer, 45, 50)
  const staleLegacy = await open('stale-legacy', {legacy: {'pa-zone-1': {x: 80, y: 80}}})
  await at(staleLegacy, 45, 50)
  stories.push('Existing local layouts can be explicitly shared once; stale browser data never overrides saved shared positions.')

  await move(staleLegacy).click()
  const bounds = await staleLegacy.locator('.cl-map-surface').boundingBox()
  const hit = await marker(staleLegacy).boundingBox()
  await staleLegacy.mouse.move(hit.x + hit.width / 2, hit.y + hit.height / 2)
  await staleLegacy.mouse.down()
  await staleLegacy.mouse.move(hit.x + hit.width / 2 + bounds.width * .04, hit.y + hit.height / 2 + bounds.height * .03, {steps: 4})
  await staleLegacy.mouse.up()
  await staleLegacy.waitForFunction(() => {
    const marker = document.querySelector('.cl-map-marker')
    return Math.abs(parseFloat(marker.style.left) - 49) < .05 && Math.abs(parseFloat(marker.style.top) - 53) < .05
  })
  await save(staleLegacy).click(); await status(staleLegacy, 'Positions saved for everyone.')
  const dragged = state.layout.positions['pa-zone-1']
  await focus(cleanViewer); await at(cleanViewer, dragged.x, dragged.y)
  stories.push('Pointer dragging saves percentage coordinates that appear at the same map location for other viewers.')

  assert.deepEqual(unexpected, [])
  assert.deepEqual(errors, [])
  console.log(JSON.stringify({status: 'passed', stories, saves: state.saves.length, independentClients: contexts.length, unexpectedRequests: unexpected, browserErrors: errors}, null, 2))
} finally {
  await Promise.all(contexts.map(context => context.close()))
  await browser.close()
  await server.close()
}
