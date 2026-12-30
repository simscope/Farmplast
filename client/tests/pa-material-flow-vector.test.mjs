import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import { readDialog, readFlowState, readTargets } from '../src/components/monitoring/pa/hmiVectorData.js'

const wasm = new WebAssembly.Module(readFileSync(new URL('../src/assets/pa-hmi-v82.wasm', import.meta.url)))

function boot(live = false) {
  const panel = new WebAssembly.Instance(wasm).exports
  if (live) {
    assert.ok(panel.initLive())
    // V8 snapshot with a non-English controller preference and no level sensors.
    const bytes = Buffer.from('pVoIUQEAAAAVAQAAAQAAAEEABQ/hEAAAAQIDBAUhAQAAAAAAAP8AAAAA//8AAAAA/wAAAAD//wAAAAD/AAAAAP//AAAAAP8AAAAA//8AAAAA/wAAAAD//wAAAAD/AAAAAP//AQD/AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAEAZAAAHlABAQACAAEFAAIAAQUAAgABBQACAAEFAAIAAQAUAQACAAAAAAAAAAEBFAEAAgAAAAAAAAABAhQBAAIAAAAAAAAAAAAAAAAAAAAAAAAAAEErDQo=', 'base64')
    assert.equal(bytes.length, panel.liveSize())
    new Uint8Array(panel.memory.buffer, panel.liveBuffer(), bytes.length).set(bytes)
    assert.equal(panel.liveApply(), 1)
  } else assert.ok(panel.init())

  function tap({x, y, w, h}) {
    x += w >> 1
    y += h >> 1
    assert.ok(panel.target(x, y) >= 0)
    panel.press(x, y)
    panel.release(x, y)
  }
  function select(cmd, arg) {
    const target = readTargets(panel).find(t => t.cmd === cmd && (arg === undefined || t.arg === arg))
    assert.ok(target, 'Missing control ' + cmd + ' ' + arg)
    tap(target)
  }
  function advance(n) {
    for (let i = 0; i < n; ++i) panel.step()
    return readFlowState(panel)
  }
  function labels() {
    return readDialog(panel).shapes.filter(s => s.kind === 'text').map(s => s.text)
  }
  return { panel, tap, select, advance, labels }
}

test('The vector scene exposes 39 equipment targets and English dialog contents in both modes', () => {
  for (const live of [false, true]) {
    const {panel, tap, select} = boot(live)
    const targets = readTargets(panel)
    assert.equal(targets.length, 39)
    for (const target of targets) {
      assert.match(target.cmd, /^Open/)
      tap(target)
      const dialog = readDialog(panel)
      assert.ok(dialog.page > 0)
      assert.deepEqual([dialog.shapes[0].x, dialog.shapes[0].y], [100, 75])
      assert.match(dialog.shapes[1].text, /[A-Za-z]/)
      for (const shape of dialog.shapes) {
        if (shape.kind === 'text') {
          assert.doesNotMatch(shape.text, /[\p{Script=Cyrillic}\uFFFD]/u)
          assert.match(shape.color, /^#[0-9a-f]{6}$/)
        } else assert.match(shape.fill, /^#[0-9a-f]{6}$/)
      }
      for (const item of dialog.targets) {
        assert.ok(item.y >= 75 && item.y + item.h <= 725)
        assert.ok(item.cmd)
        if (live) assert.match(item.cmd, /^(Close|ChangeTab|OpenBus|OpenTank|OpenMix|OpenMachine|OpenSilo|ServiceTab)$/)
      }
      select('Close')
      assert.equal(panel.page(), 0)
      assert.deepEqual(readDialog(panel).shapes, [])
    }
  }
})

test('Draft edits regenerate complete labels even when native painting uses a narrow clip', () => {
  const {panel, select, advance, labels} = boot()
  select('OpenMachine', 0)
  const original = labels()
  assert.ok(original.includes('5 s'))
  select('Inc', 0)
  assert.ok(labels().includes('Machine 1'))
  assert.ok(labels().includes('6 s'))
  assert.ok(labels().includes('Save locally'))
  assert.equal(readFlowState(panel).machines[0].fill, 5)
  select('Keypad', 0)
  select('Digit', 3)
  assert.ok(labels().includes('Apply'))
  select('Enter')
  select('Accept')
  assert.equal(advance(20).machines[0].fill, 3)
  assert.ok(original.includes('5 s'))
  select('OpenSilo', 0)
  select('OpenBus')
  panel.press(930,225)
  panel.drag(560,225)
  panel.release(560,225)
  assert.ok(labels().includes('Settings'))
  assert.ok(labels().includes('Save locally'))
  select('Service')
  select('ServiceTab', 0)
  advance(2420)
  for (let i = 0; i < 6; ++i) {
    select('ServiceTab', i)
    assert.equal(panel.page(), i + 11)
    assert.ok(labels().includes('Service'))
    assert.ok(readTargets(panel).some(t => t.cmd === 'Close'))
  }
})

test('The vector scene reads P1 commands, active timers, and unknown measurements from the controller', () => {
  const {panel, select, advance} = boot()
  const home = readFlowState(panel)
  assert.ok(home.silos.every(s => s.level === null))
  assert.equal(home.tank.level, null)
  assert.deepEqual([home.tank.low, home.tank.high], [30, 80])
  assert.equal(home.inputs, 15)
  assert.ok(home.machines.every(m => m.enabled && m.permit))
  assert.deepEqual(home.mixers.map(m => m.source), [0, 1, 2])
  select('OpenMachine', 0)
  select('SingleLoad')
  const feed = advance(20)
  assert.equal(feed.route, 0)
  assert.equal(feed.outputMask, 33)
  assert.ok(feed.pumpOn && feed.machines[0].filling && feed.machines[0].remaining > 0)
  const dump = advance(100)
  assert.ok(!dump.pumpOn && dump.machines[0].dumping)
  assert.equal(advance(60).machines[0].remaining, 0)
  select('OpenPump', 0)
  select('PickMode', 1)
  select('PickRoute', 1)
  select('HandStart')
  const manual = advance(20)
  assert.ok(manual.manual && manual.manualPump && manual.machines[1].manual)
  assert.equal(manual.route, 1)
  assert.equal(manual.outputMask, 34)
  select('HandStop')
  assert.equal(advance(20).outputMask, 0)
  assert.equal(home.outputMask, 0)
})
