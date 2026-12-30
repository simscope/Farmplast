import assert from 'node:assert/strict'
import test from 'node:test'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { MemoryRouter } from 'react-router-dom'
import { createServer } from 'vite'
import { readFileSync } from 'node:fs'
import { readFlowState } from '../src/components/monitoring/pa/hmiVectorData.js'

const route = '/monitoring/pa/barrels'
const render = (path, element) => renderToStaticMarkup(
  createElement(MemoryRouter, { initialEntries: [path] }, element),
)

test('PA Material Flow uses the existing route and shows only the English HMI screen', async t => {
  const server = await createServer({
    server: { middlewareMode: true, watch: null, hmr: false },
    appType: 'custom',
    optimizeDeps: { noDiscovery: true, include: [] },
    // The shared PA section module also imports the climate client.
    define: {
      'import.meta.env.VITE_SUPABASE_URL': JSON.stringify('https://fixture.invalid'),
      'import.meta.env.VITE_SUPABASE_ANON_KEY': JSON.stringify('test-only'),
    },
  })
  t.after(() => server.close())
  const { AuthContext } = await server.ssrLoadModule('/src/context/authContextValue.js')
  const { default: Section } = await server.ssrLoadModule('/src/pages/MonitoringPASectionPage.jsx')
  const show = (search = '', auth = {}) => render(route + search, createElement(
    AuthContext.Provider, { value: auth }, createElement(Section, { section: 'barrels' }),
  ))

  await t.test('overview and breadcrumb agree on the section name', async () => {
    const { default: Overview } = await server.ssrLoadModule('/src/pages/MonitoringPAPage.jsx')
    const { default: AppShell } = await server.ssrLoadModule('/src/components/AppShell.jsx')
    const overview = render('/monitoring/pa', createElement(Overview))
    const link = overview.match(/<a\b[^>]*>[\s\S]*?<\/a>/g)?.find(tag => tag.includes(`href="${route}"`))
    assert.match(link ?? '', />Material Flow</)
    const shell = render(route, createElement(AuthContext.Provider, { value: {} }, createElement(AppShell)))
    assert.match(shell, /class="farmplast-breadcrumb"[\s\S]*?<strong>Material Flow<\/strong>/)
    assert.match(shell, />Simulation</)
    assert.match(shell, /aria-label="Material Flow mode"/)
    assert.match(shell, /href="[^"]+\?mode=live"[^>]*>Live</)
    assert.doesNotMatch(link, /4 silos|3 mixers/i)
    assert.match(link, />LIVE \/ SIMULATION</)
    assert.doesNotMatch(overview + shell, /Barrels \/ Mixers/)
  })

  await t.test('custom diagram is scalable, has all 39 working targets and no control strips', async () => {
    const { default: Diagram } = await server.ssrLoadModule('/src/components/monitoring/pa/FlowDiagram.jsx')
    const bytes = readFileSync(new URL('../src/assets/pa-hmi-v82.wasm', import.meta.url))
    const api = new WebAssembly.Instance(new WebAssembly.Module(bytes)).exports
    assert.ok(api.init())
    const svg = flow => renderToStaticMarkup(createElement(Diagram, { flow, open: () => {} }))
    const art = svg(readFlowState(api))
    assert.match(art, /<svg class="flow-diagram" viewBox="/)
    assert.doesNotMatch(art, /<canvas|<image\b|data:image|<header|<footer|<nav|\p{Script=Cyrillic}/u)
    const points = [...art.matchAll(/data-hmi="(\d+),(\d+)"/g)]
    assert.equal(points.length, 39)
    assert.equal(new Set(points.map(([,x,y])=>api.target(+x,+y))).size, 39)
    for(const [,x,y] of points) assert.ok(api.target(+x,+y)>=0)
    const disconnected = svg(null)
    assert.doesNotMatch(disconnected, /Enabled|Disabled|Running|[0-9] s<|[0-9]%|class="mf-spinning"/)
    const page = show()
    assert.match(page, /lang="en"/)
    assert.doesNotMatch(page, /<canvas|Barrels \/ Mixers|Monitoring only|Back to PA Overview|\p{Script=Cyrillic}/u)
  })

  await t.test('live mode waits for a matching authenticated session and then a fresh frame', () => {
    const user = { id: 'pa-operator' }
    const auth = { user, session: { user, access_token: 'fixture-secret' } }
    assert.doesNotMatch(show('', { loading: true }), /<canvas|Simulation/)
    assert.match(show('?mode=live'), /href="\/login"[^>]*>Sign in to view live PLC data/)
    assert.doesNotMatch(show('?mode=live', { ...auth, user: { id: 'changed' } }), /<canvas/)
    const waiting = show('?mode=live', auth)
    assert.match(waiting, /Connecting to the PLC/)
    assert.doesNotMatch(waiting, /flow-diagram|data-mask=|<canvas/)
    assert.doesNotMatch(waiting, /Simulation|fixture-secret/)
    assert.match(show('?mode=simulation', auth), /Simulation/)
  })
})
