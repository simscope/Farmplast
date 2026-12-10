import test from 'node:test'
import assert from 'node:assert/strict'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { MemoryRouter } from 'react-router-dom'
import { createServer } from 'vite'
import { createEmbeddedSacsHandoff, getSacsLoginUrl, SacsOpenError } from '../src/utils/sacsEmbed.mjs'

const origin = 'https://msi.test:10000'
const adminUrl = `${origin}/sacs/`
const code = 'a'.repeat(64)
const target = `${origin}/auth/farmplast?code=${code}`
const session = { access_token: 'fixture-bearer-token', refresh_token: 'fixture-refresh-token' }

function deferred() {
  let resolve
  const promise = new Promise(done => { resolve = done })
  return { promise, resolve }
}

function fixture(settings = {}) {
  const { status = 200, sessionResult = { data: { session } } } = settings
  const destination = Object.hasOwn(settings, 'destination') ? settings.destination : target
  const calls = []
  return {
    calls,
    options: {
      origin, adminUrl,
      client: { auth: { getSession: async () => sessionResult } },
      fetchImpl: async (url, options) => {
        calls.push({ url, options })
        return { ok: status >= 200 && status < 300, status, json: async () => ({ url: destination }) }
      },
    },
  }
}

test('embedded SACS sends only the Farmplast bearer to its own API and returns an opaque handoff', async () => {
  const f = fixture()
  const controller = new AbortController()
  const result = await createEmbeddedSacsHandoff({ ...f.options, signal: controller.signal })
  assert.equal(result, target)
  assert.equal(f.calls.length, 1)
  assert.equal(f.calls[0].url, '/api/sacs-sso')
  assert.deepEqual(f.calls[0].options, {
    method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${session.access_token}` },
    body: '{}', cache: 'no-store', signal: controller.signal,
  })
  assert.deepEqual([...new URL(result).searchParams.keys()], ['code'])
  assert.ok(!result.includes(session.access_token))
  assert.ok(!result.includes(session.refresh_token))
})

test('the embedded sign-in page is restricted to the same HTTPS SACS mount', () => {
  assert.equal(getSacsLoginUrl(adminUrl, origin), `${origin}/sacs/login`)
  assert.equal(getSacsLoginUrl(`${origin}/sacs`, origin), `${origin}/sacs/login`)
  for (const base of [
    'https://other.test/sacs/', 'http://msi.test:10000/sacs/', `${origin}/`, `${origin}/sacs/other`,
    `${origin}/sacs/?token=x`, `${origin}/sacs/#fragment`, 'https://name:password@msi.test:10000/sacs/',
    'javascript:alert(1)', '/sacs/', undefined,
  ]) assert.throws(() => getSacsLoginUrl(base, origin), SacsOpenError, String(base))
})

test('unsafe configuration is rejected before consulting Auth or sending any request', async () => {
  let consulted = false
  await assert.rejects(createEmbeddedSacsHandoff({
    ...fixture().options, adminUrl: 'https://other.test/sacs/',
    client: { auth: { getSession: async () => { consulted = true } } },
    fetchImpl: async () => { throw Error('Must not fetch') },
  }), SacsOpenError)
  assert.equal(consulted, false)
})

test('only the exact same-origin callback with one lowercase opaque code can enter the iframe', async () => {
  for (const destination of [
    `https://other.test/auth/farmplast?code=${code}`,
    `http://msi.test:10000/auth/farmplast?code=${code}`,
    `https://msi.test:9447/auth/farmplast?code=${code}`,
    `${origin}/login?code=${code}`,
    `${origin}/sacs/auth/farmplast?code=${code}`,
    `${origin}/auth/farmplast?code=${code}&code=${code}`,
    `${origin}/auth/farmplast?code=${code}&access_token=x`,
    `${origin}/auth/farmplast?code=${code}#fragment`,
    `https://name:password@msi.test:10000/auth/farmplast?code=${code}`,
    `${origin}/auth/farmplast?code=${'A'.repeat(64)}`,
    `${origin}/auth/farmplast?code=${'a'.repeat(63)}`,
    `${origin}/auth/farmplast`, 'javascript:alert(1)', '/auth/farmplast', undefined, null,
  ]) {
    await assert.rejects(createEmbeddedSacsHandoff(fixture({ destination }).options), SacsOpenError, String(destination))
  }
})

test('missing or failed Farmplast sessions do not invoke SACS and retain a denied status', async () => {
  for (const sessionResult of [{ data: { session: null } }, { data: { session }, error: Error('Auth failed') }]) {
    const f = fixture({ sessionResult })
    await assert.rejects(createEmbeddedSacsHandoff(f.options), error => error instanceof SacsOpenError && error.status === 401)
    assert.equal(f.calls.length, 0)
  }
})

test('API 401 and 403 never produce a handoff or read an untrusted response body', async () => {
  for (const status of [401, 403]) {
    let read = false
    const f = fixture()
    await assert.rejects(createEmbeddedSacsHandoff({
      ...f.options,
      fetchImpl: async () => ({ ok: false, status, json: async () => { read = true; return { url: target } } }),
    }), error => error instanceof SacsOpenError && error.status === status)
    assert.equal(read, false)
  }
})

test('aborting while Auth is pending prevents issuing a handoff after navigation or account change', async () => {
  const pending = deferred()
  const f = fixture()
  const controller = new AbortController()
  const result = createEmbeddedSacsHandoff({
    ...f.options, signal: controller.signal, client: { auth: { getSession: () => pending.promise } },
  })
  controller.abort()
  pending.resolve({ data: { session } })
  await assert.rejects(result, { name: 'AbortError' })
  assert.equal(f.calls.length, 0)
})

test('an ignored transport abort cannot return a late handoff to a replaced view', async () => {
  const body = deferred()
  const requested = deferred()
  const controller = new AbortController()
  const result = createEmbeddedSacsHandoff({
    ...fixture().options, signal: controller.signal,
    fetchImpl: async () => { requested.resolve(); return { ok: true, status: 200, json: () => body.promise } },
  })
  await requested.promise
  controller.abort()
  body.resolve({ url: target })
  await assert.rejects(result, { name: 'AbortError' })
})

async function withShell(reserve, run) {
  const server = await createServer({
    server: { middlewareMode: true, watch: null, hmr: false }, appType: 'custom',
    optimizeDeps: { noDiscovery: true, include: [] },
    define: { 'import.meta.env.VITE_PAYROLL_STANDBY': JSON.stringify(reserve ? '1' : '0') },
  })
  try {
    const { default: Shell } = await server.ssrLoadModule('/src/components/AppShell.jsx')
    const { AuthContext } = await server.ssrLoadModule('/src/context/authContextValue.js')
    const render = value => renderToStaticMarkup(createElement(AuthContext.Provider, { value },
      createElement(MemoryRouter, { initialEntries: ['/safety'] }, createElement(Shell, null, createElement('main', null, 'fixture')))))
    await run(render)
  } finally { await server.close() }
}

test('the real shell exposes an active Safety tab in desktop, mobile and all-sections navigation for admins', async () => {
  await withShell(false, async render => {
    const html = render({ user: { id: 'fixture-admin' }, profile: { role: 'admin' } })
    const safetyLinks = html.match(/<a\b[^>]*href="\/safety"[^>]*>[\s\S]*?<\/a>/g) || []
    assert.equal(safetyLinks.length, 3)
    for (const link of safetyLinks) {
      assert.match(link, /aria-current="page"/)
      assert.match(link, /<span>Safety<\/span>/)
      assert.doesNotMatch(link, /target=/)
    }
    for (const name of ['Main navigation', 'Mobile navigation', 'All sections']) {
      const nav = html.match(new RegExp(`<nav\\b[^>]*aria-label="${name}"[^>]*>([\\s\\S]*?)</nav>`))
      assert.ok(nav, name)
      assert.match(nav[1], /href="\/safety"/)
    }
    assert.match(html, /<strong>Safety<\/strong>/)
  })
})

test('the real shell hides Safety from anonymous and non-admin users, and from the reserve build', async () => {
  await withShell(false, async render => {
    for (const value of [{ user: null, profile: null }, { user: { id: 'fixture-user' }, profile: { role: 'user' } }]) {
      assert.doesNotMatch(render(value), /href="\/safety"/)
    }
  })
  await withShell(true, async render => {
    assert.doesNotMatch(render({ user: { id: 'fixture-admin' }, profile: { role: 'admin' } }), /href="\/safety"/)
  })
})
