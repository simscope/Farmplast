// Normal Vite builds use the checked-in interactive module. Regenerate from
// the original V8.2 package without changing any panel or controller files.
import { execFileSync } from 'node:child_process'
import { mkdtempSync, readFileSync, writeFileSync, readdirSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import assert from 'node:assert/strict'

const [root, zig = 'zig'] = process.argv.slice(2)
if (!root) throw Error('Pass the V8.2 source directory and optionally the path to Zig 0.13.0')
const headers = resolve(root, 'JC8012P4A1_HMI')
const scratch = mkdtempSync(join(tmpdir(), 'pa-hmi-v82-'))
const source = fileURLToPath(new URL('./browser.cpp', import.meta.url))
const asset = new URL('../../client/src/assets/pa-hmi-v82.wasm', import.meta.url)

function specialize(name, data) {
  switch (name) {
    case 'R8Config.h':
      return data.replace('low=30; high=80;', 'english=1; low=30; high=80;')
    case 'R8Screen.h':
      return data.replace('bool english = false;', 'bool english = true;')
        .replace('return english ? s.en : s.ru;', 'return s.en;')
        .replace(/^\s*btn\(805, 11, 182, 52, english .+?;$/m, '')
        .replace(/btn\(337,101,201,60,draftEnglish[^;]+;/, '')
        .replace('"Work mode"', '"Simulation"')
    case 'R8PlcPages.h':
      return data.replace('"Save to PLC"', '"Save locally"')
        .replace('"Saved to PLC"', '"Saved locally"')
        .replace('"PLC online"', '"Virtual PLC online"')
    case 'R8Service.h':
      return data.replace('return english ? en : ru;', 'return en;').replace('"WORK"', '"SIM"')
    case 'R8Link.h':
      return data.replace('return english ? en[st] : ru[st];', 'return en[st];')
    case 'R8Text.h':
      return data.replaceAll(/(constexpr Phrase \w+\{)"[^"]*",/g, '$1nullptr,')
    case 'Valves.h':
      return data.replaceAll(/\{"[^"]+", "([^"]+)"\}/g, '{nullptr, "$1"}')
    default:
      return data
  }
}

try {
  for (const name of readdirSync(headers).filter(name => /^(R8\w+|Valves)\.h$/.test(name))) {
    writeFileSync(join(scratch, name), specialize(name, readFileSync(join(headers, name), 'utf8')))
  }
  // Expose only the loop and status from the preview. All input must pass
  // through the visible-target checks in browser.cpp, including after resize.
  const pair = readFileSync(resolve(root, 'host/plc/pair.cpp'), 'utf8')
    .replace(/^API\((?!step\)|page\)|brightness\)|revision\)|outputMask\))\w+\) /gm, '')
  writeFileSync(join(scratch, 'pair.cpp'), pair)
  const output = join(scratch, 'panel.wasm')
  execFileSync(zig, [
    'c++', '-target', 'wasm32-freestanding', '-mbulk-memory', '-std=c++14', '-O2',
    '-fno-exceptions', '-fno-rtti', '-fno-stack-protector', '-nostdlib', '-fno-sanitize=all',
    '-I' + scratch, '-I' + resolve(root, 'host/browser'), '-I' + headers,
    '-I' + resolve(root, 'controller/Waveshare_R8'), '-Wl,--no-entry', '-Wl,--export-memory',
    '-Wl,--strip-all', source, '-o', output,
  ], { windowsHide: true, stdio: 'inherit' })
  const bytes = readFileSync(output)
  assert.equal(bytes.toString().match(/[А-Яа-яЁё]{3,}/u)?.[0], undefined, 'Unexpected Russian label')
  const module = new WebAssembly.Module(bytes)
  assert.deepEqual(WebAssembly.Module.imports(module), [])
  const api = new WebAssembly.Instance(module).exports
  assert.ok(api.init())
  assert.equal(api.target(895, 37), -1)
  assert.equal(api.target(1147, 755), -1)
  api.press(81, 166)
  api.release(81, 166)
  assert.equal(api.page(), 5)
  writeFileSync(asset, bytes)
} finally {
  assert.equal(dirname(resolve(scratch)), resolve(tmpdir()))
  rmSync(scratch, { recursive: true, force: true })
}
