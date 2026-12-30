import test from 'node:test'
import assert from 'node:assert/strict'
import handler from '../api/pa-climate-msi.js'
import { MSI_ORIGIN } from '../server/climateWire.mjs'

test('Material Flow uses verified PA access, a fixed read-only MSI route and a server-only key', async t => {
  const env = { ...process.env }
  const original = globalThis.fetch
  t.after(() => {
    globalThis.fetch = original
    for (const key of Object.keys(process.env)) if (!(key in env)) delete process.env[key]
    Object.assign(process.env, env)
  })
  const auth = 'https://sample-auth.example'
  const id = '00000000-0000-4000-8000-000000000001'
  const userToken = 'synthetic-farmplast-login-token'
  const key = 'a'.repeat(64)
  Object.assign(process.env, {
    VITE_SUPABASE_URL: auth, VITE_SUPABASE_ANON_KEY: 'test',
    NJ_TELEMETRY_UPSTREAM: MSI_ORIGIN, NJ_TELEMETRY_READ_KEY: key, PA_CLIMATE_ALLOWED_USER_IDS: id,
  })
  delete process.env.PA_CLIMATE_TRANSPORT_KEY
  const calls = []
  const online = { online: true, ageMs: 324, frame: Buffer.alloc(212, 3).toString('base64') }
  const offline = { online: false, ageMs: null, frame: null }
  let caller = id, reply = offline
  globalThis.fetch = async (url, init) => {
    if (url === auth + '/auth/v1/user') {
      assert.equal(init.headers.Authorization, 'Bearer ' + userToken)
      return caller ? Response.json({ id: caller }) : new Response(null, { status: 401 })
    }
    calls.push({ url, init })
    return Response.json(reply)
  }
  async function run(method = 'GET', token = userToken, view = 'material-flow') {
    const res = {
      headers: {}, setHeader(name, value) { this.headers[name] = value },
      status(code) { this.code = code; return this }, json(value) { this.value = value; return this },
    }
    const req = {
      method, headers: token ? { authorization: 'Bearer ' + token } : {},
      query: { view, device: 'chiller-1', route: '/v1/status' },
      body: { action: 'heat', zone_id: 'pa-zone-1', manual_heat: true },
    }
    await handler(req, res)
    assert.match(res.headers['Cache-Control'], /no-store/)
    assert.ok(!JSON.stringify(res.value).includes(key))
    return res
  }

  assert.equal((await run('GET', '')).code, 401)
  assert.equal((await run('POST')).code, 405)
  assert.equal((await run('POST', userToken, ['material-flow', 'zones'])).code, 400)
  caller = null
  assert.equal((await run()).code, 401)
  caller = 'unauthorized-user'
  assert.equal((await run()).code, 403)
  caller = id
  process.env.NJ_TELEMETRY_UPSTREAM = MSI_ORIGIN + '.example'
  assert.equal((await run()).code, 503)
  assert.equal(calls.length, 0)
  process.env.NJ_TELEMETRY_UPSTREAM = MSI_ORIGIN
  assert.deepEqual((await run()).value, offline)
  reply = { ...online, internal: 'do not pass through' }
  const fresh = await run()
  assert.equal(fresh.code, 200)
  assert.deepEqual(fresh.value, online)
  for (reply of [{ ...online, ageMs: 3500 }, { ...online, ageMs: -1 }, { ...online, frame: 'bad' },
    { ...offline, frame: online.frame }, { ...offline, invalid: 'x'.repeat(1024) }]) {
    assert.equal((await run()).code, 503)
  }
  for (const { url, init } of calls) {
    assert.equal(url, MSI_ORIGIN + '/v1/read/pa-r8')
    assert.deepEqual(init.headers, { Authorization: 'Bearer ' + key })
    assert.equal(init.method || 'GET', 'GET')
    assert.equal(init.redirect, 'error')
    assert.equal(init.cache, 'no-store')
    assert.equal(init.body, undefined)
  }
})
