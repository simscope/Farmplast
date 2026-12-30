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

// Only specialize the temporary copies. Refuse to silently skip the hooks
// that distinguish the observer from the original in-memory simulator.
function inject(data, changes) {
  for (const [from, to] of changes) {
    const index = data.indexOf(from)
    assert.ok(index >= 0 && index === data.lastIndexOf(from), 'Unexpected V8.2 source at ' + from)
    data = data.replace(from, to)
  }
  return data
}

function specialize(name, data) {
  switch (name) {
    case 'R8Paint.h':
      return inject(data, [
        ['struct Painter {', '#include "vector.h"\nstruct Painter {'],
        ['void box(int x, int y, int w, int h, C c, int r = 0) {', '$&\n        vector::rect(x,y,w,h,c,r);\n        pixelBox(x,y,w,h,c,r);\n    }\n    void pixelBox(int x, int y, int w, int h, C c, int r) {'],
        ['void frame(int x,int y,int w,int h,C bgc,C outline=stroke,int r=11) {', '$&\n        vector::rect(x,y,w,h,bgc,r,outline);'],
        ['box(x,y,w,h,outline,r);', 'pixelBox(x,y,w,h,outline,r);'],
        ['box(x+2,y+2,w-4,h-4,bgc,r-2);', 'pixelBox(x+2,y+2,w-4,h-4,bgc,r-2);'],
        ['if(y+2*sz<clip.top || y-2*sz>=clip.bottom) return;', 'vector::label(x,y,s,sz,c,align,maxw);\n        $&'],
      ])
    case 'R8PlcClient.h':
      return inject(data, [['private:', '#include "observe.h"\nprivate:']])
    case 'R8Config.h':
      return data.replace('low=30; high=80;', 'english=1; low=30; high=80;')
    case 'R8Screen.h': {
      // The panel is the source of truth for command names and order.
      const actions = data.match(/enum Act\s*\{([^}]+)\}/)[1].split(',').map(a => a.trim())
      assert.ok(actions.every(a => /^[A-Za-z]+$/.test(a)))
      writeFileSync(join(scratch, 'commands.h'), JSON.stringify(actions.join(',')))
      return inject(data, [
        ['preparePaint(action);', '$&\n        vector::start(page >= TrendPage);'],
        ['drawPage();', '$&\n        vector::recording = false;'],
        ['frame(100, 75, 1080, 650, panel, stroke, 19);', 'vector::start(true);\n        $&'],
        ['    void target(', '#include "inspection.h"\n    void target('],
        ['if (used < int(sizeof(hit)', 'if (browserLive && !inspectionAction(cmd)) return;\n        if (used < int(sizeof(hit)'],
        ['bool dis = cmd == Nothing;', 'if (browserLive && !inspectionAction(cmd)) return inspectionButton(x,y,w,h,s,cmd,accent,sz);\n        bool dis = cmd == Nothing;'],
        ['void act(Act c, int n) {', 'void act(Act c, int n) {\n        if (browserLive && !inspectionAction(c)) return;'],
        ['btn(x, y, 66, h, "-"', 'if (browserLive) return inspectionValue(x,y,w,h,s,k==5?gold:sky,24);\n        btn(x, y, 66, h, "-"'],
        ['const bool changed=!stationSaved(unit);', 'if (browserLive) { inspectionPermit(); inspectionFooter(); return; }\n                const bool changed=!stationSaved(unit);'],
        ['"Changing the mode does not start the line."', 'browserLive ? "Settings from the PLC." : "Changing the mode does not start the line."'],
      ]).replace('bool english = false;', 'bool english = true;')
        .replace('return english ? s.en : s.ru;', 'return s.en;')
        .replace(/^\s*btn\(805, 11, 182, 52, english .+?;$/m, '')
        .replace(/btn\(337,101,201,60,draftEnglish[^;]+;/, '')
        .replace('tr(labels::cycleParticipation)', 'browserLive ? "Feed cycle participation" : tr(labels::cycleParticipation)')
        .replace('tr(labels::addressInfo)', 'browserLive ? "Device addresses from the PLC." : tr(labels::addressInfo)')
        .replace('"Work mode"', 'browserLive ? "Live" : "Simulation"')
    }
    case 'R8PlcPages.h':
      return inject(data, [
        ['void plcFooter(bool ok) {', 'void plcFooter(bool ok) {\n        if (browserLive) return inspectionFooter();'],
        ['if(known && !releasing) {', 'if (browserLive) inspectionValve(known, manual); else {\n        if(known && !releasing) {'],
        ['text(147,572,hint,19,manual?gold:text2,0,982);', '$&\n        }'],
        ['btn(618,214,247,70,', 'if (browserLive) inspectionPump(known); else {\n        btn(618,214,247,70,'],
        ['if (unit) infoActions(', '}\n        if (unit) infoActions('],
      ]).replace('"Save to PLC"', '"Save locally"')
        .replace('tr(labels::enterRecipe)', '(browserLive ? "No recipe" : tr(labels::enterRecipe))')
        .replace('"Saved to PLC"', '"Saved locally"')
        .replace('"PLC online"', 'browserLive ? "PLC online" : "Virtual PLC online"')
    case 'R8Service.h':
      return data.replace('return english ? en : ru;', 'return en;')
        .replace('"WORK"', 'browserLive ? "LIVE" : "SIM"')
        .replace('"UART   115200   8N1"', 'browserLive ? "Ethernet" : "UART   115200   8N1"')
        .replace('"PLC · UART v%d"', 'browserLive ? "PLC · Ethernet v%d" : "PLC · UART v%d"')
        .replace('"UART online"', 'browserLive ? "Ethernet online" : "UART online"')
        .replace('"Use RS-485 to edit communication settings."', 'browserLive ? "Use RS-485 to view communication settings." : "Use RS-485 to edit communication settings."')
        .replace('"Monitoring PLC storage and the panel link."', 'browserLive ? "Monitoring PLC storage and sensor communication." : "Monitoring PLC storage and the panel link."')
        .replace('"After reconnection, press Cycle to request a new start."', 'browserLive ? "Control is available on the physical panel." : "After reconnection, press Cycle to request a new start."')
        .replace('"Panel preview"', 'browserLive ? "Ethernet · Read only" : "Panel preview"')
        .replace('"Preview"', 'browserLive ? "--" : "Preview"')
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
  const pair = inject(readFileSync(resolve(root, 'host/plc/pair.cpp'), 'utf8'), [
    ['exchange(*this,now,transport);', 'if (!browserLive) exchange(*this,now,transport);'],
  ]).replace(/^API\((?!page\)|brightness\))\w+\) /gm, '')
  writeFileSync(join(scratch, 'pair.cpp'), pair)
  const output = join(scratch, 'panel.wasm')
  execFileSync(zig, [
    'c++', '-target', 'wasm32-freestanding', '-mbulk-memory', '-std=c++14', '-O2',
    '-fno-exceptions', '-fno-rtti', '-fno-stack-protector', '-nostdlib', '-fno-sanitize=all',
    '-I' + scratch, '-I' + dirname(source), '-I' + resolve(root, 'host/browser'), '-I' + headers,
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
  assert.equal(api.initLive(), 0)
  const live = new WebAssembly.Instance(module).exports
  assert.ok(live.initLive())
  assert.equal(live.init(), 0)
  assert.equal(live.liveSize(), 212)
  assert.equal(live.liveApply(), 0)
  assert.equal(live.target(81, 166), -1)
  writeFileSync(asset, bytes)
} finally {
  assert.equal(dirname(resolve(scratch)), resolve(tmpdir()))
  rmSync(scratch, { recursive: true, force: true })
}
