// Rebuild only when updating the panel. The web build uses the checked-in module.
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { copyFileSync, mkdtempSync, readFileSync, writeFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import assert from 'node:assert/strict'

const [root, zig = 'zig'] = process.argv.slice(2)
if (!root) throw Error('Pass the V8.2 source directory and optionally the path to Zig 0.13.0')
const headers = resolve(root, 'JC8012P4A1_HMI')
const scratch = mkdtempSync(join(tmpdir(), 'pa-hmi-v82-'))
const source = fileURLToPath(new URL('./render.cpp', import.meta.url))
const asset = new URL('../../client/src/assets/pa-hmi-v82.wasm', import.meta.url)

try {
  // Specialize private copies of the display headers, leaving device builds unchanged.
  const screen = readFileSync(join(headers, 'R8Screen.h'), 'utf8')
    .replace('return english ? s.en : s.ru;', 'return s.en;')
    .replace('box(0, 711, 1280, 89, panel);', 'return; // End of process diagram')
  const service = readFileSync(join(headers, 'R8Service.h'), 'utf8')
    .replace('return english ? en : ru;', 'return en;')
  // Valve marks contain bilingual descriptions in addition to their short tags.
  const valves = readFileSync(join(headers, 'Valves.h'), 'utf8')
    .replaceAll(/\{"[^"]+", "([^"]+)"\}/g, '{nullptr, "$1"}')
  copyFileSync(join(headers, 'R8Paint.h'), join(scratch, 'R8Paint.h'))
  writeFileSync(join(scratch, 'Valves.h'), valves)
  writeFileSync(join(scratch, 'R8Screen.h'), screen)
  writeFileSync(join(scratch, 'R8Service.h'), service)
  const output = join(scratch, 'display.wasm')
  execFileSync(zig, [
    'c++', '-target', 'wasm32-freestanding', '-mbulk-memory', '-std=c++14', '-Oz',
    '-fno-exceptions', '-fno-rtti', '-fno-stack-protector', '-nostdlib', '-fno-sanitize=all',
    '-I' + scratch, '-I' + resolve(root, 'host/browser'), '-I' + headers,
    '-Wl,--no-entry', '-Wl,--export-memory', '-Wl,--strip-all', source, '-o', output,
  ], { windowsHide: true, stdio: 'inherit' })

  const bytes = readFileSync(output)
  assert.equal(bytes.toString().match(/[А-Яа-яЁё]{3,}/u)?.[0], undefined, 'Unexpected Russian label')
  const module = new WebAssembly.Module(bytes)
  assert.deepEqual(WebAssembly.Module.imports(module), [])
  const view = new WebAssembly.Instance(module).exports
  assert.deepEqual(Object.keys(view).sort(), ['memory', 'render'])
  const start = view.render(-1, -1, -1, -1, 0, 0, 0, 0)
  const pixels = new Uint8Array(view.memory.buffer, start, 1280 * 637 * 2)
  // V8.2 preview, English, PLC disconnected, rows 74 through 710.
  assert.equal(createHash('sha256').update(pixels).digest('hex'),
    'be8bbaaaec10026b37cfed64c82f314027ddf03b45807b89e1923f604a7d002b')
  writeFileSync(asset, bytes)
} finally {
  assert.equal(dirname(resolve(scratch)), resolve(tmpdir()))
  rmSync(scratch, { recursive: true, force: true })
}
