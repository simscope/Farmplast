// Synthetic local UI regression. No production traffic, payroll writes or physical printing.
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { fileURLToPath, pathToFileURL } from 'node:url'
import fs from 'node:fs/promises'

const client = fileURLToPath(new URL('../', import.meta.url))
const require = createRequire(`${client}/package.json`)
const runtimeRequire = createRequire('C:/Users/Owner/.cache/codex-runtimes/codex-primary-runtime/dependencies/node/package.json')
const { chromium } = runtimeRequire('playwright')
const { createServer } = await import(pathToFileURL(require.resolve('vite')).href)
const appOrigin = 'http://127.0.0.1:4191'
const apiOrigin = 'http://127.0.0.1:4192'
const output = fileURLToPath(new URL('../../.private-work/manual-check-browser/', import.meta.url))
await fs.mkdir(output, { recursive: true })
process.env.VITE_SUPABASE_URL = apiOrigin
process.env.VITE_SUPABASE_ANON_KEY = 'synthetic-public-key'

const server = await createServer({ root: client, server: { host: '127.0.0.1', port: 4191, strictPort: true } })
await server.listen()
const browser = await chromium.launch({ headless: true, channel: 'msedge' })
const context = await browser.newContext({ viewport: { width: 1440, height: 1000 }, timezoneId: 'America/New_York', serviceWorkers: 'block' })
const state = { errors: [], unexpected: [], mutations: [], requests: [], checks: [] }
let holdNextFont = false, fontStarted, releaseFont
const heldFontStarted = new Promise(resolve => { fontStarted=resolve })
const heldFontRelease = new Promise(resolve => { releaseFont=resolve })
const adminId = '00000000-0000-4000-8000-000000000001'
const employeeId = '00000000-0000-4000-8000-000000000101'
const user = { id: adminId, aud: 'authenticated', role: 'authenticated', email: 'synthetic@example.invalid', user_metadata: { role: 'admin' } }
const token = [Buffer.from('{"alg":"HS256"}').toString('base64url'), Buffer.from(JSON.stringify({ sub: adminId, exp: 4102444800 })).toString('base64url'), 'synthetic'].join('.')
const employee = { id: employeeId, employee_number: 1, first_name: 'Synthetic', last_name: 'Worker', active: true, hire_date: '2026-01-01', plant_location: 'NJ', position: 'worker', pay_type: 'hourly', hourly_rate: 20, employer_form: 'W2', zkt_enabled: false, shift_type: 'day' }
await context.addInitScript(({ token, user }) => {
  window.__syntheticPrintCalls = 0
  window.print = () => { window.__syntheticPrintCalls++ }
  if (location.origin === 'http://127.0.0.1:4191') localStorage.setItem('sb-127-auth-token', JSON.stringify({ access_token: token, refresh_token: 'synthetic', expires_at: 4102444800, expires_in: 3600, token_type: 'bearer', user }))
}, { token, user })
context.on('page', page => page.on('pageerror', error => state.errors.push(error.message)))
await context.routeWebSocket('**/*', socket => socket.url().startsWith(`${appOrigin.replace('http:', 'ws:')}/`) ? socket.connectToServer() : socket.close())
await context.route('**/*', async route => {
  const request = route.request(), url = new URL(request.url()), method = request.method()
  if (url.origin === appOrigin && !url.pathname.startsWith('/api/')) {
    if (holdNextFont && /MICRE13B\.ttf$/.test(url.pathname)) {
      holdNextFont=false; fontStarted(); await heldFontRelease
      try { await route.continue() } catch { /* Early popup closure aborts this fetch. */ }
      return
    }
    return route.continue()
  }
  if (![appOrigin, apiOrigin].includes(url.origin)) { state.unexpected.push(url.origin); return route.abort() }
  const headers = { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*', 'access-control-allow-methods': 'GET,POST,OPTIONS' }
  if (method === 'OPTIONS') return route.fulfill({ status: 204, headers })
  const resource = url.pathname.split('/').at(-1)
  // These existing RPCs only read dashboard feature availability.
  const readRpc = ['employee_feature_flags_status', 'employee_archive_capabilities'].includes(resource)
  state.requests.push({ resource, method })
  if (!['GET', 'HEAD'].includes(method) && !readRpc) {
    state.mutations.push({ resource, method })
    return route.fulfill({ status: 500, headers, contentType: 'application/json', body: JSON.stringify({ message: 'Manual checks must not write payroll or employee data.' }) })
  }
  let data = []
  if (url.pathname.includes('/auth/')) data = user
  else if (resource === 'profiles') data = [{ id: adminId, role: 'admin', full_name: 'Synthetic Admin' }]
  else if (resource === 'employee_feature_flags_status') data = { former_employees_archive_readonly: true, employee_terminate: false, employee_rehire: false, employee_number_reuse: false }
  else if (resource === 'employee_archive_capabilities') data = { lifecycle: false }
  else if (['employees', 'v_employee_current_presence'].includes(resource)) data = [employee]
  else if (url.pathname.startsWith('/api/')) data = { records: [], assignments: [], group_assignments: [], next_offset: null }
  if (request.headers().accept?.includes('vnd.pgrst.object') && Array.isArray(data)) data = data[0] || null
  return route.fulfill({ status: 200, headers, contentType: 'application/json', body: JSON.stringify(data) })
})

const page = await context.newPage()
page.setDefaultTimeout(15000)
await page.clock.setFixedTime(new Date('2026-12-05T17:00:00Z'))
const blankButton = () => page.getByRole('button', { name: 'Blank check', exact: true })
const dialog = () => page.getByRole('dialog', { name: 'Blank check', exact: true })
const words = () => dialog().getByLabel('Amount in words', { exact: true }).evaluate(el => 'value' in el ? el.value : el.textContent)
const formField = label => dialog().getByLabel(label, { exact: true })
const open = async () => { await blankButton().click(); await dialog().waitFor() }
async function printPopup() {
  const opened = context.waitForEvent('page')
  await dialog().getByRole('button', { name: 'Print check', exact: true }).click()
  const popup = await opened
  popup.setDefaultTimeout(15000)
  await popup.locator('.payroll-check-stock').waitFor()
  try {
    await popup.waitForFunction(() => window.__syntheticPrintCalls === 1, null, {timeout:25000})
  } catch (error) {
    const detail = popup.isClosed() ? {closed:true,appBody:await page.locator('body').innerText()} : await popup.evaluate(() => ({
      body: document.body.innerText, visibility: document.visibilityState, baseURI:document.baseURI, readyState:document.readyState, url:location.href,
      printCalls: window.__syntheticPrintCalls, printSource: window.print.toString(),
      fonts: [...document.fonts].map(font => ({family:font.family,status:font.status})),
      fontStatus: document.fonts.status,
      styles: [...document.querySelectorAll('style')].map(style=>style.textContent).filter(text=>text.includes('@font-face')),
      resources: performance.getEntriesByType('resource').map(resource => ({name:resource.name,duration:resource.duration})),
    }))
    await fs.writeFile(`${output}/popup-failure.json`, JSON.stringify(detail, null, 2))
    throw error
  }
  return popup
}
async function checkPageGeometry(popup) {
  const geometry = await popup.locator('.print-payroll-sheet').evaluate(el => ({ width: el.getBoundingClientRect().width, height: el.getBoundingClientRect().height }))
  const stock = await popup.locator('.payroll-check-stock').evaluate(el => ({ width: el.getBoundingClientRect().width, height: el.getBoundingClientRect().height }))
  assert.ok(Math.abs(geometry.width - 816) < 1, `Expected Letter width, got ${geometry.width}`)
  assert.ok(Math.abs(geometry.height - 1056) < 1, `Expected Letter height, got ${geometry.height}`)
  assert.ok(Math.abs(stock.width - 816) < 1)
  assert.ok(Math.abs(stock.height - 336) < 1)
  assert.equal(await popup.locator('input,button,textarea,select').count(), 0, 'Printed document must contain only the check')
}

try {
  await page.goto(`${appOrigin}/dashboard`)
  await page.getByRole('heading', { name: 'Payroll report', exact: true }).waitFor()
  await blankButton().waitFor()
  const headerButton = await blankButton().boundingBox()
  const heading = await page.getByRole('heading', { name: 'Payroll report', exact: true }).boundingBox()
  assert.ok(Math.abs(headerButton.y - heading.y) < 60, 'Blank check belongs in the Payroll report header')
  await page.screenshot({ path: `${output}/dashboard-desktop.png`, fullPage: true })
  await open()
  assert.equal(await formField('Pay to').inputValue(), '')
  assert.equal(await formField('Amount ($)').inputValue(), '')
  assert.equal(await formField('Check number').inputValue(), '')
  assert.equal(await formField('Date').inputValue(), '2026-12-05')
  assert.equal(await words(), '')
  assert.equal((await dialog().locator('.payroll-check-stock').innerText()).includes('Zero dollars'), false)
  await dialog().getByRole('button', { name: 'Print check', exact: true }).click()
  await dialog().getByRole('alert').first().waitFor()
  state.checks.push('Empty form shows validation without creating a payroll record')

  await formField('Pay to').fill('Vendor <Special> & Co')
  await formField('Check number').fill('000123')
  await formField('Date').fill('2026-12-07')
  await formField('Memo').fill('Equipment reimbursement')
  await formField('Amount ($)').fill('-1')
  await dialog().getByRole('button', { name: 'Print check', exact: true }).click()
  await dialog().getByRole('alert').first().waitFor()
  await formField('Amount ($)').fill('1234.56')
  const expected = 'One thousand two hundred thirty-four dollars and 56/100'
  assert.equal(await words(), expected)
  await page.screenshot({ path: `${output}/manual-check-desktop.png`, fullPage: true })
  const requestsBeforePrint = state.requests.length
  const popup = await printPopup()
  await popup.getByText(expected, { exact: true }).waitFor()
  await popup.getByText('Vendor <Special> & Co', { exact: true }).waitFor()
  await popup.getByText('Equipment reimbursement', { exact: true }).waitFor()
  assert.equal(await popup.getByText('000123', { exact: true }).count(), 1)
  assert.ok((await popup.locator('.payroll-micr').innerText()).includes('000123'))
  assert.match(await popup.locator('body').innerText(), /12\/7\/26/)
  assert.equal(await popup.locator('special').count(), 0, 'Payee text must not become markup')
  const numeric = await popup.locator('.payroll-check-stock').innerText()
  assert.match(numeric.replace(/\s+/g, ''), /\$1,?23456/)
  assert.equal(/EMPLOYEE COPY|EMPLOYER COPY|Gross Pay|Federal Income Tax/.test(numeric), false)
  await checkPageGeometry(popup)
  await popup.emulateMedia({ media: 'print' })
  await popup.screenshot({ path: `${output}/printed-check.png`, fullPage: true })
  assert.equal(state.requests.length, requestsBeforePrint, 'Printing a manual check must not call a backend')
  await popup.close()
  state.checks.push('Amount words update automatically and printed check preserves payee/date/memo/leading zeroes')
  state.checks.push('Letter page and 88.9 mm check stock print without payroll stubs or controls')

  await formField('Amount ($)').fill('1234,56')
  assert.equal(await words(), expected)
  const longPayee = 'Worldwide Equipment and Machinery Services '.repeat(3).slice(0, 100)
  await formField('Pay to').fill(longPayee)
  await formField('Amount ($)').fill('999999999.99')
  const maximumWords = await words()
  assert.match(maximumWords, /^Nine hundred ninety-nine million/)
  assert.match(maximumWords, /99\/100$/)
  const maximumPopup = await printPopup()
  for (const text of [longPayee, maximumWords]) {
    const fit = await maximumPopup.getByText(text, { exact: true }).evaluate(el => ({ scroll: el.scrollWidth, width: el.clientWidth }))
    assert.ok(fit.scroll <= fit.width + 1, `Check text clipped: ${JSON.stringify(fit)}`)
  }
  await maximumPopup.emulateMedia({ media: 'print' })
  await maximumPopup.screenshot({ path: `${output}/printed-maximum.png`, fullPage: true })
  await maximumPopup.close()
  state.checks.push('Comma decimals and maximum amount stay exact; long payee and amount words fit')

  holdNextFont=true
  const earlyPopupOpened=context.waitForEvent('page')
  await dialog().getByRole('button',{name:'Print check',exact:true}).click()
  const earlyPopup=await earlyPopupOpened
  await Promise.race([heldFontStarted,new Promise((_,reject)=>setTimeout(()=>reject(Error('Font preparation did not start')),5000))])
  assert.equal(await formField('Pay to').isDisabled(),true,'Check fields freeze while the print snapshot is preparing')
  await earlyPopup.close()
  await dialog().getByRole('button',{name:'Print check',exact:true}).waitFor()
  assert.equal(await formField('Pay to').isEnabled(),true,'Closing preparation must release the check form')
  releaseFont()
  state.checks.push('Closing print preparation releases the form without leaving it busy')

  await page.keyboard.press('Escape')
  await dialog().waitFor({ state: 'hidden' })
  assert.equal(await blankButton().evaluate(el => el === document.activeElement), true)
  await open()
  assert.equal(await formField('Pay to').inputValue(), '')
  assert.equal(await formField('Amount ($)').inputValue(), '')
  await page.keyboard.press('Escape')
  await page.setViewportSize({ width: 390, height: 844 })
  await blankButton().waitFor()
  const mobileButton = await blankButton().boundingBox()
  assert.ok(mobileButton.x >= 0 && mobileButton.x + mobileButton.width <= 390, 'Mobile header button must fit the viewport')
  await open()
  const mobileDialog = await dialog().boundingBox()
  assert.ok(mobileDialog.x >= 0 && mobileDialog.x + mobileDialog.width <= 390)
  await formField('Pay to').fill('Mobile vendor')
  await formField('Amount ($)').fill('0.01')
  assert.equal(await words(), 'Zero dollars and 01/100')
  await page.screenshot({ path: `${output}/manual-check-mobile.png`, fullPage: true })
  state.checks.push('Escape restores focus; new check starts empty; mobile form and one-cent wording work')
  assert.deepEqual(state.errors, [])
  assert.deepEqual(state.unexpected, [])
  assert.deepEqual(state.mutations, [])
  const summary = { passed: true, mode: 'local synthetic UI; no physical printing', checks: state.checks, backendMutations: state.mutations.length }
  await fs.writeFile(`${output}/summary.json`, JSON.stringify(summary, null, 2) + '\n')
  await Promise.all(['failure.json','failure.png','popup-failure.json'].map(name=>fs.rm(`${output}/${name}`,{force:true})))
  console.log(JSON.stringify(summary, null, 2))
} catch (error) {
  await page.screenshot({ path: `${output}/failure.png`, fullPage: true }).catch(() => {})
  await fs.writeFile(`${output}/failure.json`, JSON.stringify({ error: error.message, state, body: (await page.locator('body').innerText()).slice(-10000) }, null, 2))
  throw error
} finally {
  await context.close()
  await browser.close()
  await server.close()
}
