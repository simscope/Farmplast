// Synthetic preview only. No database, printer, or external connections.
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { createServer } from 'vite'

const require = createRequire(import.meta.url)
const runtime = createRequire(join(homedir(),'.cache/codex-runtimes/codex-primary-runtime/dependencies/node/package.json'))
const { chromium } = (() => {
  try { return require('playwright') } catch { return runtime('playwright') }
})()
process.env.VITE_SUPABASE_URL = 'http://127.0.0.1:1'
process.env.VITE_SUPABASE_ANON_KEY = 'fixture'
process.env.VITE_PAYROLL_STANDBY = '0'
const root = fileURLToPath(new URL('../',import.meta.url))
const port = 47987, origin = 'http://127.0.0.1:' + port
const server = await createServer({ root,cacheDir:'node_modules/.vite-last-check',server:{ host:'127.0.0.1',port,strictPort:true } })
let browser
try {
  await server.listen()
  browser = await chromium.launch({ headless:true,channel:process.env.PLAYWRIGHT_CHANNEL || 'msedge' })
  const context = await browser.newContext({ timezoneId:'Asia/Tokyo',serviceWorkers:'block' })
  const errors = []
  await context.route('**/*',route=>{
    if (new URL(route.request().url()).origin === origin) return route.continue()
    errors.push('Unexpected external request')
    return route.abort()
  })
  await context.addInitScript(()=>{ window.print = ()=>{ throw Error('Unexpected print') } })
  const page = await context.newPage()
  page.setDefaultTimeout(12000)
  page.on('pageerror',error=>errors.push(error.message))
  const url = origin+'/tests/fixtures/last-check-preview.html'
  await page.goto(url)
  const pages = page.locator('.dashboard-selected-check-page')
  const history = index=>pages.nth(index).locator('[data-last-payroll-check]')
  await history(0).filter({hasText:'15991'}).waitFor()
  const text = await history(0).innerText()
  for (const expected of ['$1,234.56','12/21/2026','9:45','12/14/2026','12/20/2026']) assert.ok(text.includes(expected),text)
  assert.match(await history(1).innerText(),/No previously printed check/)
  assert.equal(await history(2).count(),2)
  for (const [worker,share] of [['Alpha','$400.00'],['Beta','$500.00']]) {
    const record = await history(2).filter({hasText:worker}).innerText()
    for (const expected of ['15992',share,'$900.00']) assert.ok(record.includes(expected),record)
  }
  assert.equal(await history(3).count(),0,'A saved copy should not show the new-check comparison')
  const amount = pages.nth(0).getByRole('spinbutton')
  assert.equal(await amount.inputValue(),'700.00')
  assert.equal(await page.getByLabel('Date for Individual',{exact:true}).inputValue(),'2026-12-28')
  await amount.fill('655.70')
  assert.equal(await history(0).innerText(),text)
  assert.equal(await page.locator('.print-payroll-sheet').filter({hasText:'15991'}).count(),0)
  const calls = await page.evaluate(()=>window.fixtureCalls)
  assert.equal(calls.filter(c=>c.name==='reserve_check_number').length,3)
  assert.equal(calls.filter(c=>c.name==='get_last_payroll_checks').length,1)
  assert.equal(calls.length,4)
  await page.emulateMedia({media:'print'})
  assert.equal(await page.locator('[data-last-payroll-check]:visible').count(),0)
  await page.emulateMedia({media:'screen'})
  await page.goto(url+'?retry')
  await pages.first().getByText(/Previous check unavailable/).waitFor()
  assert.equal(await page.getByRole('button',{name:'Print new originals'}).isEnabled(),true)
  await pages.first().getByRole('button',{name:'Retry',exact:true}).click()
  await history(0).filter({hasText:'15991'}).waitFor()
  const retried = await page.evaluate(()=>window.fixtureCalls)
  assert.equal(retried.filter(c=>c.name==='reserve_check_number').length,3)
  assert.equal(retried.filter(c=>c.name==='get_last_payroll_checks').length,2)
  assert.deepEqual(errors,[])
  console.log('PASS draft-only history, NY date, individual, first and company checks, hidden in print, retry without new numbers')
} finally {
  await browser?.close()
  await server.close()
}
