import test from 'node:test'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { createPwaInstallController, installPlatform } from '../src/utils/pwaInstall.mjs'

function environment({ standalone = false, appleStandalone = false } = {}) {
  const win = new EventTarget()
  const media = new EventTarget()
  media.matches = standalone
  win.navigator = { standalone: appleStandalone }
  win.matchMedia = () => media
  return { win, media }
}

function offer(win, { outcome = 'accepted', prompt = async () => ({ outcome }) } = {}) {
  const event = new Event('beforeinstallprompt', { cancelable: true })
  event.prompt = prompt
  event.userChoice = Promise.resolve({ outcome })
  win.dispatchEvent(event)
  return event
}

test('native installation needs a captured one-use prompt and accepted is not installed', async () => {
  const { win } = environment()
  const controller = createPwaInstallController(win)
  const updates = []
  controller.subscribe(() => updates.push(controller.getSnapshot()))
  assert.equal(await controller.prompt(), null)
  let prompts = 0
  const event = offer(win, { prompt: () => { prompts++; return Promise.resolve() } })
  assert.equal(event.defaultPrevented, true)
  assert.equal(controller.getSnapshot().canPrompt, true)
  const result = controller.prompt()
  // The browser method is invoked during the original click, before any await.
  assert.equal(prompts, 1)
  assert.equal(controller.getSnapshot().busy, true)
  assert.equal(await controller.prompt(), null)
  assert.equal(await result, 'accepted')
  assert.equal(controller.getSnapshot().installed, false)
  assert.equal(controller.getSnapshot().outcome, 'accepted')
  assert.equal(await controller.prompt(), null)
  assert.ok(updates.length >= 3)
  win.dispatchEvent(new Event('appinstalled'))
  assert.equal(controller.getSnapshot().installed, true)
  assert.equal(controller.getSnapshot().canPrompt, false)
  assert.equal(offer(win).defaultPrevented, false)
  controller.stop()
})

test('dismissal and browser failures remain uninstalled and can receive a fresh prompt', async () => {
  const { win } = environment()
  const controller = createPwaInstallController(win)
  offer(win, { outcome: 'dismissed' })
  assert.equal(await controller.prompt(), 'dismissed')
  assert.equal(controller.getSnapshot().installed, false)
  offer(win, { prompt: async () => { throw Error('Browser refused') } })
  assert.equal(await controller.prompt(), 'error')
  assert.equal(controller.getSnapshot().error, true)
  assert.equal(controller.getSnapshot().busy, false)
  assert.equal(controller.getSnapshot().installed, false)
  offer(win)
  assert.equal(controller.getSnapshot().error, false)
  assert.equal(controller.getSnapshot().canPrompt, true)
  controller.stop()
  assert.equal(offer(win).defaultPrevented, false)
})

test('standalone detection covers desktop, iPhone and display mode changes', () => {
  for (const options of [{ standalone: true }, { appleStandalone: true }]) {
    const { win } = environment(options)
    const controller = createPwaInstallController(win)
    assert.equal(controller.getSnapshot().installed, true)
    assert.equal(offer(win).defaultPrevented, false)
    controller.stop()
  }
  const { win, media } = environment()
  const controller = createPwaInstallController(win)
  media.matches = true
  media.dispatchEvent(new Event('change'))
  assert.equal(controller.getSnapshot().installed, true)
  controller.stop()
})

test('installation guidance detects iPhone, desktop-mode iPad, Android and Mac', () => {
  assert.equal(installPlatform({ userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 26_0 like Mac OS X)' }), 'ios')
  assert.equal(installPlatform({ platform: 'MacIntel', maxTouchPoints: 5, userAgent: 'Macintosh' }), 'ios')
  assert.equal(installPlatform({ userAgent: 'Mozilla/5.0 (Linux; Android 16)' }), 'android')
  assert.equal(installPlatform({ userAgent: 'Mozilla/5.0 (Macintosh; Intel Mac OS X)' }), 'mac')
  assert.equal(installPlatform({ userAgent: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64)' }), 'desktop')
})

test('manifest installs the entire site and all branded icon assets have declared dimensions', async () => {
  const publicFile = path => new URL('../public/' + path, import.meta.url)
  const manifest = JSON.parse(await readFile(publicFile('manifest.webmanifest'), 'utf8'))
  assert.equal(manifest.id, '/')
  assert.equal(manifest.start_url, '/')
  assert.equal(manifest.scope, '/')
  assert.equal(manifest.display, 'standalone')
  assert.equal(manifest.name, 'Farmplast')
  for (const icon of [...manifest.icons, { src: '/icons/farmplast-apple-180-v1.png', sizes: '180x180' }]) {
    const png = await readFile(publicFile(icon.src.slice(1)))
    assert.equal(png.toString('hex', 0, 8), '89504e470d0a1a0a')
    const [width, height] = icon.sizes.split('x').map(Number)
    assert.equal(png.readUInt32BE(16), width)
    assert.equal(png.readUInt32BE(20), height)
  }
  const html = await readFile(new URL('../index.html', import.meta.url), 'utf8')
  assert.match(html, /rel="manifest" href="\/manifest.webmanifest"/)
  assert.match(html, /apple-touch-icon.*farmplast-apple-180-v1.png/)
  assert.match(html, /<title>Farmplast<\/title>/)
  assert.doesNotMatch(html, /vite\.svg/)
})
