// End-to-end synthetic payroll number regression. No production or printer calls.
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { fileURLToPath, pathToFileURL } from 'node:url'
import fs from 'node:fs/promises'

const client = fileURLToPath(new URL('../',import.meta.url))
const require = createRequire(`${client}/package.json`)
const runtimeRequire = createRequire('C:/Users/Owner/.cache/codex-runtimes/codex-primary-runtime/dependencies/node/package.json')
const { chromium } = runtimeRequire('playwright')
const { createServer } = await import(pathToFileURL(require.resolve('vite')).href)
const origin = 'http://127.0.0.1:4196'
const output = fileURLToPath(new URL('../../.private-work/payroll-numbering-browser/',import.meta.url))
await fs.mkdir(output,{ recursive:true })
process.env.VITE_SUPABASE_URL = 'http://127.0.0.1:4198'
process.env.VITE_SUPABASE_ANON_KEY = 'synthetic-public-key'
const server = await createServer({ root:client,server:{ host:'127.0.0.1',port:4196,strictPort:true } })
await server.listen()
const browser = await chromium.launch({ headless:true,channel:'msedge' })
const context = await browser.newContext({ viewport:{ width:1440,height:1000 },timezoneId:'America/New_York',serviceWorkers:'block' })
const unexpected = [], errors = [], stories = []
await context.route('**/*',route => new URL(route.request().url()).origin === origin ? route.continue() : (unexpected.push(route.request().url()),route.abort()))
context.on('page',page => page.on('pageerror',error => errors.push(error.message)))
const page = await context.newPage()
page.setDefaultTimeout(12000)
const record = () => page.getByTestId('number-record').textContent().then(JSON.parse)
const createCalls = value => value.calls.filter(call => call.name === 'create_payroll_check')
const domNumbers = () => page.locator('.payroll-check-stock').evaluateAll(stocks => stocks.map(stock => stock.children[1].textContent.trim()))
async function open(scenario) {
  await page.goto(`${origin}/tests/fixtures/payroll-numbering.html?scenario=${scenario}`)
  await page.waitForFunction(() => document.querySelector('[data-testid="fixture-ready"]') || document.querySelector('[data-testid="fixture-error"]'))
  assert.equal(await page.getByTestId('fixture-error').count(),0,await page.locator('body').innerText())
}
async function clickPrint(name = 'Save and Print',count = 1) {
  await page.getByRole('button',{ name,exact:true }).click()
  await page.waitForFunction(expected => JSON.parse(document.querySelector('[data-testid="number-record"]').textContent).prints.length === expected,count)
  return record()
}
function assertSnapshot(snapshot,numbers) {
  assert.deepEqual(snapshot.map(stock => stock.number),numbers.map(String),'The exact DOM sent to print must contain each saved number')
  snapshot.forEach((stock,index) => {
    const number = String(numbers[index])
    assert.ok(stock.micr.startsWith(`C${number.padStart(6,'0')}C `),'The printed MICR must contain the same six-digit check number')
    assert.equal(stock.stubs.length,2)
    stock.stubs.forEach(stub => assert.match(stub,new RegExp(`Check #:\\s*${number}\\b`),'Both printed stubs must contain the same saved number'))
    assert.notEqual(stock.number,'88888','A different period\'s employee last number must never leak into this check')
  })
}
try {
  await open('saved')
  assert.deepEqual(await domNumbers(),['12761'],'An already-paid NJ period must show its own saved check immediately')
  let value = await record()
  assert.equal(value.issued,0);assert.equal(value.calls.length,0)
  assert.equal(await page.getByRole('button',{ name:'Print',exact:true }).isEnabled(),true)
  assert.equal(await page.getByLabel('Date for Saved NJ Worker',{ exact:true }).isDisabled(),true)
  const beforeSaved = JSON.stringify(value.checks[0])
  value = await clickPrint('Print')
  assertSnapshot(value.prints[0],[12761])
  assert.equal(value.calls.length,0,'Reprinting an already-paid NJ period must perform no mutations')
  assert.equal(JSON.stringify(value.checks[0]),beforeSaved)
  assert.match(value.prints[0][0].stock.replace(/\s+/g,''),/\$720/,'The original saved amount must replace changed live wages')
  assert.match(value.prints[0][0].stock,/11\/28\/26/,'The original payment date must remain on the reprint')
  stories.push('Saved NJ check 12761 appears immediately despite a different employee last number; original amount/date and all printed number locations survive reprint with zero mutations')

  await open('new')
  value = await record()
  assert.equal(value.issued,0);assert.equal(value.calls.length,0)
  assert.deepEqual(await domNumbers(),['Automatic'],'A new preview must explicitly explain automatic numbering without using an earlier employee check number')
  await page.emulateMedia({ media:'print' })
  assert.equal(await page.locator('.print-payroll-sheet').isVisible(),false,'Native browser printing must not print an unnumbered draft')
  assert.equal(await page.locator('.pending-check-print-message').isVisible(),true)
  assert.equal((await record()).issued,0,'A native print preview must not allocate a check number')
  await page.emulateMedia({ media:'screen' })
  value = await clickPrint()
  assert.equal(value.issued,1);assert.equal(createCalls(value).length,1)
  assertSnapshot(value.prints[0],[99001])
  await page.emulateMedia({ media:'print' })
  assert.equal(await page.locator('.print-payroll-sheet').isVisible(),true,'Numbered stock must be visible in the actual print stylesheet')
  assert.equal(await page.locator('.pending-check-print-message').isVisible(),false)
  await page.emulateMedia({ media:'screen' })
  value = await clickPrint('Print',2)
  assertSnapshot(value.prints[1],[99001]);assert.equal(createCalls(value).length,1)
  stories.push('A new draft consumes no number until confirmation; its assigned 99001 is present in the actual print DOM, MICR and both stubs, and repeat printing never allocates again')
  stories.push('Native print CSS hides an unnumbered draft and displays the save-first explanation, then shows the numbered check after confirmation without another allocation')

  await open('mixed')
  assert.deepEqual(await domNumbers(),['12761','Automatic'])
  value = await clickPrint()
  assertSnapshot(value.prints[0],[12761,99001])
  assert.equal(createCalls(value).length,1,'A mixed batch must issue only its new employee check')
  assert.equal(createCalls(value)[0].payload.p_employee_id,'new-nj')
  assert.equal(value.payments.filter(payment => payment.employee_id === 'saved-nj').length,1)
  stories.push('Mixed saved/new NJ batches retain 12761 and allocate only one new number, with every number committed before printing')

  await open('mixed-company-pa')
  value = await clickPrint()
  assertSnapshot(value.prints[0],[12761,99001,99002])
  assert.equal(createCalls(value).length,2,'PA and grouped company get one number each; saved NJ is untouched')
  assert.equal(createCalls(value)[0].payload.p_employee_id,'new-pa')
  assert.equal(createCalls(value)[1].payload.p_employee_id,'company-a')
  assert.match(value.prints[0][2].stock,/Synthetic Company/)
  assert.equal(value.payments.filter(payment => payment.employee_id.startsWith('company-')).length,2)
  stories.push('Saved NJ, new PA and grouped-company printing share verified numbers, while the company receives one check for its two payments')

  await open('missing-number')
  await page.getByRole('button',{ name:'Save and Print',exact:true }).click()
  await page.getByRole('alert').first().waitFor()
  value = await record()
  assert.equal(value.prints.length,0,'A confirmation without a valid number must never open a print job')
  assert.equal(value.issued,1)
  assert.equal(await page.getByRole('button',{ name:'Save and Print',exact:true }).isDisabled(),true)
  stories.push('A malformed saved response cannot print a numberless check or silently retry issuing another number')
  assert.deepEqual(errors,[]);assert.deepEqual(unexpected,[])
  const summary = { passed:true,mode:'synthetic local UI; no production or physical printing',stories }
  await fs.writeFile(`${output}/summary.json`,JSON.stringify(summary,null,2)+'\n')
  console.log(JSON.stringify(summary,null,2))
} catch (error) {
  await page.screenshot({ path:`${output}/failure.png`,fullPage:true }).catch(() => {})
  await fs.writeFile(`${output}/failure.json`,JSON.stringify({ error:error.message,body:await page.locator('body').innerText(),unexpected,errors },null,2))
  throw error
} finally { await context.close();await browser.close();await server.close() }
