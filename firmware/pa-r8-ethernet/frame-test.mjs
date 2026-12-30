// No sockets or connected hardware. Pass the original V8 folder and Zig 0.13.0.
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdtempSync, readFileSync, unlinkSync, rmdirSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { Readable } from 'node:stream'
import { fileURLToPath } from 'node:url'
import { createPaMaterialFlow } from '../../telemetry/paMaterialFlow.mjs'

const [root, zig = 'zig'] = process.argv.slice(2)
if (!root) throw Error('Supply the R8 V8.2 source folder')
const folder = mkdtempSync(join(tmpdir(), 'r8-frame-'))
const path = join(folder, 'frame.wasm')
const open = file => new WebAssembly.Instance(new WebAssembly.Module(readFileSync(file))).exports
let board
try {
  execFileSync(zig, [
    'c++', '-target', 'wasm32-freestanding', '-mbulk-memory', '-std=c++14', '-O2',
    '-fno-exceptions', '-fno-rtti', '-fno-stack-protector', '-nostdlib', '-fno-sanitize=all',
    ...['host/browser','host/plc','JC8012P4A1_HMI','controller/Waveshare_R8'].map(p => '-I' + resolve(root, p)),
    '-Wl,--no-entry', '-Wl,--export-memory', '-Wl,--strip-all',
    fileURLToPath(new URL('./frame-test.cpp', import.meta.url)), '-o', path,
  ], { stdio: 'inherit' })
  board = open(path)
} finally {
  try { unlinkSync(path) } catch (e) { if (e.code !== 'ENOENT') throw e }
  rmdirSync(folder)
}
const live = open(new URL('../../client/src/assets/pa-hmi-v82.wasm', import.meta.url))
assert.ok(live.initLive())
assert.ok(board.init())
board.step()
const n = live.liveSize()
assert.equal(n, 212)
const view = p => {
  assert.ok(p)
  return Buffer.from(board.memory.buffer, p, n)
}
const uart = view(board.firstRead())
let tick = 0
const gateway = createPaMaterialFlow(() => tick)
let active = false
for (let i = 0; i < 60; ++i) {
  const packet = view(board.report())
  if (i === 0) {
    // Apart from sequence and CRC, data must equal the original wired reply.
    assert.deepEqual(packet.subarray(8, n - 4), uart.subarray(8, n - 4))
  }
  const req = Readable.from([packet])
  req.headers = { 'content-type': 'application/octet-stream' }
  assert.equal(await gateway.ingest(req), 204)
  const sample = gateway.read()
  const bytes = Buffer.from(sample.frame, 'base64')
  assert.equal(bytes[19], board.inputs())
  assert.equal(bytes[31], board.outputMask())
  if (bytes[31] & 32) active = true
  new Uint8Array(live.memory.buffer, live.liveBuffer(), n).set(bytes)
  assert.equal(live.liveApply(), 1)
  if (i === 3) board.click(81,166)
  if (i === 6) board.click(552,547)
  if (i === 36) board.setInputs(8)
  if (i === 50) board.controller()
  for (let j = 0; j < 8; j++) { board.step(); live.step() }
  tick += 400
}
assert.ok(active, 'Simulated output was not observed')
tick += 3500
assert.equal(gateway.read().frame, null)
console.log('PASS R8 sender → gateway → live HMI: 60 snapshots including simulated P1, DI, restart and expiry')
