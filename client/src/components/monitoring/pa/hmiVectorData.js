// The SVG renderer consumes copies of confirmed values, drawing operations
// and hit areas. Never retain a reference into the panel across renders.
const utf8 = new TextDecoder()
const commandNames = new WeakMap()
const anchors = ['start', 'middle', 'end']
const colors = new Map()

function color(rgb565) {
  if (rgb565 < 0) return null
  if (!colors.has(rgb565)) {
    const red = Math.round((rgb565 >> 11) * 255 / 31)
    const green = Math.round(((rgb565 >> 5) & 63) * 255 / 63)
    const blue = Math.round((rgb565 & 31) * 255 / 31)
    const hex = (red << 16) | (green << 8) | blue
    colors.set(rgb565, '#' + hex.toString(16).padStart(6, '0'))
  }
  return colors.get(rgb565)
}

export function readTargets(panel) {
  const buffer = panel.memory.buffer
  if (!commandNames.has(panel)) {
    const bytes = new Uint8Array(buffer, panel.actions(), panel.actionsSize())
    commandNames.set(panel, utf8.decode(bytes).split(','))
  }
  const names = commandNames.get(panel)
  const targets = []
  const hits = new Int32Array(buffer, panel.hitAreas(), panel.hitCount() * 6)
  for (let i = 0; i < hits.length; i += 6) {
    const [x, y, w, h, id, arg] = hits.subarray(i, i + 6)
    // Exclude hidden control rows, including the panel stop key below a dialog.
    if (panel.target(x + (w >> 1), y + (h >> 1)) < 0) continue
    targets.push({ x, y, w, h, cmd: names[id], arg })
  }
  return targets
}

export function readDialog(panel) {
  const count = panel.shapeCount()
  if (count < 0) throw new Error('HMI drawing exceeded capacity')
  const buffer = panel.memory.buffer
  const list = new Int32Array(buffer, panel.shapes(), count * 8)
  const labels = panel.labels()
  const shapes = []
  for (let i = 0; i < list.length; i += 8) {
    const [x, y, tint, a, b, c, d, offset] = list.subarray(i, i + 8)
    if (offset < 0) {
      shapes.push({ kind: 'rect', x, y, w: a, h: b, r: c, fill: color(tint), stroke: color(d) })
    } else {
      const text = utf8.decode(new Uint8Array(buffer, labels + offset, d))
      shapes.push({ kind: 'text', x, y, text, size: a, color: color(tint), align: anchors[b], maxWidth: c })
    }
  }
  return { page: panel.page(), unit: panel.unit(), shapes, targets: readTargets(panel) }
}

export function readFlowState(panel) {
  const row = (pointer, size) => new Int32Array(panel.memory.buffer, pointer, size)
  const [online, configured, valid, outputsOk, outputMask, inputs, active, cycle, autoRoute,
    manualRoute, manualPump, tankQueued, reason, pumpOn, endless, alerts] = row(panel.signals(), 16)
  const level = index => {
    const value = panel.level(index)
    return value >= 0 && value <= 100 ? value : null
  }
  function receiver(index) {
    const [enabled, fill, dump, dumping, permit, left, low, high, source, autoFill] = row(panel.receiver(index), 10)
    const filling = index === autoRoute
    const part = {
      enabled: configured ? !!enabled : null,
      fill: configured ? fill : null, dump: configured ? dump : null,
      remaining: filling || dumping ? left : 0,
      filling, dumping: !!dumping, permit: valid ? !!permit : null, manual: index === manualRoute,
    }
    if (index !== 4) return part
    return { ...part, level: level(index), low: configured ? low : null, high: configured ? high : null,
      source: configured ? source : null, autoFill: configured ? !!autoFill : null }
  }
  function mixer(index) {
    const [enabled, fill, dump, phase, remaining, source, minutes, ...recipe] = row(panel.mixer(index), 10)
    return {
      enabled: configured ? !!enabled : null,
      fill: configured ? fill : null, dump: configured ? dump : null,
      phase, remaining, dumping: phase === 4,
      source: configured ? source : null, minutes: configured ? minutes : null,
      recipe: configured ? recipe : [0, 0, 0],
    }
  }
  return {
    online: !!online, configured: !!configured, valid: !!valid, outputsOk: !!outputsOk,
    outputMask, inputs, active: !!active, cycle: !!cycle, pumpOn: !!pumpOn,
    route: manualRoute >= 0 ? manualRoute : autoRoute,
    manual: manualRoute >= 0, manualPump: !!manualPump, tankQueued: !!tankQueued,
    reason, endless: configured ? !!endless : null, alerts,
    machines: [0, 1, 2, 3].map(receiver), tank: receiver(4),
    silos: [0, 1, 2, 3].map(index => ({ level: level(index) })),
    mixers: [0, 1, 2].map(mixer),
  }
}
