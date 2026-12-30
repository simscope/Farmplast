import assert from 'node:assert/strict'
import test from 'node:test'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { MemoryRouter } from 'react-router-dom'
import { createServer } from 'vite'
import { displayArea, panelPoint } from '../src/components/monitoring/pa/materialFlow.js'

const route = '/monitoring/pa/barrels'
const render = (path, element) => renderToStaticMarkup(
  createElement(MemoryRouter, { initialEntries: [path] }, element),
)

test('letterboxed mouse and touch positions map into the visible firmware rows', () => {
  const desktop = { left: 208, top: 65, width: 1600, height: 637 }
  const phone = { left: 0, top: 65, width: 320, height: 710 }
  assert.deepEqual(panelPoint(desktop, displayArea(0), 668, 122), [300, 131])
  assert.ok(panelPoint(desktop, displayArea(0), 210, 120)[0] < 0)
  assert.deepEqual(panelPoint(phone, displayArea(0), 160, 420), [640, 392])
  assert.deepEqual(panelPoint(phone, displayArea(5), 160, 420), [640, 400])
  assert.deepEqual(panelPoint(phone, displayArea(11), 160, 420), [640, 400])
  assert.ok(panelPoint(phone, displayArea(0), 160, 95)[1] < 74)
})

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
    assert.match(link, />LIVE \/ SIMULATION</)
    assert.doesNotMatch(overview + shell, /Barrels \/ Mixers/)
  })

  await t.test('the interactive canvas has no surrounding button bars', async () => {
    const page = show()
    const screens = page.match(/<canvas\b[^>]*>/g) ?? []
    assert.equal(screens.length, 1)
    assert.match(screens[0], /width="1280"/)
    assert.match(screens[0], /height="637"/)
    assert.match(screens[0], /aria-label="[^"]*Material Flow/)
    assert.match(screens[0], /role="application"/)
    assert.match(page, /lang="en"/)
    assert.doesNotMatch(page, /<(?:button|a|input|select|header|footer|nav|article)\b|role="button"/)
    assert.doesNotMatch(page, /Barrels \/ Mixers|Monitoring only|Back to PA Overview|\p{Script=Cyrillic}/u)
  })

  await t.test('live mode waits for a matching authenticated session and then a fresh frame', () => {
    const user = { id: 'pa-operator' }
    const auth = { user, session: { user, access_token: 'fixture-secret' } }
    assert.doesNotMatch(show('', { loading: true }), /<canvas|Simulation/)
    assert.match(show('?mode=live'), /href="\/login"[^>]*>Sign in to view live PLC data/)
    assert.doesNotMatch(show('?mode=live', { ...auth, user: { id: 'changed' } }), /<canvas/)
    const waiting = show('?mode=live', auth)
    assert.match(waiting, /Connecting to the PLC/)
    assert.match(waiting, /<canvas[^>]*hidden=""/)
    assert.doesNotMatch(waiting, /Simulation|fixture-secret/)
    assert.match(show('?mode=simulation', auth), /Simulation/)
  })
})
