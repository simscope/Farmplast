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
const state = { errors: [], unexpected: [], mutations: [], requests: [], checks: [], ledger: [], voids: [], voidCalls: [], printCalls: [], issueCalls: [], historyCalls: [], counter: 15000, loseNextIssue: false, loseNextVoid: false, holdNextIssue: false, failNextHistory: false, holdHistorySearch: null }
const deferred = () => { let resolve; const promise = new Promise(done => { resolve = done }); return { promise, resolve } }
let holdNextFont = false
let heldFontStarted = deferred(), heldFontRelease = deferred(), heldIssueStarted = deferred(), heldIssueRelease = deferred()
let heldHistoryStarted = deferred(), heldHistoryRelease = deferred()
const escapeRegex = value => value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
function ilikeRegex(pattern) {
  let source = '^'
  for (let i = 0; i < pattern.length; i++) {
    const character = pattern[i]
    if (character === '\\' && i + 1 < pattern.length) source += escapeRegex(pattern[++i])
    else if (character === '%' || character === '*') source += '.*'
    else if (character === '_') source += '.'
    else source += escapeRegex(character)
  }
  return new RegExp(`${source}$`, 'iu')
}
const adminId = '00000000-0000-4000-8000-000000000001', employeeId = '00000000-0000-4000-8000-000000000101'
const user = { id: adminId, aud: 'authenticated', role: 'authenticated', email: 'synthetic@example.invalid', user_metadata: { role: 'admin' } }
const token = [Buffer.from('{"alg":"HS256"}').toString('base64url'), Buffer.from(JSON.stringify({ sub: adminId, exp: 4102444800 })).toString('base64url'), 'synthetic'].join('.')
const employee = { id: employeeId, employee_number: 1, first_name: 'Synthetic', last_name: 'Worker', active: true, hire_date: '2026-01-01', plant_location: 'NJ', position: 'worker', pay_type: 'hourly', hourly_rate: 20, employer_form: 'W2', zkt_enabled: false, shift_type: 'day' }
await context.exposeBinding('__recordSyntheticPrint', ({ page }) => { state.printCalls.push(page.url()) })
await context.addInitScript(({ token, user }) => {
  window.__syntheticPrintCalls = 0
  window.__syntheticPrintSnapshot = null
  window.print = () => {
    window.__syntheticPrintSnapshot = {
      stocks:[...document.querySelectorAll('.payroll-check-stock')].map(element => element.innerText),
      micr:[...document.querySelectorAll('.payroll-micr')].map(element => element.innerText),
      draftMarks:document.querySelectorAll('[aria-label="Draft check preview"]').length,
    }
    window.__syntheticPrintCalls++; void window.__recordSyntheticPrint()
  }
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
  const headers = { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*', 'access-control-allow-methods': 'GET,POST,OPTIONS', 'access-control-expose-headers': 'content-range' }
  if (method === 'OPTIONS') return route.fulfill({ status: 204, headers })
  const resource = url.pathname.split('/').at(-1)
  const respond = (data, status = 200, extraHeaders = {}) => route.fulfill({ status, headers: { ...headers, ...extraHeaders }, contentType: 'application/json', body: JSON.stringify(data) })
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
  if (resource === 'void_manual_check' && method === 'POST') {
    const payload = JSON.parse(request.postData())
    state.voidCalls.push(structuredClone(payload))
    const check = state.ledger.find(row => row.id === payload.p_check_id)
    const reason = String(payload.p_reason || '').trim()
    if (!check || reason.length > 140) return respond({ message: 'Enter a valid manual check and reason.', code: '22023' }, 400)
    let event = state.voids.find(row => row.manual_check_id === check.id)
    if (!event) {
      event = { manual_check_id: check.id, voided_by: adminId, voided_at: new Date(Date.UTC(2026, 11, 5, 18, 0, state.voids.length)).toISOString(), reason }
      state.voids.push(event)
    }
    if (state.loseNextVoid) { state.loseNextVoid = false; return respond({ message: 'Synthetic response lost after void was committed.', code: 'FIXTURE_VOID_LOST_RESPONSE' }, 503) }
    return respond(event)
  }
  const readRpc = ['employee_feature_flags_status', 'employee_archive_capabilities'].includes(resource)
  if (!['GET', 'HEAD'].includes(method) && !readRpc) {
    state.mutations.push({ resource, method })
    return respond({ message: 'Manual checks must not modify employee or payroll history.' }, 500)
  }
  if (resource === 'manual_checks') {
    state.historyCalls.push(Object.fromEntries(url.searchParams))
    if (state.failNextHistory) { state.failNextHistory = false; return respond({ message: 'Synthetic archive loading failure.', code: 'FIXTURE_HISTORY_FAILURE' }, 503) }
    let rows = [...state.ledger].sort((a, b) => b.check_number - a.check_number)
    const id = url.searchParams.get('id'), number = url.searchParams.get('check_number'), payee = url.searchParams.get('payee')
    if (id) rows = rows.filter(row => id === `eq.${row.id}`)
    if (number) rows = rows.filter(row => number === `eq.${row.check_number}`)
    if (payee?.startsWith('ilike.')) rows = rows.filter(row => ilikeRegex(payee.slice(6)).test(row.payee))
    if (payee?.startsWith('imatch.')) rows = rows.filter(row => new RegExp(payee.slice(7), 'iu').test(row.payee))
    if (state.holdHistorySearch && payee?.includes(state.holdHistorySearch)) {
      state.holdHistorySearch = null; heldHistoryStarted.resolve(); await heldHistoryRelease.promise
    }
    const count = rows.length, offset = Number(url.searchParams.get('offset') || 0), limit = Number(url.searchParams.get('limit') || 1000)
    rows = rows.slice(offset, offset + limit).map(row => {
      const event = state.voids.find(event => event.manual_check_id === row.id)
      return { ...row, void_record: event ? { voided_at: event.voided_at, voided_by: event.voided_by, reason: event.reason } : null }
    })
    const data = request.headers().accept?.includes('vnd.pgrst.object') ? rows[0] || null : rows
    try { return await respond(data, 200, { 'content-range': rows.length ? `${offset}-${offset + rows.length - 1}/${count}` : `*/${count}` }) }
    catch { /* A superseded archive request may be aborted while its fixture is held. */ return }
  }
  let data = []
  if (url.pathname.includes('/auth/')) data = user
  else if (resource === 'profiles') data = [{ id: adminId, role: 'admin', full_name: 'Synthetic Admin' }]
  else if (resource === 'employee_feature_flags_status') data = { former_employees_archive_readonly: true, employee_terminate: false, employee_rehire: false, employee_number_reuse: false }
  else if (resource === 'employee_archive_capabilities') data = { lifecycle: false }
  else if (['employees', 'v_employee_current_presence'].includes(resource)) data = [employee]
  else if (url.pathname.startsWith('/api/')) data = { records: [], assignments: [], group_assignments: [], next_offset: null }
  if (request.headers().accept?.includes('vnd.pgrst.object') && Array.isArray(data)) data = data[0] || null
  return respond(data)
})

const page = await context.newPage()
page.setDefaultTimeout(15000)
await page.clock.setFixedTime(new Date('2026-12-05T17:00:00Z'))
const blankButton = () => page.getByRole('button', { name: 'Blank check', exact: true })
const dialog = () => page.getByRole('dialog', { name: 'Blank check', exact: true })
const newPrintName = 'Create and print'
const reprintName = /Reprint check #\d+/
const checkStatus = () => dialog().getByLabel('Manual check status', { exact:true })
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
async function openedPopup(name = newPrintName) {
  const opened = context.waitForEvent('page')
  await dialog().getByRole('button', { name, exact: true }).click()
  const popup = await opened
  popup.setDefaultTimeout(15000)
  return popup
}
async function printPopup(name = newPrintName) {
  const popup = await openedPopup(name)
  try {
    await popup.locator('.payroll-check-stock').first().waitFor()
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
  const stocks = await popup.locator('.payroll-check-stock').evaluateAll(elements => elements.map(el => {
    const rectangle = el.getBoundingClientRect(), sheet = el.closest('.print-payroll-sheet').getBoundingClientRect()
    return { width:rectangle.width, height:rectangle.height, x:rectangle.x - sheet.x, y:rectangle.y - sheet.y, text:el.innerText }
  }))
  assert.ok(Math.abs(geometry.width - 816) < 1 && Math.abs(geometry.height - 1056) < 1)
  assert.equal(stocks.length, 3, 'A manual check prints three copies on one Letter sheet')
  stocks.forEach((stock,index) => {
    assert.ok(Math.abs(stock.width - 816) < 1 && Math.abs(stock.height - 336) < 1)
    assert.ok(Math.abs(stock.x) < 1 && Math.abs(stock.y - index * 336) < 1, 'Copies must align with the three 88.9 mm sections')
    assert.ok(stock.y + stock.height <= geometry.height, 'Every copy must fit on the same page')
    assert.equal(stock.text, stocks[0].text, 'All three copies must contain the same saved check')
  })
  assert.equal(await popup.locator('.print-payroll-sheet').count(), 1)
  assert.equal(await popup.locator('input,button,textarea,select').count(), 0)
}
async function assertCheckNumber(popup, number) {
  await popup.getByText(String(number), { exact: true }).first().waitFor()
  assert.equal(await popup.getByText(String(number), { exact: true }).count(), 3)
  const micr = await popup.locator('.payroll-micr').allTextContents()
  assert.equal(micr.length, 3)
  micr.forEach(text => assert.ok(text.startsWith(`C${String(number).padStart(6,'0')}C `), 'All copies use the ordinary payroll six-digit MICR number'))
  await checkPageGeometry(popup)
  assert.equal(await formField('Check number').inputValue(), String(number))
  assert.match(await checkStatus().innerText(),new RegExp(`Saved manual check #${number}`))
  assert.equal(await dialog().getByLabel('Draft check preview',{ exact:true }).count(),0)
  const atPrint = await popup.evaluate(() => window.__syntheticPrintSnapshot)
  assert.equal(atPrint.stocks.length,3,'The actual print call must receive all three numbered copies')
  assert.equal(atPrint.draftMarks,0,'Draft preview watermarks must never enter the printed check')
  atPrint.stocks.forEach(text => {
    assert.ok(text.includes(String(number)))
    assert.doesNotMatch(text,/\bDRAFT\b|\bAutomatic\b/,'A valid printed copy must show the assigned number, never a draft placeholder')
  })
  atPrint.micr.forEach(text => assert.ok(text.startsWith(`C${String(number).padStart(6,'0')}C `)))
}
async function assertSingleLetterPdf(popup, filename) {
  const pdf = await popup.pdf({path:`${output}/${filename}`,preferCSSPageSize:true,printBackground:true})
  const raw = pdf.toString('latin1')
  assert.equal((raw.match(/\/Type\s*\/Page\b/g) || []).length,1, 'Three check copies must export as one PDF page')
  assert.match(raw,/\/MediaBox\s*\[\s*0\s+0\s+612\s+792\s*\]/, 'The PDF must retain US Letter stock')
}
async function assertDraftState({ scrollToCopies=false } = {}) {
  await checkStatus().getByText('New manual check — not saved',{ exact:true }).waitFor()
  assert.equal(await dialog().getByLabel('Draft check preview',{ exact:true }).count(),3,'Each unsaved copy must clearly identify itself as a draft')
  assert.equal(await dialog().locator('.payroll-check-stock').getByText('Automatic',{ exact:true }).count(),3,'An unsaved copy must explicitly show automatic numbering instead of an unexplained blank')
  assert.equal(await dialog().getByRole('button',{ name:newPrintName,exact:true }).count(),1)
  assert.equal(await dialog().getByRole('button',{ name:reprintName }).count(),0)
  if (scrollToCopies) {
    await dialog().locator('.payroll-check-stock').last().scrollIntoViewIfNeeded()
    const status = await checkStatus().boundingBox(), frame = await dialog().boundingBox()
    assert.ok(status.y >= frame.y && status.y + status.height <= Math.min(frame.y + frame.height,1000),'The current state and number explanation must remain visible while viewing the bottom copy')
  }
}
async function assertUnifiedStockLayouts() {
  const [{default:PayrollCheck},{default:CompanyPayrollCheck}] = await Promise.all([
    server.ssrLoadModule('/src/components/payroll/PayrollCheck.jsx'),
    server.ssrLoadModule('/src/components/payroll/CompanyPayrollCheck.jsx'),
  ])
  const {createElement} = require('react'), {renderToStaticMarkup} = require('react-dom/server')
  const {parseManualCheckAmount} = await import(new URL('../src/utils/manualCheck.js',import.meta.url))
  const stylesheet = await fs.readFile(`${client}/src/components/payroll/PayrollCheck.css`,'utf8')
  const props = {fullName:'Unified Payee',employee:{first_name:'Unified',last_name:'Payee'},totals:{netPay:123.45,totalLabor:150},periodStart:'2026-12-01',periodEnd:'2026-12-07',checkNumber:12771,payDate:'2026-12-08'}
  const fixtures = [
    ['ordinary',createElement(PayrollCheck,props)],
    ['company',createElement(CompanyPayrollCheck,{...props,companyName:'Unified Payee'})],
    ['manual',createElement(PayrollCheck,{...props,manualFields:{payee:'Unified Payee',memo:'12/01/2026 - 12/07/2026',amount:parseManualCheckAmount('123.45')}})],
    ['company-fallback',createElement(CompanyPayrollCheck,{companyName:'Fallback Payee',totals:{totalLabor:78.90},periodStart:props.periodStart,periodEnd:props.periodEnd,checkNumber:12772,payDate:props.payDate})],
    ['company-payer',createElement(CompanyPayrollCheck,{...props,companyName:'Distinct Payee',payerName:'Override Payer',payerAddress1:'123 Payer Street',payerAddress2:'Payer City, PA 17756'})],
  ]
  const fixturePage = await context.newPage()
  try {
    await fixturePage.setContent(`<!doctype html><html><head><base href="${appOrigin}/"><style>html,body{margin:0;padding:0}${stylesheet}</style></head><body><main class="payroll-print-host">${fixtures.map(([id,element])=>`<section id="${id}">${renderToStaticMarkup(element)}</section>`).join('')}</main></body></html>`)
    await fixturePage.emulateMedia({media:'print'})
    await fixturePage.evaluate(()=>document.fonts.ready)
    const geometry = await fixturePage.locator('section').evaluateAll(sections=>Object.fromEntries(sections.map(section=>[section.id,{
      stock:[...section.querySelectorAll('.payroll-check-stock')].map(stock=>{
        const bounds=stock.getBoundingClientRect(),sheet=stock.closest('.print-payroll-sheet').getBoundingClientRect()
        return {text:stock.innerText,width:bounds.width,height:bounds.height,y:bounds.y-sheet.y,fields:[...stock.children].map(element=>{
          const rectangle=element.getBoundingClientRect(),style=getComputedStyle(element)
          return {text:element.innerText,x:rectangle.x-bounds.x,y:rectangle.y-bounds.y,width:rectangle.width,height:rectangle.height,fontSize:parseFloat(style.fontSize),border:style.borderTopStyle}
        })}
      }),stubs:section.querySelectorAll('.payroll-stub-copy').length,
    }])))
    assert.equal(geometry.ordinary.stubs,2,'Ordinary payroll keeps both original payroll stubs')
    assert.equal(geometry.company.stubs,2,'Company payroll keeps both grouped payroll stubs')
    assert.equal(geometry.manual.stubs,0,'Manual checks use check copies in place of payroll stubs')
    assert.equal(geometry.ordinary.stock.length,1);assert.equal(geometry.company.stock.length,1);assert.equal(geometry.manual.stock.length,3)
    const ordinary=geometry.ordinary.stock[0]
    const forLabel=ordinary.fields.find(field=>field.text==='FOR')
    assert.ok(Math.abs(forLabel.y-67*96/25.4)<0.1,'The common stock retains ordinary payroll FOR at67mm')
    const memo=ordinary.fields.find(field=>field.text==='12/01/2026 - 12/07/2026')
    assert.ok(Math.abs(memo.y-66*96/25.4)<0.1,'The common stock retains ordinary payroll Memo at66mm')
    for(const [kind,stocks] of [['company',geometry.company.stock],['manual',geometry.manual.stock]]) stocks.forEach((stock,index)=>{
      assert.equal(stock.text,ordinary.text,`${kind} bankcheck data and labels match the canonical ordinary check`)
      assert.equal(stock.fields.length,ordinary.fields.length)
      assert.ok(Math.abs(stock.y-index*336)<1,`${kind} copy retains its correct paper section under shared print CSS`)
      stock.fields.forEach((field,position)=>{
        const original=ordinary.fields[position]
        assert.equal(field.text,original.text)
        for(const coordinate of ['x','y','width','height','fontSize']) assert.ok(Math.abs(field[coordinate]-original[coordinate])<0.1,`${kind} field ${position} ${coordinate} matches ordinary payroll`)
        assert.equal(field.border,original.border)
      })
    })
    const fallback=geometry['company-fallback'].stock[0].text.replace(/\s+/g,'')
    assert.match(fallback,/\$7890/,'Company bankchecks keep the legacy totalLabor amount fallback')
    assert.match(geometry['company-payer'].stock[0].text,/Override Payer/)
    assert.match(geometry['company-payer'].stock[0].text,/123 Payer Street/)
    assert.match(geometry['company-payer'].stock[0].text,/Distinct Payee/,'Payer and payee must remain separate company values')
    await fs.writeFile(`${output}/unified-stock-geometry.json`,JSON.stringify(geometry,null,2)+'\n')
    state.checks.push('Ordinary, company and all three manual copies share canonical field coordinates, labels, six-digit MICR and paper size under the common print CSS; payroll stubs, payer values and company amount fallback are preserved')
  } finally {await fixturePage.close()}
}
async function newCheck() {
  const before = state.issueCalls.length
  await dialog().getByRole('button', { name: 'New check', exact: true }).click()
  assert.equal(await formField('Pay to').inputValue(), '')
  assert.equal(await formField('Amount ($)').inputValue(), '')
  assert.equal(await formField('Check number').inputValue(), '')
  await assertDraftState()
  assert.equal(state.issueCalls.length,before,'Choosing New check clears the editor without issuing a number')
}

try {
  await assertUnifiedStockLayouts()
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
  assert.equal(await formField('Check number').getAttribute('placeholder'), 'Assigned on creation')
  assert.equal(await formField('Check number').isEditable(), false)
  assert.equal(await formField('Date').inputValue(), '2026-12-05')
  assert.equal(await words(), '')
  assert.equal(state.issueCalls.length, 0, 'Opening a blank form must not reserve a check number')
  assert.equal(state.counter, 15000)
  await assertDraftState({ scrollToCopies:true })
  await page.screenshot({ path:`${output}/manual-check-draft-status.png`,fullPage:true })
  state.checks.push('A new manual check is explicitly not saved: all three preview copies are DRAFT with automatic-number placeholders, and its fixed status remains visible when scrolled to the bottom copy without allocating a number')
  await dialog().getByRole('button', { name: newPrintName, exact: true }).click()
  await dialog().getByRole('alert').first().waitFor()
  assert.equal(state.issueCalls.length, 0, 'An invalid form must not reserve a check number')
  state.checks.push('Automatic readonly check number; opening or invalid data never allocates a number')

  await fillCheck({ amount: '-1' })
  await dialog().getByRole('button', { name: newPrintName, exact: true }).click()
  await dialog().getByRole('alert').first().waitFor()
  await formField('Amount ($)').fill('1234.56')
  const expected = 'One thousand two hundred thirty-four dollars and 56/100'
  assert.equal(await words(), expected)
  await page.screenshot({ path: `${output}/manual-check-desktop.png`, fullPage: true })
  const popup = await printPopup()
  await popup.getByText(expected, { exact: true }).first().waitFor()
  await popup.getByText('Vendor <Special> & Co', { exact: true }).first().waitFor()
  await popup.getByText('Equipment reimbursement', { exact: true }).first().waitFor()
  await assertCheckNumber(popup, 15001)
  assert.equal(state.issueCalls.length, 1)
  assert.equal(state.ledger.length, 1)
  assert.equal(state.ledger[0].amount_cents, 123456)
  assert.match(await popup.locator('body').innerText(), /12\/7\/26/)
  assert.equal(await popup.locator('special').count(), 0)
  const numeric = await popup.locator('.payroll-check-stock').first().innerText()
  assert.match(numeric.replace(/\s+/g, ''), /\$1,?23456/)
  assert.equal(/EMPLOYEE COPY|EMPLOYER COPY|Gross Pay|Federal Income Tax/.test(numeric), false)
  await checkPageGeometry(popup)
  await popup.emulateMedia({ media: 'print' })
  await popup.screenshot({ path: `${output}/printed-check.png`, fullPage: true })
  await assertSingleLetterPdf(popup, 'printed-three-copies.pdf')
  await popup.close()
  assert.equal(await formField('Pay to').isEditable(), false, 'Issued check details must remain frozen')
  await dialog().locator('.payroll-check-stock').last().scrollIntoViewIfNeeded()
  const savedStatusBox = await checkStatus().boundingBox(), savedDialogBox = await dialog().boundingBox()
  assert.ok(savedStatusBox.y >= savedDialogBox.y && savedStatusBox.y + savedStatusBox.height <= 1000,'The saved check number must stay visible above all preview copies')
  assert.match(await checkStatus().innerText(),/Saved manual check #15001 — reprint/)
  await page.screenshot({ path:`${output}/manual-check-saved-status.png`,fullPage:true })
  const firstIssued = JSON.stringify(state.ledger[0])
  const reprint = await printPopup(reprintName)
  await assertCheckNumber(reprint, 15001)
  await reprint.close()
  assert.equal(state.issueCalls.length, 1, 'Reprinting a saved check must not call the allocator again')
  assert.equal(JSON.stringify(state.ledger[0]), firstIssued)
  state.checks.push('First print stores canonical number 15001 and payment; reprint keeps the same immutable record and number')
  state.checks.push('One Letter page contains three identical 88.9 mm check copies with the same saved number and six-digit MICR, exact words, date and memo; PDF stays one Letter page')

  await page.keyboard.press('Escape')
  await dialog().waitFor({ state: 'hidden' })
  assert.equal(await blankButton().evaluate(el => el === document.activeElement), true)
  await open()
  await dialog().getByLabel('Saved manual checks', { exact: true }).selectOption(state.ledger[0].id)
  const recovered = await printPopup(reprintName)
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
    const fits = await maximumPopup.getByText(text, { exact: true }).evaluateAll(elements => elements.map(el => ({ scroll: el.scrollWidth, width: el.clientWidth })))
    assert.equal(fits.length,3)
    fits.forEach(fit => assert.ok(fit.scroll <= fit.width + 1))
  }
  await maximumPopup.emulateMedia({ media: 'print' })
  await maximumPopup.screenshot({ path: `${output}/printed-maximum.png`, fullPage: true })
  await assertSingleLetterPdf(maximumPopup, 'printed-maximum-three-copies.pdf')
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
  assert.match(await checkStatus().innerText(),/Check creation not confirmed/)
  assert.doesNotMatch(await dialog().innerText(),/no check number issued/i,'An uncertain creation may already have committed a number and must not claim that none was issued')
  const uncertainRequest = structuredClone(state.issueCalls.at(-1))
  if (!lostPopup.isClosed()) await lostPopup.close()
  await dialog().getByRole('button', { name: 'Close', exact: true }).click()
  await open()
  assert.equal(await formField('Pay to').inputValue(), 'Lost response vendor')
  assert.equal(await formField('Amount ($)').inputValue(), '25.01')
  assert.equal(await formField('Pay to').isEditable(), false, 'Reopening an uncertain check must preserve its locked payment data')
  assert.match(await checkStatus().innerText(),/Check creation not confirmed/)
  assert.doesNotMatch(await dialog().innerText(),/no check number issued/i,'Reopening an uncertain creation must continue to describe recovery of the same check')
  assert.equal(await dialog().getByRole('button',{ name:'Retry print',exact:true }).count(),1)
  assert.equal(await dialog().getByRole('button',{ name:newPrintName,exact:true }).count(),0,'An uncertain creation must offer recovery of the same request, not another new check')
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
  await dialog().getByRole('button', { name: reprintName, exact: true }).waitFor()
  assert.equal(await formField('Check number').inputValue(), '15004')
  const callsBeforeClosedReprint = state.issueCalls.length
  const closedReprint = await printPopup(reprintName)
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
  await dialog().getByRole('button', { name: newPrintName, exact: true }).waitFor()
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
  await assertDraftState({ scrollToCopies:true })
  await page.screenshot({ path: `${output}/manual-check-mobile.png`, fullPage: true })
  state.checks.push('Mobile entry keeps automatic numbering, fresh blank fields and exact one-cent wording')
  const mobileHistory = formField('Saved manual checks')
  await mobileHistory.locator(`option[value="${state.ledger[0].id}"]`).waitFor({ state:'attached' })
  const mobileIssues = state.issueCalls.length
  await mobileHistory.selectOption(state.ledger[0].id)
  await checkStatus().getByText('Saved manual check #15001 — reprint',{ exact:true }).waitFor()
  await dialog().locator('.payroll-check-stock').last().scrollIntoViewIfNeeded()
  const mobileSavedStatus = await checkStatus().boundingBox(), mobileSavedDialog = await dialog().boundingBox()
  assert.ok(mobileSavedStatus.y >= mobileSavedDialog.y && mobileSavedStatus.y + mobileSavedStatus.height <= 844,'The saved number and longer cancellation explanation must remain visible on mobile while viewing the last copy')
  assert.match(await checkStatus().innerText(),/cancel/i,'The saved state explains that dismissing printing does not cancel the saved check')
  assert.equal(state.issueCalls.length,mobileIssues,'Inspecting a saved check on mobile cannot allocate another number')
  await page.screenshot({ path:`${output}/manual-check-mobile-saved-status.png`,fullPage:true })

  // Seed only synthetic historical records after all issuance assertions. The
  // oldest check is beyond both the former 20-row limit and PostgREST's 1000-row cap.
  const issuedNumbers = state.ledger.map(row => row.check_number)
  const archiveRows = Array.from({ length: 1037 }, (_, index) => ({
    id: crypto.randomUUID(), request_id: crypto.randomUUID(), check_number: 10000 + index,
    payee: index === 0 ? 'Archive Richard Cole %_ Team, ("PA") \\ West' : index === 1 ? 'Archive Richard Cole anythingX Team' : index === 2 ? 'Archive * literal' : index === 3 ? 'Archive X literal' : `Archive Vendor ${index}`,
    pay_date: '2026-10-01', amount_cents: 22550 + index, memo: 'Synthetic historical payment', created_by: adminId,
    created_at: new Date(Date.UTC(2026, 9, 1, 12, 0, index)).toISOString(),
  }))
  state.ledger.push(...archiveRows)
  await dialog().getByRole('button', { name: 'Close', exact: true }).click()
  await page.setViewportSize({ width: 1440, height: 1000 })
  await open()
  const savedChecks = () => formField('Saved manual checks')
  const savedOption = id => savedChecks().locator(`option[value="${id}"]`)
  const archiveSearch = () => formField('Search manual checks')
  const nextSaved = () => dialog().getByRole('button', { name: 'Next saved checks', exact: true })
  const previousSaved = () => dialog().getByRole('button', { name: 'Previous saved checks', exact: true })
  const waitArchiveReady = () => page.waitForFunction(() => {
    const select = document.querySelector('select[aria-label="Saved manual checks"]')
    return select && !select.disabled
  })
  async function searchArchive(value) {
    const loaded = page.waitForResponse(response => new URL(response.url()).pathname === '/rest/v1/manual_checks' && response.request().method() === 'GET')
    await archiveSearch().fill(value)
    await loaded
    await waitArchiveReady()
  }
  await savedOption(state.ledger[3].id).waitFor({ state: 'attached' })
  await dialog().getByText(/1–25 of 1(?:,|\s)041 checks/).waitFor()
  assert.equal(await savedChecks().locator('option').count(), 26)
  assert.equal(await previousSaved().isDisabled(), true)
  assert.equal(await nextSaved().isEnabled(), true)
  const secondPageRow = [...state.ledger].sort((a, b) => b.check_number - a.check_number)[25]
  await nextSaved().click()
  await savedOption(secondPageRow.id).waitFor({ state: 'attached' })
  assert.equal(await previousSaved().isEnabled(), true)
  assert.ok(state.historyCalls.some(query => Number(query.offset) === 25 && Number(query.limit) === 25))
  state.checks.push('All manual checks are browsable in 25-row pages, including records beyond the former latest-20 limit')

  await searchArchive('#10000')
  await savedOption(archiveRows[0].id).waitFor({ state: 'attached' })
  assert.equal(await savedChecks().locator('option').count(), 2)
  assert.equal(await nextSaved().isDisabled(), true)
  assert.equal(await previousSaved().isDisabled(), true, 'Search must reset the archive to its first page')
  assert.ok(state.historyCalls.some(query => query.check_number === 'eq.10000' && Number(query.offset || 0) === 0))
  await savedChecks().selectOption(archiveRows[0].id)
  assert.equal(await formField('Pay to').inputValue(), archiveRows[0].payee)
  assert.match(await checkStatus().innerText(),/Saved manual check #10000 — reprint/)
  assert.equal(await dialog().getByRole('button',{ name:'Reprint check #10000',exact:true }).count(),1,'Selecting history must clearly offer reprinting that original number')
  const callsBeforeArchiveReprint = state.issueCalls.length
  const oldCheckSnapshot = JSON.stringify(archiveRows[0])
  const historicalPopup = await printPopup(reprintName)
  await assertCheckNumber(historicalPopup, 10000)
  await historicalPopup.getByText(archiveRows[0].payee, { exact: true }).first().waitFor()
  await historicalPopup.close()
  assert.equal(state.issueCalls.length, callsBeforeArchiveReprint)
  assert.equal(JSON.stringify(archiveRows[0]), oldCheckSnapshot)
  state.checks.push('A check older than 1000 records is found by number and reprinted with its original number and immutable payment details without issuing another check')

  await searchArchive('rIcHaRd CoLe')
  await savedOption(archiveRows[1].id).waitFor({ state: 'attached' })
  assert.equal(await savedChecks().locator('option').count(), 3)
  assert.equal(await savedChecks().inputValue(), archiveRows[0].id)
  assert.equal(await formField('Check number').inputValue(), '10000')
  await searchArchive('%_')
  await savedOption(archiveRows[0].id).waitFor({ state: 'attached' })
  assert.equal(await savedChecks().locator('option').count(), 2, 'Percent and underscore must be literal characters, not name-search wildcards')
  await searchArchive('("PA") \\ West')
  assert.equal(await savedChecks().locator('option').count(), 2)
  await searchArchive('* literal')
  await savedOption(archiveRows[2].id).waitFor({ state: 'attached' })
  assert.equal(await savedChecks().locator('option').count(), 3, 'Only the literal-star match and independently selected check should be listed')
  await searchArchive('No such synthetic vendor')
  assert.equal(await savedChecks().inputValue(), archiveRows[0].id, 'The selected saved check must survive an unrelated search')
  assert.equal(await formField('Pay to').inputValue(), archiveRows[0].payee)
  assert.equal(await nextSaved().isDisabled(), true)
  assert.equal(await previousSaved().isDisabled(), true)
  assert.equal(await savedChecks().locator('option').count(), 2, 'No-result searches may retain only the pinned selected check plus New check')
  const pagesBeforeSearchEnter = context.pages().length
  await archiveSearch().press('Enter')
  assert.equal(context.pages().length, pagesBeforeSearchEnter)
  assert.equal(state.issueCalls.length, callsBeforeArchiveReprint, 'Enter in archive search must never submit the print form')
  state.checks.push('Name search is case insensitive and treats punctuation, percent and underscore literally; no-results and Enter never replace or print the selected check')

  state.holdHistorySearch = 'Archive Vendor 10'
  heldHistoryStarted = deferred(); heldHistoryRelease = deferred()
  await archiveSearch().fill('Archive Vendor 10')
  await waitUntil(heldHistoryStarted.promise, 'Held archive search did not start')
  await searchArchive('#10000')
  heldHistoryRelease.resolve()
  await savedOption(archiveRows[0].id).waitFor({ state: 'attached' })
  assert.equal(await savedChecks().locator('option').count(), 2)
  assert.equal(await nextSaved().isDisabled(), true)
  assert.equal(await archiveSearch().inputValue(), '#10000')
  state.checks.push('A superseded slow name search cannot overwrite the newer number-search results')

  state.failNextHistory = true
  const failedLoad = page.waitForResponse(response => new URL(response.url()).pathname === '/rest/v1/manual_checks' && response.status() === 503)
  await archiveSearch().fill('')
  await failedLoad
  const retryHistory = dialog().getByRole('button', { name: 'Retry loading saved checks', exact: true })
  await retryHistory.waitFor()
  await retryHistory.click()
  await savedOption(state.ledger[3].id).waitFor({ state: 'attached' })
  await waitArchiveReady()
  assert.equal(await savedChecks().inputValue(), archiveRows[0].id)
  assert.equal(await nextSaved().isEnabled(), true)
  assert.equal(state.counter, 15004)
  assert.equal(state.issueCalls.length, callsBeforeArchiveReprint)
  await page.screenshot({ path: `${output}/manual-check-archive.png`, fullPage: true })
  state.checks.push('Archive loading errors can be retried; clearing search restores all 1041 records while preserving the selected check and shared number sequence')

  // Voiding appends an audit event. Original payment details and consumed check
  // numbers remain intact, including when a response is lost after commit.
  const voidButton = () => dialog().getByRole('button', { name: 'Void check', exact: true })
  const confirmVoid = () => dialog().getByRole('button', { name: 'Confirm void', exact: true })
  const voidedButton = () => dialog().getByRole('button', { name: 'Voided check', exact: true })
  const voidReason = () => formField('Void reason (optional)')
  const issuedBeforeVoid = state.issueCalls.length
  const counterBeforeVoid = state.counter
  await voidButton().click()
  await voidReason().waitFor()
  assert.equal(state.voidCalls.length, 0, 'Opening void confirmation must not change a check')
  await dialog().getByRole('button', { name: 'Cancel void', exact: true }).click()
  await voidButton().waitFor()
  assert.equal(state.voidCalls.length, 0, 'Cancelling must leave the check active')
  await voidButton().click()
  await voidReason().fill('Created by mistake')
  const printsBeforeVoidEnter = state.printCalls.length
  await voidReason().press('Enter')
  assert.equal(state.voidCalls.length, 0, 'Typing Enter in the void reason must not confirm a void')
  assert.equal(state.printCalls.length, printsBeforeVoidEnter, 'Typing Enter in the void reason must never print')
  await confirmVoid().click()
  await voidedButton().waitFor()
  assert.equal(await voidedButton().isDisabled(), true)
  assert.match(await checkStatus().innerText(),/VOID manual check #10000/)
  assert.equal(state.voidCalls.length, 1)
  assert.equal(state.voids.length, 1)
  assert.equal(state.voids[0].manual_check_id, archiveRows[0].id)
  assert.equal(state.voids[0].reason, 'Created by mistake')
  assert.equal(JSON.stringify(archiveRows[0]), oldCheckSnapshot, 'A void must preserve the original financial record')
  assert.equal(state.counter, counterBeforeVoid, 'A void must not advance or rewind the number sequence')
  assert.equal(state.issueCalls.length, issuedBeforeVoid)
  assert.match(await savedOption(archiveRows[0].id).textContent(), /^VOID · #10000/)
  await dialog().getByLabel('VOID check preview', { exact: true }).first().waitFor()
  assert.equal(await dialog().getByLabel('VOID check preview', { exact: true }).count(),3, 'Every preview copy of a voided check must be marked VOID')
  await dialog().getByText('Created by mistake', { exact: false }).first().waitFor()
  await page.screenshot({ path: `${output}/manual-check-void.png`, fullPage: true })
  state.checks.push('Void requires explicit confirmation; cancellation and Enter are safe, while confirming preserves the immutable payment and number and disables active-check printing')

  await dialog().getByRole('button', { name: 'Close', exact: true }).click()
  await open()
  await searchArchive('#10000')
  await savedOption(archiveRows[0].id).waitFor({ state: 'attached' })
  assert.match(await savedOption(archiveRows[0].id).textContent(), /^VOID · #10000/)
  await savedChecks().selectOption(archiveRows[0].id)
  await voidedButton().waitFor()
  assert.equal(await voidedButton().isDisabled(), true)
  assert.equal(await formField('Check number').inputValue(), '10000')
  assert.equal(await formField('Pay to').inputValue(), archiveRows[0].payee)
  assert.equal(await voidButton().count(), 0, 'An already voided check must not offer another void action')
  await searchArchive('rIcHaRd CoLe')
  assert.match(await savedOption(archiveRows[0].id).textContent(), /^VOID · #10000/)
  state.checks.push('Voided checks remain searchable after reopening, retain their original number and payee, and cannot be reprinted as active checks')

  await searchArchive('#10001')
  await savedChecks().selectOption(archiveRows[1].id)
  await voidButton().click()
  await voidReason().fill('Duplicate manual payment')
  state.loseNextVoid = true
  await confirmVoid().click()
  const retryVoid = dialog().getByRole('button', { name: 'Retry void', exact: true })
  await retryVoid.waitFor()
  assert.equal(state.voids.length, 2)
  const recoveredVoid = structuredClone(state.voids[1])
  const lostVoidRequest = structuredClone(state.voidCalls.at(-1))
  const printsBeforeVoidRetry = state.printCalls.length
  await dialog().getByRole('button', { name: 'Close', exact: true }).click()
  await open()
  await retryVoid.waitFor()
  assert.equal(await formField('Check number').inputValue(), '10001')
  assert.equal(await voidReason().inputValue(), 'Duplicate manual payment')
  assert.equal(await dialog().evaluate(element => element.contains(document.activeElement) && !document.activeElement.matches(':disabled')), true, 'Reopening an uncertain void must focus an enabled control inside the dialog')
  assert.equal(await dialog().getByRole('button', { name: reprintName, exact: true }).isDisabled(), true, 'An uncertain void cannot allow printing')
  await retryVoid.click()
  await voidedButton().waitFor()
  assert.equal(state.voids.length, 2, 'A retry cannot append another void event')
  assert.deepEqual(state.voids[1], recoveredVoid, 'Retry must retain the first void timestamp, administrator and reason')
  assert.deepEqual(state.voidCalls.at(-1), lostVoidRequest)
  assert.equal(state.printCalls.length, printsBeforeVoidRetry)
  assert.equal(state.counter, counterBeforeVoid)
  assert.equal(state.issueCalls.length, issuedBeforeVoid)
  state.checks.push('A lost void response survives closing and reopening with printing disabled; Retry void recovers the original audit event without changing its number or issuing another check')

  await searchArchive('#10002')
  await savedChecks().selectOption(archiveRows[2].id)
  await dialog().getByRole('button', { name: reprintName, exact: true }).waitFor()
  // Another administrator voids this selected record after it was loaded. The
  // mandatory fresh read immediately before printing must detect that change.
  state.voids.push({ manual_check_id: archiveRows[2].id, voided_by: adminId, voided_at: '2026-12-05T19:00:00.000Z', reason: 'Voided in another session' })
  const printsBeforeStaleReprint = state.printCalls.length
  const stalePopup = await openedPopup(reprintName)
  await voidedButton().waitFor()
  assert.equal(await voidedButton().isDisabled(), true)
  if (!stalePopup.isClosed()) await stalePopup.waitForEvent('close')
  assert.equal(state.printCalls.length, printsBeforeStaleReprint, 'A stale active selection must never bypass its current server VOID state')
  assert.equal(state.issueCalls.length, issuedBeforeVoid)
  assert.equal(state.counter, counterBeforeVoid)
  state.checks.push('A check voided in another session is freshly checked before reprint; its print popup closes without printing or allocating a number')

  await newCheck()
  await fillCheck({ payee: 'After void vendor', amount: '77.77' })
  const afterVoidPopup = await printPopup()
  await assertCheckNumber(afterVoidPopup, 15005)
  await afterVoidPopup.close()
  issuedNumbers.push(15005)
  assert.equal(state.counter, counterBeforeVoid + 1, 'The next check advances the shared queue instead of recycling a voided number')
  assert.equal(state.issueCalls.length, issuedBeforeVoid + 1)
  assert.equal(state.voids.length, 3)
  state.checks.push('A new check after voiding receives the next shared sequence number, never a previously voided number')
  assert.deepEqual(state.errors, [])
  assert.deepEqual(state.unexpected, [])
  assert.deepEqual(state.mutations, [], 'Only dedicated manual-check issue/void RPCs may write data')
  const summary = { passed: true, mode: 'local synthetic UI; no physical printing', checks: state.checks, forbiddenBackendMutations: state.mutations.length, allocatedManualChecks: issuedNumbers, syntheticArchiveRecords: archiveRows.length, totalBrowsableRecords: state.ledger.length, issueRequests: state.issueCalls.length, voidRequests: state.voidCalls.length, voidedChecks: state.voids.length }
  await fs.writeFile(`${output}/summary.json`, JSON.stringify(summary, null, 2) + '\n')
  await Promise.all(['failure.json', 'failure.png', 'popup-failure.json'].map(name => fs.rm(`${output}/${name}`, { force: true })))
  console.log(JSON.stringify(summary, null, 2))
} catch (error) {
  await page.screenshot({ path: `${output}/failure.png`, fullPage: true }).catch(() => {})
  await fs.writeFile(`${output}/failure.json`, JSON.stringify({ error: error.message, state, body: (await page.locator('body').innerText()).slice(-10000) }, null, 2))
  throw error
} finally {
  heldFontRelease.resolve(); heldIssueRelease.resolve(); heldHistoryRelease.resolve()
  await context.close(); await browser.close(); await server.close()
}
