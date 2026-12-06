// Synthetic local UI regression. No production traffic or physical printing.
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { fileURLToPath, pathToFileURL } from 'node:url'
import fs from 'node:fs/promises'

const client = fileURLToPath(new URL('../', import.meta.url))
const require = createRequire(`${client}/package.json`)
const runtimeRequire = createRequire('C:/Users/Owner/.cache/codex-runtimes/codex-primary-runtime/dependencies/node/package.json')
const { chromium } = runtimeRequire('playwright')
const { createServer } = await import(pathToFileURL(require.resolve('vite')).href)
const appOrigin = 'http://127.0.0.1:4191', apiOrigin = 'http://127.0.0.1:4192'
const output = fileURLToPath(new URL('../../.private-work/manual-check-browser/', import.meta.url))
await fs.mkdir(output, { recursive: true })
process.env.VITE_SUPABASE_URL = apiOrigin
process.env.VITE_SUPABASE_ANON_KEY = 'synthetic-public-key'
const server = await createServer({ root: client, server: { host: '127.0.0.1', port: 4191, strictPort: true } })
await server.listen()
const browser = await chromium.launch({ headless: true, channel: 'msedge' })
const context = await browser.newContext({ viewport: { width: 1440, height: 1000 }, timezoneId: 'America/New_York', serviceWorkers: 'block' })
const state = { errors: [], unexpected: [], mutations: [], requests: [], checks: [], ledger: [], issueCalls: [], counter: 15000, loseNextIssue: false, holdNextIssue: false }
const deferred = () => { let resolve; const promise = new Promise(done => { resolve = done }); return { promise, resolve } }
let holdNextFont = false
let heldFontStarted = deferred(), heldFontRelease = deferred(), heldIssueStarted = deferred(), heldIssueRelease = deferred()
const adminId = '00000000-0000-4000-8000-000000000001', employeeId = '00000000-0000-4000-8000-000000000101'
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
      holdNextFont = false; heldFontStarted.resolve(); await heldFontRelease.promise
      try { await route.continue() } catch { /* Closing preparation aborts this local font fetch. */ }
      return
    }
    return route.continue()
  }
  if (![appOrigin, apiOrigin].includes(url.origin)) { state.unexpected.push(url.origin); return route.abort() }
  const headers = { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*', 'access-control-allow-methods': 'GET,POST,OPTIONS' }
  if (method === 'OPTIONS') return route.fulfill({ status: 204, headers })
  const resource = url.pathname.split('/').at(-1)
  const respond = (data, status = 200) => route.fulfill({ status, headers, contentType: 'application/json', body: JSON.stringify(data) })
  state.requests.push({ resource, method })
  if (resource === 'issue_manual_check' && method === 'POST') {
    const payload = JSON.parse(request.postData())
    state.issueCalls.push(structuredClone(payload))
    const canonical = { payee: String(payload.p_payee).trim(), pay_date: payload.p_pay_date, amount_cents: Number(payload.p_amount_cents), memo: String(payload.p_memo ?? '').trim() }
    let row = state.ledger.find(row => row.request_id === payload.p_request_id)
    if (row && Object.keys(canonical).some(key => row[key] !== canonical[key])) return respond({ message: 'Request UUID already belongs to another immutable check.', code: '23514' }, 409)
    if (!row) {
      row = { id: crypto.randomUUID(), request_id: payload.p_request_id, check_number: ++state.counter, ...canonical, created_by: adminId, created_at: new Date(Date.UTC(2026, 11, 5, 17, 0, state.ledger.length)).toISOString() }
      state.ledger.push(row)
    }
    if (state.holdNextIssue) { state.holdNextIssue = false; heldIssueStarted.resolve(); await heldIssueRelease.promise }
    if (state.loseNextIssue) { state.loseNextIssue = false; return respond({ message: 'Synthetic response lost after the check was committed.', code: 'FIXTURE_LOST_RESPONSE' }, 503) }
    return respond(row)
  }
  const readRpc = ['employee_feature_flags_status', 'employee_archive_capabilities'].includes(resource)
  if (!['GET', 'HEAD'].includes(method) && !readRpc) {
    state.mutations.push({ resource, method })
    return respond({ message: 'Manual checks must not modify employee or payroll history.' }, 500)
  }
  let data = []
  if (url.pathname.includes('/auth/')) data = user
  else if (resource === 'profiles') data = [{ id: adminId, role: 'admin', full_name: 'Synthetic Admin' }]
  else if (resource === 'employee_feature_flags_status') data = { former_employees_archive_readonly: true, employee_terminate: false, employee_rehire: false, employee_number_reuse: false }
  else if (resource === 'employee_archive_capabilities') data = { lifecycle: false }
  else if (['employees', 'v_employee_current_presence'].includes(resource)) data = [employee]
  else if (resource === 'manual_checks') data = [...state.ledger].reverse().filter(row => !url.searchParams.get('id') || url.searchParams.get('id') === `eq.${row.id}`).slice(0, 20)
  else if (url.pathname.startsWith('/api/')) data = { records: [], assignments: [], group_assignments: [], next_offset: null }
  if (request.headers().accept?.includes('vnd.pgrst.object') && Array.isArray(data)) data = data[0] || null
  return respond(data)
})

const page = await context.newPage()
page.setDefaultTimeout(15000)
await page.clock.setFixedTime(new Date('2026-12-05T17:00:00Z'))
const blankButton = () => page.getByRole('button', { name: 'Blank check', exact: true })
const dialog = () => page.getByRole('dialog', { name: 'Blank check', exact: true })
const formField = label => dialog().getByLabel(label, { exact: true })
const words = () => formField('Amount in words').evaluate(el => el.value)
const open = async () => { await blankButton().click(); await dialog().waitFor() }
const waitUntil = (promise, message) => Promise.race([promise, new Promise((_, reject) => setTimeout(() => reject(Error(message)), 5000))])
async function fillCheck({ payee = 'Vendor <Special> & Co', date = '2026-12-07', amount = '1234.56', memo = 'Equipment reimbursement' } = {}) {
  await formField('Pay to').fill(payee)
  await formField('Date').fill(date)
  await formField('Amount ($)').fill(amount)
  await formField('Memo').fill(memo)
}
async function openedPopup(name = 'Print check') {
  const opened = context.waitForEvent('page')
  await dialog().getByRole('button', { name, exact: true }).click()
  const popup = await opened
  popup.setDefaultTimeout(15000)
  return popup
}
async function printPopup(name = 'Print check') {
  const popup = await openedPopup(name)
  try {
    await popup.locator('.payroll-check-stock').waitFor()
    await popup.waitForFunction(() => window.__syntheticPrintCalls === 1, null, { timeout: 25000 })
  } catch (error) {
    const detail = popup.isClosed() ? { closed: true, appBody: await page.locator('body').innerText() } : await popup.evaluate(() => ({ body: document.body.innerText, baseURI: document.baseURI, printCalls: window.__syntheticPrintCalls, fonts: [...document.fonts].map(font => ({ family: font.family, status: font.status })) }))
    await fs.writeFile(`${output}/popup-failure.json`, JSON.stringify(detail, null, 2))
    throw error
  }
  return popup
}
async function checkPageGeometry(popup) {
  const geometry = await popup.locator('.print-payroll-sheet').evaluate(el => ({ width: el.getBoundingClientRect().width, height: el.getBoundingClientRect().height }))
  const stock = await popup.locator('.payroll-check-stock').evaluate(el => ({ width: el.getBoundingClientRect().width, height: el.getBoundingClientRect().height }))
  assert.ok(Math.abs(geometry.width - 816) < 1 && Math.abs(geometry.height - 1056) < 1)
  assert.ok(Math.abs(stock.width - 816) < 1 && Math.abs(stock.height - 336) < 1)
  assert.equal(await popup.locator('input,button,textarea,select').count(), 0)
}
async function assertCheckNumber(popup, number) {
  await popup.getByText(String(number), { exact: true }).waitFor()
  assert.ok((await popup.locator('.payroll-micr').innerText()).includes(String(number)))
  assert.equal(await formField('Check number').inputValue(), String(number))
}
async function newCheck() {
  await dialog().getByRole('button', { name: 'New check', exact: true }).click()
  assert.equal(await formField('Pay to').inputValue(), '')
  assert.equal(await formField('Amount ($)').inputValue(), '')
  assert.equal(await formField('Check number').inputValue(), '')
}

try {
  await page.goto(`${appOrigin}/dashboard`)
  await page.getByRole('heading', { name: 'Payroll report', exact: true }).waitFor()
  await blankButton().waitFor()
  const headerButton = await blankButton().boundingBox(), heading = await page.getByRole('heading', { name: 'Payroll report', exact: true }).boundingBox()
  assert.ok(Math.abs(headerButton.y - heading.y) < 60)
  await page.screenshot({ path: `${output}/dashboard-desktop.png`, fullPage: true })
  await open()
  assert.equal(await formField('Pay to').inputValue(), '')
  assert.equal(await formField('Amount ($)').inputValue(), '')
  assert.equal(await formField('Check number').inputValue(), '')
  assert.equal(await formField('Check number').getAttribute('placeholder'), 'Automatic')
  assert.equal(await formField('Check number').isEditable(), false)
  assert.equal(await formField('Date').inputValue(), '2026-12-05')
  assert.equal(await words(), '')
  assert.equal(state.issueCalls.length, 0, 'Opening a blank form must not reserve a check number')
  assert.equal(state.counter, 15000)
  await dialog().getByRole('button', { name: 'Print check', exact: true }).click()
  await dialog().getByRole('alert').first().waitFor()
  assert.equal(state.issueCalls.length, 0, 'An invalid form must not reserve a check number')
  state.checks.push('Automatic readonly check number; opening or invalid data never allocates a number')

  await fillCheck({ amount: '-1' })
  await dialog().getByRole('button', { name: 'Print check', exact: true }).click()
  await dialog().getByRole('alert').first().waitFor()
  await formField('Amount ($)').fill('1234.56')
  const expected = 'One thousand two hundred thirty-four dollars and 56/100'
  assert.equal(await words(), expected)
  await page.screenshot({ path: `${output}/manual-check-desktop.png`, fullPage: true })
  const popup = await printPopup()
  await popup.getByText(expected, { exact: true }).waitFor()
  await popup.getByText('Vendor <Special> & Co', { exact: true }).waitFor()
  await popup.getByText('Equipment reimbursement', { exact: true }).waitFor()
  await assertCheckNumber(popup, 15001)
  assert.equal(state.issueCalls.length, 1)
  assert.equal(state.ledger.length, 1)
  assert.equal(state.ledger[0].amount_cents, 123456)
  assert.match(await popup.locator('body').innerText(), /12\/7\/26/)
  assert.equal(await popup.locator('special').count(), 0)
  const numeric = await popup.locator('.payroll-check-stock').innerText()
  assert.match(numeric.replace(/\s+/g, ''), /\$1,?23456/)
  assert.equal(/EMPLOYEE COPY|EMPLOYER COPY|Gross Pay|Federal Income Tax/.test(numeric), false)
  await checkPageGeometry(popup)
  await popup.emulateMedia({ media: 'print' })
  await popup.screenshot({ path: `${output}/printed-check.png`, fullPage: true })
  await popup.close()
  assert.equal(await formField('Pay to').isEditable(), false, 'Issued check details must remain frozen')
  const firstIssued = JSON.stringify(state.ledger[0])
  const reprint = await printPopup('Print again')
  await assertCheckNumber(reprint, 15001)
  await reprint.close()
  assert.equal(state.issueCalls.length, 1, 'Reprinting a saved check must not call the allocator again')
  assert.equal(JSON.stringify(state.ledger[0]), firstIssued)
  state.checks.push('First print stores canonical number 15001 and payment; reprint keeps the same immutable record and number')
  state.checks.push('Letter page and 88.9 mm check stock retain amount words, date, memo and escaping without payroll stubs')

  await page.keyboard.press('Escape')
  await dialog().waitFor({ state: 'hidden' })
  assert.equal(await blankButton().evaluate(el => el === document.activeElement), true)
  await open()
  await dialog().getByLabel('Saved manual checks', { exact: true }).selectOption(state.ledger[0].id)
  const recovered = await printPopup('Print again')
  await assertCheckNumber(recovered, 15001)
  await recovered.close()
  assert.equal(state.issueCalls.length, 1)
  state.checks.push('A saved manual check can be selected after reopening and reprinted with its original number')

  await newCheck()
  await fillCheck({ amount: '1234,56' })
  assert.equal(await words(), expected)
  const longPayee = 'Worldwide Equipment and Machinery Services '.repeat(3).slice(0, 100)
  await formField('Pay to').fill(longPayee)
  await formField('Amount ($)').fill('999999999.99')
  const maximumWords = await words()
  const maximumPopup = await printPopup()
  await assertCheckNumber(maximumPopup, 15002)
  assert.equal(state.ledger.length, 2)
  for (const text of [longPayee, maximumWords]) {
    const fit = await maximumPopup.getByText(text, { exact: true }).evaluate(el => ({ scroll: el.scrollWidth, width: el.clientWidth }))
    assert.ok(fit.scroll <= fit.width + 1)
  }
  await maximumPopup.emulateMedia({ media: 'print' })
  await maximumPopup.screenshot({ path: `${output}/printed-maximum.png`, fullPage: true })
  await maximumPopup.close()
  state.checks.push('New check receives next number 15002; comma decimals and maximum amount/name fit the print stock')

  await newCheck()
  await fillCheck({ payee: 'Lost response vendor', amount: '25.01' })
  state.loseNextIssue = true
  const lostPopup = await openedPopup()
  await dialog().getByRole('alert').first().waitFor()
  assert.equal(state.counter, 15003, 'The server may commit before the response is lost')
  assert.equal(state.ledger.length, 3)
  assert.equal(await formField('Pay to').isEditable(), false, 'An uncertain request must preserve its original payment data')
  const uncertainRequest = structuredClone(state.issueCalls.at(-1))
  if (!lostPopup.isClosed()) await lostPopup.close()
  await dialog().getByRole('button', { name: 'Close', exact: true }).click()
  await open()
  assert.equal(await formField('Pay to').inputValue(), 'Lost response vendor')
  assert.equal(await formField('Amount ($)').inputValue(), '25.01')
  assert.equal(await formField('Pay to').isEditable(), false, 'Reopening an uncertain check must preserve its locked payment data')
  const retryPopup = await printPopup('Retry print')
  await assertCheckNumber(retryPopup, 15003)
  await retryPopup.close()
  assert.deepEqual(state.issueCalls.at(-1), uncertainRequest, 'Retry must reuse the exact request UUID and payload')
  assert.equal(state.counter, 15003)
  assert.equal(state.ledger.length, 3)
  state.checks.push('A lost response survives modal close/reopen and is recovered by the same request UUID and original number 15003')

  await newCheck()
  await fillCheck({ payee: 'Close during save vendor', amount: '50.05' })
  state.holdNextIssue = true
  heldIssueStarted = deferred(); heldIssueRelease = deferred()
  const duringSavePopup = await openedPopup()
  await waitUntil(heldIssueStarted.promise, 'Saving did not start')
  assert.equal(state.counter, 15004)
  await duringSavePopup.close()
  assert.equal(await formField('Pay to').isEditable(), false)
  heldIssueRelease.resolve()
  await dialog().getByRole('button', { name: 'Print again', exact: true }).waitFor()
  assert.equal(await formField('Check number').inputValue(), '15004')
  const callsBeforeClosedReprint = state.issueCalls.length
  const closedReprint = await printPopup('Print again')
  await assertCheckNumber(closedReprint, 15004)
  await closedReprint.close()
  assert.equal(state.issueCalls.length, callsBeforeClosedReprint)
  state.checks.push('Closing the popup during save still retains the committed number 15004 for reprint')

  await newCheck()
  await fillCheck({ payee: 'Font cancellation vendor', amount: '10.10' })
  holdNextFont = true
  heldFontStarted = deferred(); heldFontRelease = deferred()
  const earlyPopup = await openedPopup()
  await waitUntil(heldFontStarted.promise, 'Font preparation did not start')
  assert.equal(await formField('Pay to').isDisabled(), true)
  await earlyPopup.close()
  await dialog().getByRole('button', { name: 'Print check', exact: true }).waitFor()
  assert.equal(await formField('Pay to').isEditable(), true)
  heldFontRelease.resolve()
  assert.equal(state.counter, 15004, 'Closing before save must not consume a check number')
  assert.equal(state.ledger.length, 4)
  state.checks.push('Closing font preparation releases the form before any number is allocated')

  await page.keyboard.press('Escape')
  await dialog().waitFor({ state: 'hidden' })
  await page.setViewportSize({ width: 390, height: 844 })
  await blankButton().waitFor()
  const mobileButton = await blankButton().boundingBox()
  assert.ok(mobileButton.x >= 0 && mobileButton.x + mobileButton.width <= 390)
  await open()
  const mobileDialog = await dialog().boundingBox()
  assert.ok(mobileDialog.x >= 0 && mobileDialog.x + mobileDialog.width <= 390)
  await formField('Pay to').fill('Mobile vendor')
  await formField('Amount ($)').fill('0.01')
  assert.equal(await words(), 'Zero dollars and 01/100')
  assert.equal(await formField('Check number').isEditable(), false)
  await page.screenshot({ path: `${output}/manual-check-mobile.png`, fullPage: true })
  state.checks.push('Mobile entry keeps automatic numbering, fresh blank fields and exact one-cent wording')
  assert.deepEqual(state.errors, [])
  assert.deepEqual(state.unexpected, [])
  assert.deepEqual(state.mutations, [], 'Only the dedicated manual-check issue RPC may write data')
  const summary = { passed: true, mode: 'local synthetic UI; no physical printing', checks: state.checks, forbiddenBackendMutations: state.mutations.length, allocatedManualChecks: state.ledger.map(row => row.check_number), issueRequests: state.issueCalls.length }
  await fs.writeFile(`${output}/summary.json`, JSON.stringify(summary, null, 2) + '\n')
  await Promise.all(['failure.json', 'failure.png', 'popup-failure.json'].map(name => fs.rm(`${output}/${name}`, { force: true })))
  console.log(JSON.stringify(summary, null, 2))
} catch (error) {
  await page.screenshot({ path: `${output}/failure.png`, fullPage: true }).catch(() => {})
  await fs.writeFile(`${output}/failure.json`, JSON.stringify({ error: error.message, state, body: (await page.locator('body').innerText()).slice(-10000) }, null, 2))
  throw error
} finally {
  heldFontRelease.resolve(); heldIssueRelease.resolve()
  await context.close(); await browser.close(); await server.close()
}
