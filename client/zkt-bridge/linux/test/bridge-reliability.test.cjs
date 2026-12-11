'use strict'

const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const vm = require('node:vm')
const { createRequire } = require('node:module')

process.env.TZ = 'America/New_York'
const sourceFile = path.resolve(__dirname, '../bridge.cjs')
const realRequire = createRequire(sourceFile)
const SERIAL = 'PA-SERIAL'
const DEVICE = 'PA:PA-SERIAL'
const delay = ms => new Promise(resolve => setTimeout(resolve, ms))

function fixture(t, options = {}) {
  const directory = options.directory || fs.mkdtempSync(path.join(os.tmpdir(), 'farmplast-pa-reliability-'))
  const workers = []
  if (!options.directory) t.after(async () => {
    for (const worker of workers) await worker.closeAttendanceScheduler()
    assert.equal(path.dirname(directory), path.resolve(os.tmpdir()))
    assert.ok(path.basename(directory).startsWith('farmplast-pa-reliability-'))
    fs.rmSync(directory, { recursive: true })
  })
  let time = options.time || Date.parse('2026-12-11T13:00:00Z')
  let activeSockets = 0, maxSockets = 0, connections = 0, processCalls = 0, reconciliations = 0, failProcess = options.failProcess || 0
  let sdkGate = options.sdkGate
  const imported = new Set(), logs = [], httpTimeouts = [], queries = []
  const queue = options.queue || []
  class Clock extends Date {
    constructor(...args) { super(...(args.length ? args : [time])) }
    static now() { return time }
  }
  class FakeSdk {
    async createSocket() { connections++; activeSockets++; maxSockets = Math.max(maxSockets, activeSockets) }
    async disconnect() { activeSockets-- }
    async executeCmd() { return Buffer.from('~SerialNumber=' + SERIAL + '\0') }
    async getUsers() { return { data: [{ userId: '110', name: 'Fixture Person' }], err: options.partialUsers ? Error('Partial inventory') : null } }
    async getAttendances() {
      if (sdkGate) await sdkGate
      return { data: [{ deviceUserId: '110', recordTime: '2026-12-11T12:59:00Z' }], err: options.partialAttendance ? Error('Partial attendance') : null }
    }
    async getInfo() {
      if (options.stealClaim && queue[0]) queue[0].picked_at = '2026-12-11T13:01:00.000Z'
      return { userCounts: 1 }
    }
  }
  let clientOptions
  const client = {
    from(table) {
      const filters = {}, lists = {}
      let update = null, single = false, start = 0, end = 999
      const query = { select() { return query }, eq(key, value) { filters[key] = value; return query },
        in(key, value) { lists[key] = value; return query }, single() { single = true; return query },
        update(value) { update = value; return query },
        order() { return query }, range(a, b) { start = a; end = b; return query },
        then(resolve, reject) {
          let data
          if (table === 'zkt_identity_devices') data = { device_key: DEVICE, serial_number: SERIAL,
            plant_location: 'PA', verified: true, inventory_verified: true }
          else if (table === 'zkt_bridge_commands') {
            queries.push({ filters: { ...filters }, update: update && { ...update } })
            let matches = queue.filter(row => Object.entries(filters).every(([key, value]) => row[key] === value)
              && Object.entries(lists).every(([key, values]) => values.includes(row[key])))
            if (update) {
              if (options.claimLose && update.status === 'running') {
                if (matches[0]) { matches[0].status = 'running'; matches[0].picked_at = 'other-worker' }
                matches = []
              } else for (const row of matches) Object.assign(row, update)
            }
            data = single ? matches[0] || null : matches.slice(start, end + 1).map(row => ({ ...row }))
          } else assert.fail(table)
          return Promise.resolve({ data, error: null }).then(resolve, reject)
        } }
      return query
    },
    async rpc(name, args) {
      if (name === 'confirm_zkt_assignment_readback') return { data: { accepted: 1 }, error: null }
      if (name === 'ingest_zkt_attendance_batch') {
        let inserted = 0
        for (const event of args.p_events) {
          const key = event.deviceUserId + ':' + event.timestamp
          if (!imported.has(key)) { inserted++; imported.add(key) }
        }
        return { data: { inserted, skipped: args.p_events.length - inserted }, error: null }
      }
      assert.equal(name, 'process_zkt_attendance_to_work_logs')
      processCalls++
      if (failProcess-- > 0) throw TypeError('fetch failed')
      return { data: { ok: true }, error: null }
    },
    removeAllChannels: async () => [],
  }
  const customRequire = name => {
    if (name === 'cross-fetch/polyfill') return {}
    if (name === 'dotenv') return { config() {} }
    if (name === '@supabase/supabase-js') return { createClient: (_url, _key, passed) => { clientOptions = passed; return client } }
    if (name === 'node-zklib') return FakeSdk
    if (name === './identity-operation.cjs' && options.integrationPending) return { ...realRequire(name),
      runIdentityOperation: async () => { const error = Error('Saved proof awaits DB'); error.code = 'INTEGRATION_ACK_PENDING'; throw error },
    }
    if (name === './identity-operation.cjs' && options.pendingProof) return { ...realRequire(name),
      createIntegrationProofStore: () => ({ load: () => ({ pending: true }) }),
      reconcileIntegrationProof: async () => { reconciliations++ },
    }
    return realRequire(name)
  }
  const module = { exports: {} }
  const fakeAbortSignal = options.shortHttpTimeout ? { timeout(ms) { httpTimeouts.push(ms); return AbortSignal.timeout(5) }, any: AbortSignal.any.bind(AbortSignal) } : AbortSignal
  const context = { require: customRequire, module, exports: module.exports, __dirname: path.dirname(sourceFile), __filename: sourceFile,
    Date: Clock, Buffer, AbortSignal: fakeAbortSignal, setTimeout, clearTimeout,
    fetch: options.fetcher || fetch, console: { log: value => logs.push(value), error: value => logs.push(value) },
    process: { env: { SUPABASE_URL: 'https://synthetic.supabase.co', SUPABASE_SERVICE_ROLE_KEY: 'synthetic-key',
      ZKT_PLANT_LOCATION: 'PA', ZKT_DEVICE_KEY: DEVICE, ZKT_SERIAL_NUMBER: SERIAL,
      ZKT_ATTENDANCE_STATE_FILE: path.join(directory, 'schedule.json'), ZKT_INTEGRATION_PROOF_FILE: path.join(directory, 'proof.json'),
      ZKT_COMMAND_TIMEOUT: String(options.commandTimeout || 300000) }, argv: [], exit: () => assert.fail('Import must not run the bridge') } }
  vm.runInNewContext(fs.readFileSync(sourceFile, 'utf8'), context, { filename: sourceFile })
  const bridge = module.exports
  workers.push(bridge)
  if (options.directory) t.after(() => bridge.closeAttendanceScheduler())
  return { bridge, directory, imported, logs, httpTimeouts, queries, queue, clientOptions: () => clientOptions,
    now: () => new Clock(), advance: ms => { time += ms }, releaseSdk: () => { sdkGate = null },
    stats: () => ({ activeSockets, maxSockets, connections, processCalls, reconciliations }) }
}

test('a post-import fetch failure is retried after backoff and only a committed processor result becomes durable completion', async t => {
  const f = fixture(t, { failProcess: 1 })
  const first = await f.bridge.runAutoPullIfDue(f.now())
  assert.equal(first.status, 'retry'); assert.equal(f.imported.size, 1)
  assert.equal(f.bridge.attendanceScheduler.state().completed.length, 0)
  assert.equal((await f.bridge.runAutoPullIfDue(f.now())).status, 'idle')
  assert.equal(f.stats().connections, 1)
  f.advance(30000)
  const second = await f.bridge.runAutoPullIfDue(f.now())
  assert.equal(second.status, 'completed'); assert.equal(f.stats().connections, 2)
  assert.equal(f.imported.size, 1, 'Replay remains idempotent when raw rows committed before the failed response')
  assert.equal(f.bridge.attendanceScheduler.state().completed.length, 1)
  const restarted = fixture(t, { directory: f.directory, time: f.now().getTime() + 3600000 })
  assert.equal((await restarted.bridge.runAutoPullIfDue(restarted.now())).status, 'idle')
  assert.equal(restarted.stats().connections, 0, 'Restart must retain the accepted attendance slot')
})

test('starting after the scheduled hour catches up the unfinished morning slot', async t => {
  const f = fixture(t, { time: Date.parse('2026-12-11T16:30:00Z') })
  assert.equal((await f.bridge.runAutoPullIfDue(f.now())).status, 'completed')
  assert.equal(f.stats().connections, 1)
  assert.ok(f.bridge.attendanceScheduler.state().completed.some(key => key.endsWith(':8')))
})

test('partial SDK attendance or inventory can never commit a completed slot', async t => {
  for (const options of [{ partialUsers: true }, { partialAttendance: true }]) {
    const f = fixture(t, options)
    assert.equal((await f.bridge.runAutoPullIfDue(f.now())).status, 'retry')
    assert.equal(f.bridge.attendanceScheduler.state().completed.length, 0)
    assert.equal(f.imported.size, 0)
    assert.equal(f.stats().activeSockets, 0)
  }
})

test('elapsed deadlines and repeated wakes never overlap SDK calls, and graceful stop drains the active socket', async t => {
  let release
  const gate = new Promise(resolve => { release = resolve })
  const f = fixture(t, { sdkGate: gate, commandTimeout: 10 })
  const first = f.bridge.processBridgeIfActive('first wake')
  await delay(30)
  const second = f.bridge.processBridgeIfActive('second wake')
  let stopped = false
  const shutdown = f.bridge.stopBridge().then(() => { stopped = true })
  await delay(20)
  assert.equal(stopped, false, 'A deadline must not release the SDK concurrency guard')
  assert.equal(f.stats().activeSockets, 1); assert.equal(f.stats().maxSockets, 1)
  assert.equal(f.stats().connections, 1)
  release()
  await Promise.all([first, second, shutdown])
  assert.equal(f.stats().activeSockets, 0); assert.equal(f.stats().maxSockets, 1)
  assert.equal(stopped, true)
  await f.bridge.processBridgeIfActive('after shutdown')
  assert.equal(f.stats().connections, 1)
})

test('Supabase requests use a 30-second bound and retain caller cancellation', async t => {
  const signals = []
  const f = fixture(t, { shortHttpTimeout: true, fetcher: (_url, init) => new Promise((_, reject) => {
    signals.push(init.signal)
    init.signal.addEventListener('abort', () => reject(init.signal.reason), { once: true })
  }) })
  const configured = f.clientOptions().global.fetch
  const keepAlive = setTimeout(() => {}, 100)
  try {
    await assert.rejects(configured('https://synthetic.invalid'))
    assert.deepEqual(f.httpTimeouts, [30000])
    const controller = new AbortController()
    const waiting = configured('https://synthetic.invalid', { signal: controller.signal })
    controller.abort(Error('Cancelled by caller'))
    await assert.rejects(waiting, /Cancelled by caller/)
    assert.equal(signals[1].aborted, true)
  } finally { clearTimeout(keepAlive) }
})

test('a saved acknowledgement can finish outside the device work window without opening an SDK socket', async t => {
  const f = fixture(t, { time: Date.parse('2026-12-12T03:00:00Z'), pendingProof: true })
  await f.bridge.processBridgeIfActive('database-only recovery')
  assert.equal(f.stats().reconciliations, 1)
  assert.equal(f.stats().connections, 0)
})

const queuedTest = status => ({ id: 'queued-test', command: 'test', status, payload: { plant_location: 'PA' }, created_at: '2026-12-11T13:00:00Z' })

test('only the conditional queue claim winner reaches SDK, including legacy PA pending rows', async t => {
  const loser = fixture(t, { queue: [queuedTest('pending_pa')], claimLose: true })
  assert.equal(await loser.bridge.processCommands(true), 0)
  assert.equal(loser.stats().connections, 0)
  for (const status of ['pending_pa', 'pending']) {
    const winner = fixture(t, { queue: [queuedTest(status)] })
    assert.equal(await winner.bridge.processCommands(true), 1)
    assert.equal(winner.stats().connections, 1); assert.equal(winner.queue[0].status, 'done')
    const claim = winner.queries.find(query => query.update?.status === 'running')
    const finish = winner.queries.find(query => query.update?.status === 'done')
    assert.equal(claim.filters.status, status)
    assert.equal(finish.filters.status, 'running'); assert.equal(finish.filters.picked_at, winner.queue[0].picked_at)
  }
})

test('a stolen picked_at token cannot be completed or overwritten by the old worker', async t => {
  const f = fixture(t, { queue: [queuedTest('pending_pa')], stealClaim: true })
  await assert.rejects(f.bridge.processCommands(true), /owned queue claim/)
  assert.equal(f.queue[0].status, 'running')
  assert.equal(f.queue[0].picked_at, '2026-12-11T13:01:00.000Z')
})

test('a pending physical acknowledgement stops queue draining before another SDK command', async t => {
  const f = fixture(t, { integrationPending: true, queue: [
    { ...queuedTest('pending_pa'), id: 'identity', command: 'identity_disable_employee' },
    { ...queuedTest('pending_pa'), id: 'next-test' },
  ] })
  assert.equal(await f.bridge.processCommands(true), 0)
  assert.equal(f.stats().connections, 0)
  assert.equal(f.queue[0].status, 'running'); assert.equal(f.queue[1].status, 'pending_pa')
})
