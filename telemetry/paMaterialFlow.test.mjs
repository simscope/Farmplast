import { test } from 'node:test'
import assert from 'node:assert/strict'
import { Readable } from 'node:stream'
import { createPaMaterialFlow } from './paMaterialFlow.mjs'
import { createTelemetryServer } from './server.mjs'

// First full Read reply emitted by V8.2 host/plc/pair.cpp after init(); step().
const example = 'pVoIUVAemgArAAAAAAAAAEEABQ8AAAAAAQIDBAUhAQAAAAAAAP8AAAAA//8AAAAA/wAAAAD//wAAAAD/AAAAAP//AAAAAP8AAAAA//8AAAAA/wAAAAD//wAAAAD/AAAAAP//AQD/AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAEAZAAAHlABAQACAAEFAAIAAQUAAgABBQACAAEFAAIAAQAUAQACAAAAAAAAAAEBFAEAAgAAAAAAAAABAhQBAAIAAAAAAAAAAAAAAAAAAAAAAAAAAC6tDQo='
const media = 'application/octet-stream'
function frame(seq, boot = 1, overrides = {}) {
  const b = Buffer.from(example, 'base64')
  b.writeUInt32LE(seq, 4)
  b.writeUInt32LE(boot, 8)
  Object.assign(b, overrides)
  let crc = 0xffff
  for (const byte of b.subarray(0, 208)) {
    crc ^= byte << 8
    for (let i = 0; i < 8; i++) crc = (crc << 1) ^ (crc & 0x8000 ? 0x1021 : 0)
  }
  b.writeUInt16LE(crc & 0xffff, 208)
  return b
}
const request = (...chunks) => Object.assign(Readable.from(chunks), { headers: { 'content-type': media } })

test('age starts at upload, duplicates, regressions and previous boots cannot keep a stale panel online', async () => {
  let ms = 0
  const flow = createPaMaterialFlow(() => ms)
  const upload = (sequence, boot) => flow.ingest(request(frame(sequence, boot)))
  assert.deepEqual(flow.read(), { online: false, ageMs: null, frame: null })
  assert.equal(await upload(0xfffffffe), 204)
  ms += 10
  assert.equal(await upload(0xffffffff), 429)
  ms += 400
  assert.equal(await upload(1), 204)
  ms += 400
  assert.equal(await upload(1), 409)
  assert.equal(await upload(0xfffffff0), 409)
  assert.equal(flow.read().ageMs, 400)
  assert.equal(await upload(1, 2), 204)
  ms += 3499
  assert.equal(await upload(4, 1), 409)
  assert.deepEqual(flow.read(), { online: true, ageMs: 3499, frame: frame(1, 2).toString('base64') })
  ms += 1
  assert.deepEqual(flow.read(), { online: false, ageMs: 3500, frame: null })
  assert.equal(await upload(1, 2), 409)
  assert.equal(await upload(15, 2), 204)
  const delayed = request(frame(16, 2))
  ms += 400
  const pending = flow.ingest(delayed)
  ms += 3500
  assert.equal(await pending, 409)
  assert.equal(flow.read().online, false)
})

test('malformed or non-Read binary, bad CRC, output map, simulated sensors and missing config are rejected', async () => {
  const flow = createPaMaterialFlow()
  const badCrc = frame(1)
  badCrc[19] ^= 1
  for (const bytes of [badCrc, frame(0), frame(1, 0), frame(1).subarray(0, 128),
    ...[{0:0}, {2:7}, {3:0x52}, {16:0x42}, {16:0x61}, {17:3}, {18:0x85}, {29:2},
      {31:128}, {33:13}, {99:0}, {124:2}, {211:0}].map(changes => frame(1, 1, changes))]) {
    assert.equal(await flow.ingest(request(bytes)), 400)
  }
  assert.equal(await flow.ingest(request(frame(1), Buffer.alloc(1))), 413)
  assert.equal(flow.read().frame, null)
  const fault = frame(1, 1, {17:3, 18:4})
  assert.equal(await flow.ingest(request(fault.subarray(0, 45), fault.subarray(45))), 204)
  assert.equal(flow.read().frame, fault.toString('base64'))
})

test('gateway scopes device and read credentials independently, accepts only snapshots, never returns commands', async t => {
  const config = {
    readKey: 'b'.repeat(64), paMaterialFlowKey: 'a'.repeat(64),
    devices: Object.fromEntries(['chiller-1', 'chiller-2', 'chiller-3', 'barrels'].map((id, i) => [id, String(i).repeat(64)])),
  }
  for (const key of ['', 'short', 'x'.repeat(64), config.devices.barrels, config.readKey]) {
    assert.throws(() => createTelemetryServer({ ...config, paMaterialFlowKey: key }), /independent/)
  }
  const server = createTelemetryServer(config)
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
  t.after(() => new Promise(resolve => server.close(resolve)))
  const base = 'http://127.0.0.1:' + server.address().port
  const headers = key => key ? { Authorization: 'Bearer ' + key } : {}
  const post = (key, body = Buffer.from(example, 'base64'), type = media) =>
    fetch(base + '/v1/ingest/pa-r8', { method: 'POST', headers: { ...headers(key), 'Content-Type': type }, body })
  const read = key => fetch(base + '/v1/read/pa-r8', { headers: headers(key) })
  const device = config.paMaterialFlowKey
  assert.equal((await post()).status, 401)
  assert.equal((await post(config.devices.barrels)).status, 401)
  assert.equal((await post(config.readKey)).status, 401)
  assert.equal((await post(device, '{}', 'application/json')).status, 415)
  assert.equal((await post(device, Buffer.alloc(215))).status, 413)
  assert.equal((await read(device)).status, 401)
  assert.equal((await read()).status, 401)
  assert.equal((await fetch(base + '/v1/ingest/pa-r8')).status, 405)
  assert.equal((await fetch(base + '/v1/read/pa-r8', { method: 'POST', headers: headers(config.readKey) })).status, 405)
  assert.equal((await fetch(base + '/v1/relay/pa-r8', { method: 'POST', headers: headers(device) })).status, 404)
  assert.equal((await (await read(config.readKey)).json()).online, false)
  const response = await post(device)
  assert.equal(response.status, 204)
  assert.equal(await response.text(), '')
  const fresh = await read(config.readKey)
  assert.match(fresh.headers.get('cache-control'), /no-store/)
  const data = await fresh.json()
  assert.equal(data.online, true)
  assert.equal(data.frame, example)
  assert.ok(data.ageMs >= 0 && data.ageMs < 3500)
})
