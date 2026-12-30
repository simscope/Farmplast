import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import { materialFlowReadings } from '../src/components/monitoring/pa/materialFlow.js'
import { adaptPaSnapshot } from '../src/components/monitoring/pa/snapshot.js'

const bytes = readFileSync(new URL('../src/assets/pa-hmi-v82.wasm', import.meta.url))
const module = new WebAssembly.Module(bytes)
const panel = new WebAssembly.Instance(module).exports
const offline = [-1, -1, -1, -1, 0, 0, 0, 0]
const render = values => {
  const offset = panel.render(...values)
  assert.ok(offset)
  return new Uint16Array(panel.memory.buffer, offset, 1280 * 637).slice()
}

test('the offline frame matches rows 74–710 of the English V8.2 panel', () => {
  assert.deepEqual(WebAssembly.Module.imports(module), [])
  assert.deepEqual(Object.keys(panel).sort(), ['memory', 'render'])
  const readings = materialFlowReadings(adaptPaSnapshot(null))
  assert.deepEqual(readings.values, offline)
  assert.equal(createHash('sha256').update(render(offline)).digest('hex'),
    'be8bbaaaec10026b37cfed64c82f314027ddf03b45807b89e1923f604a7d002b')
})

test('only current silo and mixer feedback appears, and losing the feed clears the frame', () => {
  const plant = adaptPaSnapshot(null)
  const initial = render(offline)
  for (const [i, level] of [0, 85, 100, 46].entries()) {
    plant.barrels[i].connection = i === 3 ? 'TEST MODE' : 'ONLINE'
    Object.assign(plant.barrels[i].telemetry, { levelPercent: level, sensorStatus: 'ONLINE', highLevelWarning: i === 2 })
  }
  for (const [i, operation] of ['RUNNING', 'STOPPED', 'STOPPED'].entries()) {
    plant.mixers[i].connection = 'ONLINE'
    Object.assign(plant.mixers[i].telemetry, { operation, fault: i === 2 })
  }
  const readings = materialFlowReadings(plant)
  assert.deepEqual(readings.values, [0, 85, 100, -1, 4, 2, 1, 3])
  assert.match(readings.description, /Silo 1: 0%.*Silo 3: 100%, alarm.*Mixer 3: Fault/)
  const frame = render(readings.values)
  const changed = (x, y) => {
    const start = (y - 74) * 1280 + x - 20
    return frame.slice(start, start + 40).some((pixel, i) => pixel !== initial[start + i])
  }
  assert.ok(changed(873, 191))
  assert.ok(changed(986, 209))
  assert.ok(changed(1099, 212))
  assert.equal(changed(1212, 191), false)
  for (const x of [899, 1043, 1187]) assert.ok(changed(x, 525))
  for (const device of [...plant.barrels, ...plant.mixers]) device.connection = 'STALE'
  assert.deepEqual(render(materialFlowReadings(plant).values), initial)
})
