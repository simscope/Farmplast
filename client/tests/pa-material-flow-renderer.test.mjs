import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import test from 'node:test'

const module = new WebAssembly.Module(readFileSync(new URL('../src/assets/pa-hmi-v82.wasm', import.meta.url)))
const HOME = 0, MIXER = 1, RECIPE = 2, TANK = 3, PUMP = 4, MACHINE = 5, SILO = 6, VALVE = 7
const KEYPAD = 9, SETTINGS = 10, NETWORK = 14, OUTPUTS = 16

function boot(saved) {
  const panel = new WebAssembly.Instance(module).exports
  const settings = () => new Uint8Array(panel.memory.buffer, panel.settings(), panel.settingsSize())
  if (saved) settings().set(saved)
  const start = panel.init()
  assert.ok(start)
  const pixels = new Uint16Array(panel.memory.buffer, start, 1280 * 800)
  function region(x, y, w, h) {
    const hash = createHash('sha256')
    for (let row = y; row < y + h; row++) hash.update(pixels.subarray(row * 1280 + x, row * 1280 + x + w))
    return hash.digest('hex')
  }
  function tap(x, y, page, unit) {
    panel.press(x, y)
    panel.release(x, y)
    if (page !== undefined) assert.equal(panel.page(), page, `page after tapping ${x},${y}`)
    if (unit !== undefined) assert.equal(panel.unit(), unit, `unit at ${x},${y}`)
  }
  function advance(steps = 25) {
    for (let i = 0; i < steps; i++) panel.step()
  }
  return { panel, tap, advance, region, settings }
}

test('English V8.2 home blocks both hidden control rows and opens each equipment group', () => {
  assert.deepEqual(WebAssembly.Module.imports(module), [])
  const { panel, tap, advance, region } = boot()
  // Central tank caption from the English V8.2 firmware preview.
  assert.equal(region(507, 113, 202, 31), 'e1afd75e45edec8a52a257966da19573535bdc3470525518261f711f87ff4100')
  const revision = panel.revision()
  for (const [x, y] of [[390, 37], [659, 37], [895, 37], [1190, 37], [684, 755], [929, 755], [1147, 755]]) {
    assert.equal(panel.target(x, y), -1)
    tap(x, y, HOME)
  }
  advance()
  assert.equal(panel.revision(), revision)
  assert.equal(panel.outputMask(), 0)
  const equipment = [[608, 329, TANK, 0], [476, 546, PUMP, 0], [739, 546, PUMP, 1],
    [608, 550, VALVE, 5], [482, 175, VALVE, 4]]
  for (let i = 0; i < 4; i++) {
    equipment.push([81, 166 + 139 * i, MACHINE, i], [873 + 113 * i, 164, SILO, i],
      [300, 131 + 139 * i, VALVE, i], [873 + 113 * i, 279, VALVE, 6 + i])
  }
  for (let i = 0; i < 3; i++) {
    const x = 899 + 144 * i
    equipment.push([x, 525, MIXER, i], [x, 664, RECIPE, i],
      [x - 26, 378, VALVE, 10 + 3 * i], [x + 26, 378, VALVE, 11 + 3 * i], [x, 606, VALVE, 12 + 3 * i])
  }
  for (const args of equipment) {
    tap(...args)
    tap(1115, 130, HOME)
  }
})

test('keypad, cancel, save and mixer enablement affect the local panel settings', () => {
  const { panel, tap, advance, region, settings } = boot()
  const revision = panel.revision()
  tap(81, 166, MACHINE)
  tap(838, 367, KEYPAD)
  tap(220, 600, MACHINE) // Cancel keypad
  tap(900, 282)
  tap(220, 664, HOME) // Cancel machine changes
  advance()
  assert.equal(panel.revision(), revision)
  const timer = () => region(172, 150, 68, 32)
  const originalTime = timer()
  tap(81, 166, MACHINE)
  tap(838, 367, KEYPAD)
  tap(700, 260, KEYPAD) // 1 second
  tap(271, 480, MACHINE)
  tap(970, 664)
  advance()
  assert.equal(panel.revision(), revision + 1)
  assert.notEqual(timer(), originalTime)
  const enabled = region(985, 509, 116, 30)
  for (const x of [960, 750]) {
    tap(1043, 525, MIXER, 1)
    tap(570, 132, RECIPE)
    tap(400, 132, MIXER)
    tap(x, 132)
    tap(970, 664)
    advance()
    assert.equal(panel.page(), HOME)
    assert.equal(region(985, 509, 116, 30) === enabled, x === 750)
  }
  const restored = boot(settings().slice())
  assert.equal(restored.region(172, 150, 68, 32), timer())
  assert.equal(restored.panel.outputMask(), 0)
})

test('nested settings and service pages keep their own controls and English locale', () => {
  const { panel, tap } = boot()
  tap(873, 164, SILO)
  tap(600, 664, SETTINGS)
  assert.equal(panel.target(430, 130), -1)
  tap(400, 425, KEYPAD)
  panel.key(49) // 1
  panel.key(13) // Enter
  assert.equal(panel.page(), SETTINGS)
  tap(940, 130, 8) // Help
  panel.key(27)
  assert.equal(panel.page(), SETTINGS)
  const initial = panel.brightness()
  panel.press(930, 225)
  panel.drag(560, 225)
  panel.release(560, 225)
  assert.ok(panel.brightness() < initial)
  tap(720, 130, NETWORK)
  tap(1120, 38, SETTINGS)
  tap(220, 664, HOME)
  assert.equal(panel.brightness(), initial)
  tap(300, 131, VALVE)
  tap(240, 665, OUTPUTS)
  tap(1120, 38, HOME)
})

test('simulated valve and P1 operations respond to deliberate taps only', () => {
  const { panel, tap, advance } = boot()
  function expectMask(mask) {
    advance(18)
    assert.equal(panel.outputMask(), mask)
  }
  tap(300, 131, VALVE)
  panel.press(200, 230)
  panel.release(645, 490)
  expectMask(0)
  tap(645, 490)
  expectMask(1)
  tap(972, 490)
  expectMask(0)
  tap(970, 665, HOME)
  tap(476, 546, PUMP)
  tap(998, 246) // Manual
  tap(775, 496) // V2
  expectMask(0)
  tap(730, 344) // Start
  expectMask(0x20 | 2)
  tap(983, 342) // Stop
  expectMask(0)
})

test('a simulated single feed animates the pump, then ends on the machine timer', () => {
  const { panel, tap, advance, region } = boot()
  const rotor = () => region(436, 547, 32, 34)
  const stopped = rotor()
  tap(81, 166, MACHINE)
  tap(552, 547, HOME)
  advance(18)
  assert.equal(panel.outputMask(), 33)
  const running = rotor()
  advance(3)
  assert.notEqual(rotor(), running)
  advance(190)
  assert.equal(panel.outputMask(), 0)
  assert.equal(rotor(), stopped)
})
