import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import test from 'node:test'

const module = new WebAssembly.Module(readFileSync(new URL('../src/assets/pa-hmi-v82.wasm', import.meta.url)))

// Standalone fixture for the V8 Snapshot frame. All six RS-485 nodes are
// unconfigured. The PLC's display preference is deliberately non-English.
function snapshot({seq=1,boot=277,revision=1,inputs=15,demand=0,active=false,route=0,remaining=0,reason=0,enabled=1}={}) {
  const frame = Buffer.alloc(212)
  frame.set([0xa5,0x5a,8,0x51])
  frame.writeUInt32LE(seq,4)
  frame.writeUInt32LE(boot,8)
  frame.writeUInt32LE(revision,12)
  frame.set([0x41,0,active?13:5,inputs],16)
  frame.writeUInt32LE(4321,20)
  frame.set([1,2,3,4,5,0x21,1,demand,0],24)
  for(let offset=33;offset<99;offset+=11) {
    frame[offset+4]=255
    frame.writeUInt16LE(65535,offset+9)
  }
  frame.set([1,0,255],99)
  frame.writeUInt16LE(remaining,111)
  frame.set([route,0,reason],119)
  // Real PLCs may use the non-English locale. The web UI is always English.
  frame.set([1,0,100,0,0,30,80,1,1,0,2,0],124)
  for(let i=0;i<4;i++) frame.set([i===0?enabled:1,5,0,2,0],136+5*i)
  for(let i=0;i<3;i++) frame.set([1,i,20,1,0,2,0],156+13*i)
  return finish(frame)
}
function finish(frame) {
  let crc=0xffff
  for(const byte of frame.subarray(0,-4)) {
    crc^=byte<<8
    for(let i=0;i<8;i++) crc=((crc<<1)^((crc&0x8000)?0x1021:0))&0xffff
  }
  frame.writeUInt16LE(crc,208)
  frame.set([13,10],210)
  return frame
}

function observer() {
  const panel = new WebAssembly.Instance(module).exports
  const start = panel.initLive()
  assert.ok(start)
  assert.equal(panel.liveSize(), 212)
  const bytes = new Uint8Array(panel.memory.buffer, panel.liveBuffer(), panel.liveSize())
  const pixels = new Uint16Array(panel.memory.buffer, start, 1280 * 800)
  function apply(frame) {
    bytes.set(frame)
    return panel.liveApply()
  }
  function region(x, y, w, h) {
    const hash = createHash('sha256')
    for (let row = y; row < y+h; row++) hash.update(pixels.subarray(row*1280+x, row*1280+x+w))
    return hash.digest('hex')
  }
  function tap(x, y, page, unit) {
    assert.ok(panel.target(x, y) >= 0, `missed ${x},${y}`)
    panel.press(x, y)
    panel.release(x, y)
    assert.equal(panel.page(), page)
    if (unit !== undefined) assert.equal(panel.unit(), unit)
  }
  function advance(n) {
    for (let i = 0; i < n; i++) panel.step()
  }
  return { panel, apply, tap, advance, region }
}

test('Live has no simulated PLC, disallows a mode change and reads English even when the PLC uses another language', () => {
  assert.deepEqual(WebAssembly.Module.imports(module), [])
  const { panel, apply, advance, region } = observer()
  assert.equal(panel.init(), 0)
  assert.equal(panel.initLive(), 0)
  advance(120)
  assert.equal(panel.target(81,166), -1)
  assert.equal(panel.outputMask(), 0)
  assert.equal(apply(snapshot()), 1)
  assert.equal(panel.revision(), 1)
  assert.equal(region(507,113,202,31), 'e1afd75e45edec8a52a257966da19573535bdc3470525518261f711f87ff4100')
  const simulation = new WebAssembly.Instance(module).exports
  assert.ok(simulation.init())
  assert.equal(simulation.initLive(), 0)
  new Uint8Array(simulation.memory.buffer, simulation.liveBuffer(), simulation.liveSize()).set(snapshot())
  assert.equal(simulation.liveApply(), 0)
})

test('All 39 V8.2 inspection zones, tabs and service views remain accessible without commands', () => {
  const { panel, apply, tap } = observer()
  assert.equal(apply(snapshot()), 1)
  const zones = [[608,329,3,0], [476,546,4,0], [739,546,4,1], [476,664,4,0],
    [739,664,4,1], [608,550,7,5], [482,175,7,4], [672,623,7,5]]
  for (let i=0; i<4; i++) {
    zones.push([81,166+139*i,5,i], [873+113*i,164,6,i], [300,131+139*i,7,i], [873+113*i,279,7,6+i])
  }
  for (let i=0; i<3; i++) {
    const x = 899+144*i
    zones.push([x,525,1,i], [x,664,2,i], [x-26,378,7,10+3*i], [x+26,378,7,11+3*i], [x,606,7,12+3*i])
  }
  assert.equal(zones.length, 39)
  for (const zone of zones) {
    tap(...zone)
    tap(1115,130,0)
  }
  for (const [x,y] of [[390,37],[895,37],[1190,37],[684,755],[929,755],[1147,755]]) assert.equal(panel.target(x,y), -1)
  const blocked = (x,y) => {
    assert.equal(panel.target(x,y), -1)
    panel.press(x,y)
    assert.equal(panel.release(x,y), 0)
  }
  tap(81,166,5)
  blocked(900,282)
  blocked(838,367)
  blocked(552,547)
  tap(970,664,0)
  tap(476,546,4)
  blocked(998,246)
  blocked(775,496)
  blocked(730,344)
  blocked(983,342)
  tap(970,665,0)
  tap(300,131,7)
  blocked(645,490)
  blocked(972,490)
  tap(240,665,16)
  tap(1120,38,0)
  tap(899,525,1)
  tap(570,132,2)
  blocked(960,132)
  tap(400,132,1)
  assert.equal(panel.key(27), 1)
  tap(873,164,6)
  tap(600,664,10)
  blocked(430,130)
  blocked(400,425)
  blocked(560,225)
  tap(720,130,14)
  tap(1120,38,10)
  tap(970,665,0)
  assert.equal(panel.outputMask(), 0)
  assert.equal(panel.revision(), 1)
})

test('Bad CRC, malformed data, non-read packets and replay cannot replace the last good observation', () => {
  const { panel, apply, region } = observer()
  const initial = snapshot({seq:5,revision:4})
  assert.equal(apply(initial), 1)
  const machine = () => region(15,100,235,177)
  const before = machine()
  const badCrc = snapshot({seq:6})
  badCrc[19] ^= 1
  assert.equal(apply(badCrc), 0)
  for (const [offset, value] of [[3,0x52], [16,0x42], [18,127], [24,99], [33,13], [119,8], [125,2], [126,0]]) {
    const bad = snapshot({seq:6})
    bad[offset] = value
    assert.equal(apply(finish(bad)), 0, `rejected byte ${offset}`)
  }
  assert.equal(apply(snapshot({seq:3})), 0)
  assert.equal(apply(snapshot({seq:5,enabled:0})), 0)
  assert.equal(panel.revision(), 4)
  assert.equal(machine(), before)
  assert.equal(apply(snapshot({seq:6,revision:5,enabled:0})), 1)
  assert.equal(panel.revision(), 5)
  assert.notEqual(machine(), before)
  assert.equal(apply(snapshot({boot:278})), 1)
  assert.equal(machine(), before)
})

test('Only real observations move P1, repeated frames do not extend freshness beyond 3.5 seconds', () => {
  const { panel, apply, region, advance } = observer()
  const rotor = () => region(436,547,32,34)
  assert.equal(apply(snapshot()), 1)
  const initial = rotor()
  const active = snapshot({seq:2,active:true,route:1,reason:1,remaining:3,demand:33})
  assert.equal(apply(active), 1)
  assert.equal(panel.outputMask(), 33)
  const running = rotor()
  advance(4)
  assert.notEqual(rotor(), running)
  advance(60)
  assert.equal(apply(active), 1)
  assert.equal(panel.outputMask(), 33)
  advance(6)
  assert.equal(panel.outputMask(), 0)
  assert.equal(panel.target(81,166), -1)
  assert.equal(apply(active), 0)
  assert.equal(apply(snapshot({seq:3})), 1)
  assert.equal(rotor(), initial)
})
