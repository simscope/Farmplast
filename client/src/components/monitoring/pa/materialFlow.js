import { mixerDisplay, siloDisplay } from './panelDisplay.js'

// Keep the native panel's fixed slot order. Unknown and measured zero are distinct.
export function materialFlowReadings(plant) {
  const silos = plant.barrels.map(siloDisplay)
  const mixers = plant.mixers.map(mixerDisplay)
  const levels = silos.map(silo => silo.level === null ? -1 : Math.round(silo.level))
  const alarms = silos.reduce((mask, silo, i) => silo.alarm ? mask | (1 << i) : mask, 0)
  const feedback = mixers.map(mixer => mixer.alarm === 'FAULT' ? 3
    : mixer.status === 'RUNNING' ? 2 : mixer.status === 'STOPPED' ? 1 : 0)
  const description = [
    'Material Flow, HMI v8.2. Four machines, a central tank, two pumps and a crusher.',
    ...levels.map((level, i) => `Silo ${i + 1}: ${level < 0 ? 'No data' : level + '%'}${silos[i].alarm ? ', alarm' : ''}.`),
    ...feedback.map((state, i) => `Mixer ${i + 1}: ${['No data', 'Stopped', 'Running', 'Fault'][state]}.`),
  ].join(' ')
  return { values: [...levels, alarms, ...feedback], description }
}

export function paintMaterialFlow(canvas, panel, values) {
  const offset = panel.render(...values)
  if (!offset) throw new Error('Invalid HMI artwork')
  const context = canvas.getContext('2d', { alpha: false })
  const image = context.createImageData(canvas.width, canvas.height)
  const pixels = new Uint16Array(panel.memory.buffer, offset, canvas.width * canvas.height)
  // The physical display uses RGB565. Match its preview's channel scaling.
  for (let i = 0, j = 0; i < pixels.length; i++) {
    const pixel = pixels[i]
    image.data[j++] = (pixel >> 11) * 255 / 31
    image.data[j++] = ((pixel >> 5) & 63) * 255 / 63
    image.data[j++] = (pixel & 31) * 255 / 31
    image.data[j++] = 255
  }
  context.putImageData(image, 0, 0)
}
