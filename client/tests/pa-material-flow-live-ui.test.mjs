import { strict as assert } from 'node:assert'
import test from 'node:test'
import { setImmediate as flush } from 'node:timers/promises'
import { watchMaterialFlow } from '../src/components/monitoring/pa/materialFlowLive.js'
import { flowMode, rememberFlowMode } from '../src/components/monitoring/pa/materialFlowMode.js'
import { mountMaterialFlow } from '../src/components/monitoring/pa/materialFlow.js'

test('the selected mode follows the URL, then an explicit per-user preference in this tab', t => {
  const values = new Map()
  const previous = Object.getOwnPropertyDescriptor(globalThis, 'sessionStorage')
  Object.defineProperty(globalThis, 'sessionStorage', { configurable: true, value: {
    setItem: values.set.bind(values), getItem: values.get.bind(values), removeItem: values.delete.bind(values),
  } })
  t.after(() => {
    if (previous) Object.defineProperty(globalThis, 'sessionStorage', previous)
    else delete globalThis.sessionStorage
  })
  const user = { id: 'one' }
  assert.equal(flowMode('', null, true), null)
  assert.equal(flowMode('', null, false), 'simulation')
  assert.equal(flowMode('', user), 'live')
  assert.equal(flowMode('?mode=simulation', user), 'simulation')
  rememberFlowMode('simulation', user)
  assert.equal(flowMode('', user), 'simulation')
  assert.equal(flowMode('', { id: 'two' }), 'live')
  assert.equal(flowMode('?mode=live', user), 'live')
  rememberFlowMode('live', user)
  assert.equal(flowMode('', user), 'live')
})

const online = (ageMs = 0, frame = 'YQ==') => ({
  ok: true, status: 200, json: async () => ({ online: true, ageMs, frame }),
})

function setup(t, handler, accept = true) {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'] })
  const requests = [], states = []
  const page = new EventTarget()
  const stop = watchMaterialFlow({
    page, token: 'test-operator', now: Date.now,
    fetcher: (path, options) => {
      requests.push({ path, ...options })
      return handler(requests.length, options.signal)
    },
    onFrame(value) { states.push(value); return accept },
    onStatus(value) { states.push(value) },
  })
  t.after(stop)
  const tick = async ms => {
    t.mock.timers.tick(ms)
    await flush()
  }
  return { page, stop, states, requests, tick }
}

test('only authenticated GETs, one at a time, and stale readings disappear during a slow request', async t => {
  let release
  const { requests, states, tick } = setup(t, i => i === 1 ? online(2500)
    : new Promise(resolve => { release = resolve }))
  await flush()
  assert.equal(requests.length, 1)
  const req = requests[0]
  assert.equal(req.path, '/api/pa-climate-msi?view=material-flow')
  assert.equal(req.headers.Authorization, 'Bearer test-operator')
  assert.equal(req.method, 'GET')
  assert.equal(req.redirect, 'error')
  assert.equal(req.cache, 'no-store')
  assert.equal(req.body, undefined)
  await tick(500)
  await tick(499)
  assert.deepEqual(states, ['YQ=='])
  await tick(1)
  assert.deepEqual(states, ['YQ==', 'offline'])
  await tick(1000)
  assert.equal(requests.length, 2)
  release(online(2000))
  await flush()
  assert.deepEqual(states, ['YQ==', 'offline', 'offline'])
})

test('duplicate frames cannot extend freshness, a new PLC sample restores the view', async t => {
  const { tick, states } = setup(t, i => i < 3 ? online(2700) : online(100, 'Yg=='))
  await flush()
  await tick(500)
  await tick(300)
  assert.deepEqual(states, ['YQ==', 'offline'])
  await tick(200)
  assert.deepEqual(states, ['YQ==', 'offline', 'Yg=='])
})

test('hidden, stopped and superseded requests cannot repaint the panel', async t => {
  const replies = []
  const { requests, page, states, stop, tick } = setup(t, () => new Promise(resolve => replies.push(resolve)))
  page.hidden = true
  page.dispatchEvent(new Event('visibilitychange'))
  assert.equal(requests[0].signal.aborted, true)
  await tick(15000)
  assert.equal(requests.length, 1)
  page.hidden = false
  page.dispatchEvent(new Event('visibilitychange'))
  replies[0](online())
  await flush()
  assert.deepEqual(states, ['paused'])
  stop()
  replies[1](online())
  await tick(15000)
  assert.deepEqual(states, ['paused'])
  assert.equal(requests.length, 2)
})

test('invalid snapshots, disconnected PLC and auth failures clear the view, authentication backs off', async t => {
  const replies = [online(), online(-1), online(3500),
    { ok: true, json: async () => ({ online: false, frame: null, ageMs: null }) },
    { status: 403 }, { status: 401 }]
  const { requests, states, tick } = setup(t, () => replies.shift(), false)
  await flush()
  for (const ms of [500, 2000, 2000, 2000]) await tick(ms)
  assert.deepEqual(states, ['YQ==', 'invalid', 'offline', 'offline', 'offline', 'denied'])
  await tick(29999)
  assert.equal(requests.length, 5)
  await tick(1)
  assert.equal(states.at(-1), 'expired')
})

test('live frames are size checked before copying and the original parser must accept them before drawing', () => {
  let errors = 0
  const panel = {
    memory: { buffer: new ArrayBuffer(1280 * 800 * 2 + 64) },
    initLive: () => 64, liveSize: () => 1, liveBuffer: () => 0,
    liveApply() { errors++; return 0 },
  }
  const publish = () => assert.fail("Cannot publish an invalid frame")
  assert.throws(() => mountMaterialFlow(publish, panel, 'YWI='), /size/)
  assert.equal(errors, 0)
  assert.throws(() => mountMaterialFlow(publish, panel, 'YQ=='), /Invalid R8/)
  assert.equal(errors, 1)
})
