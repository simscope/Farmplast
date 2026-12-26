// Run from client with node scripts/verify-payroll-reissue-browser.mjs.
// Real migrations in disposable PGlite, local-only browser traffic, no native printing.
import assert from 'node:assert/strict'
import { readFile, readdir } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { createServer } from 'vite'
import { payrollPrintPayload } from '../src/utils/payrollPrintReservations.js'
import { originalPrintFixture, stageV2, claim, batch } from '../tests/fixtures/checkOriginalDb.mjs'
import { admin, asAdmin, employee, employee2, reserve, confirm, cancel, row, reservation } from '../tests/fixtures/checkPrintDb.mjs'

const require = createRequire(import.meta.url)
const runtime = createRequire(join(homedir(), '.cache/codex-runtimes/codex-primary-runtime/dependencies/node/package.json'))
const { chromium } = (() => {
  try { return require('playwright') } catch { return runtime('playwright') }
})()
const root = fileURLToPath(new URL('../', import.meta.url))
const dir = new URL('../../supabase/migrations/', import.meta.url)
const migration = (await readdir(dir)).find(name => name.endsWith('_payroll_check_reissue.sql'))
const week = { startText:'2026-11-23', endText:'2026-11-29' }
const { db } = await originalPrintFixture()
const sql = async (query, params = []) => (await row(db.query(query, params))).value
const payments = () => sql("select coalesce(jsonb_agg(to_jsonb(p) order by id),'[]') value from public.employee_payments p where period_start = $1", [week.startText])
const details = id => sql('select public.get_printed_check_details($1) value', [id])

// This bridge permits only the operations exercised by this fixture.
async function rpc(name, args) {
  switch (name) {
    case 'pending': return sql("select coalesce(jsonb_agg(to_jsonb(r)),'[]') value from public.check_print_reservations r where status = 'printing'")
    case 'get_printed_check_details': return details(args.p_archive_id)
    case 'reissue_payroll_check': return sql('select to_jsonb(public.reissue_payroll_check($1,$2,$3)) value',
      [args.p_source_request_id, args.p_request_id, args.p_reason])
    case 'claim_check_original_print_batch': return batch(db, args.p_requests)
    case 'confirm_check_printed': return confirm(db, args.p_request_id)
    case 'cancel_check_print': return cancel(db, args.p_request_id)
    default: throw Error('Unexpected call ' + name)
  }
}

function interceptPrinting(fixture) {
  window.reissueFixture = fixture
  window.print = () => {
    window.dispatchEvent(new Event('beforeprint'))
    const stocks = [...document.querySelectorAll('.payroll-check-stock')].map(stock => ({
      number:stock.dataset.checkNumber, mode:stock.dataset.printMode,
      payee:stock.querySelector('.payroll-check-payee').textContent,
      amount:stock.querySelector('.payroll-check-amount').textContent,
      dateIncluded:stock.innerText.includes('12/5/26'),
    }))
    const stubs = [...document.querySelectorAll('.payroll-stub-copy')].map(stub => stub.innerText)
    window.dispatchEvent(new Event('afterprint'))
    // The payroll row closes its popup as soon as it takes over the result.
    // Check cleanup synchronously before the popup can disappear.
    const originalsLeft = document.querySelectorAll('[data-print-mode="original"],.payroll-micr').length
    void window.recordPrint({ stocks, stubs, originalsLeft })
  }
}

async function scenario(browser, origin, saved) {
  const person = { id:saved ? employee : employee2, first_name:'Original', last_name:'Worker', employee_number:105, employer_form:'W2', pay_type:'hourly' }
  const source = { employee:person, paymentDate:'2026-12-05', checkTotals:{
    mainHours:40, mainLabor:800, totalLabor:800, employeeTaxNum:100, netPay:700, rows:[],
    employeeTaxes:[{ key:'fixture', label:'Original withholding', amount:100 }],
  } }
  const draft = await reserve(db, crypto.randomUUID(), 'payroll')
  const staged = await stageV2(db, draft.request_id, payrollPrintPayload(source, week))
  assert.equal((await claim(db, draft.request_id)).granted, true)
  if (saved) await confirm(db, draft.request_id)
  const archived = saved ? (await details('reservation:' + draft.request_id)).row : null
  const before = await payments()
  const context = await browser.newContext({ serviceWorkers:'block', viewport:{ width:1440, height:1000 } })
  const errors = [], prints = [], replacements = []
  context.setDefaultTimeout(15000)
  context.on('page', page => page.on('pageerror', error => errors.push(error.message)))
  context.on('response', response => {
    if (!response.ok()) errors.push(`${response.status()} ${new URL(response.url()).pathname}`)
  })
  await context.route('**/*', route => {
    if (new URL(route.request().url()).origin === origin) return route.continue()
    errors.push('Blocked external browser request')
    return route.abort()
  })
  await context.exposeBinding('recordPrint', (_, snapshot) => prints.push(snapshot))
  await context.exposeBinding('fixtureRpc', async (_, name, args) => {
    try {
      const data = await rpc(name, args)
      if (name === 'reissue_payroll_check') replacements.push(data)
      return { data, error:null }
    } catch (error) {
      errors.push(error.message)
      return { data:null, error:{ message:error.message } }
    }
  })
  await context.addInitScript(interceptPrinting, { admin, archived, pending:source, week })
  const page = await context.newPage()
  const button = name => page.getByRole('button', { name, exact:true })
  try {
    await page.goto(origin + '/tests/fixtures/payroll-reissue.html')
    await button('Reissue check').click()
    const print = button('Print replacement')
    await print.waitFor()
    assert.equal(await print.isDisabled(), true)
    assert.equal(replacements.length, 0, 'Review alone must not consume a number')
    await page.getByRole('checkbox', { name:/I confirm/i }).check()
    const [popup] = await Promise.all([context.waitForEvent('page'), print.click()])
    const save = button('Printed — save')
    await save.and(page.locator(':enabled')).waitFor()
    assert.deepEqual(errors, [])
    assert.equal(replacements.length, 1)
    const [replacement] = replacements
    assert.notEqual(replacement.check_number, draft.check_number)
    assert.deepEqual(replacement.payload, staged.payload)
    assert.equal(replacement.reissue_source_request_id, draft.request_id)
    assert.equal(replacement.reissue_reason, 'Paper jam')
    assert.equal((await reservation(db, replacement.request_id)).status, 'printing')
    if (saved) assert.equal((await details(archived.archive_id)).row.status, 'printed')
    assert.deepEqual(await payments(), before)
    assert.equal(prints.length, 1)
    const number = String(replacement.check_number)
    assert.deepEqual(prints[0].stocks, [{ number, mode:'original', payee:'Original Worker', amount:'$700.00', dateIncluded:true }])
    assert.equal(prints[0].stubs.length, 2)
    for (const text of prints[0].stubs) {
      assert.ok(text.includes(number))
      assert.match(text, /Original withholding/)
      assert.match(text, /11\/23\/2026 - 11\/29\/2026/)
      assert.doesNotMatch(text, /Current name/)
    }
    assert.equal(prints[0].originalsLeft, 0)
    if (!saved && !popup.isClosed()) await popup.waitForEvent('close')
    for (const target of saved ? [page,popup] : [page]) {
      assert.equal(await target.locator('[data-print-mode="original"]').count(), 0)
      assert.equal(await target.locator('.payroll-micr').count(), 0)
    }
    await save.click()
    await save.waitFor({ state:'hidden' })
    assert.equal((await reservation(db, replacement.request_id)).status, 'confirmed')
    if (saved) {
      await page.getByText(`Replacement for #${draft.check_number} · Paper jam`, { exact:true }).waitFor()
      assert.equal((await details(archived.archive_id)).row.status, 'void')
      assert.deepEqual(await payments(), before, 'Saved check replacement must reuse the payment')
    } else {
      assert.equal((await reservation(db, draft.request_id)).status, 'canceled')
      assert.equal((await payments()).length, before.length + 1)
    }
    await page.locator(`.payroll-check-stock[data-check-number="${number}"][data-print-mode="copy"]`).waitFor()
    assert.equal(prints.length, 1)
    assert.deepEqual(errors, [])
    console.log(saved ? 'PASS saved payroll replacement from archive' : 'PASS pending replacement from payroll preview')
  } catch (error) {
    console.error(errors, await page.getByRole('alert').allTextContents())
    throw error
  } finally {
    await context.close()
  }
}

process.env.VITE_SUPABASE_URL = 'http://127.0.0.1:1'
process.env.VITE_SUPABASE_ANON_KEY = 'fixture'
process.env.VITE_PAYROLL_STANDBY = '0'
const port = 47981, origin = 'http://127.0.0.1:' + port
let browser, server
try {
  await db.exec('reset role')
  await db.exec(await readFile(new URL(migration, dir), 'utf8'))
  await asAdmin(db)
  server = await createServer({ root, cacheDir:'node_modules/.vite-reissue', server:{ host:'127.0.0.1', port, strictPort:true } })
  await server.listen()
  browser = await chromium.launch({ headless:true, channel:process.env.PLAYWRIGHT_CHANNEL || 'msedge' })
  await scenario(browser, origin, true)
  await scenario(browser, origin, false)
} finally {
  await browser?.close()
  await server?.close()
  await db.close()
}
