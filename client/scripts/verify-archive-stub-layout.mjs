// Synthetic print geometry only. No database, external API or physical printer.
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { fileURLToPath, pathToFileURL } from 'node:url'
import fs from 'node:fs/promises'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
const root = fileURLToPath(new URL('../', import.meta.url))
const require = createRequire(`${root}/package.json`)
const runtime = createRequire('C:/Users/Owner/.cache/codex-runtimes/codex-primary-runtime/dependencies/node/package.json')
const { chromium } = runtime('playwright')
const { createServer } = await import(pathToFileURL(require.resolve('vite')).href)
const output = fileURLToPath(new URL('../../.private-work/archive-stub-layout/', import.meta.url))
await fs.mkdir(output, { recursive:true })
const server = await createServer({ root, server:{ host:'127.0.0.1', port:4215, strictPort:true } })
await server.listen()
const browser = await chromium.launch({ headless:true, channel:'msedge' })
const context = await browser.newContext({ viewport:{ width:1100, height:1200 }, timezoneId:'America/New_York' })
const errors = [], unexpected = [], metrics = {}
await context.route('**/*', route => new URL(route.request().url()).origin === 'http://127.0.0.1:4215' ? route.continue() : (unexpected.push(route.request().url()), route.abort()))
const page = await context.newPage()
page.on('pageerror', error => errors.push(error.message))
try {
  for (const mode of ['full', 'restored', 'unavailable', 'no-deductions', 'max', 'pa-four', 'fractional', 'missing-earnings']) {
    await page.goto(`http://127.0.0.1:4215/tests/fixtures/archive-stub-layout.html?mode=${mode}`)
    await page.locator('.payroll-stub-copy').first().waitFor()
    await page.evaluate(() => document.fonts.ready)
    await page.emulateMedia({ media:'print' })
    metrics[mode] = await page.evaluate(() => {
      const box = node => { const r = node.getBoundingClientRect(); return { x:r.x, y:r.y, width:r.width, height:r.height, bottom:r.bottom } }
      const sheet = document.querySelector('.print-payroll-sheet')
      const bankPayee = document.querySelector('.payroll-check-stock').children[3]
      return { sheet:box(sheet), bank:box(document.querySelector('.payroll-check-stock')),
        bankPayee:{ ...box(bankPayee), text:bankPayee.textContent, scrollWidth:bankPayee.scrollWidth, clientWidth:bankPayee.clientWidth, fontSize:getComputedStyle(bankPayee).fontSize },
        bankElements:[...document.querySelector('.payroll-check-stock').children].map(box),
        stubs:[...document.querySelectorAll('.payroll-stub-copy')].map(node => ({ ...box(node), text:node.innerText,
          headings:[...node.querySelectorAll('div')].filter(child => ['WEEKLY TIME REPORT', 'EMPLOYEE TAXES'].includes(child.textContent)).map(child => ({ text:child.textContent, ...box(child) })),
          tables:[...node.querySelectorAll('table')].map(table => ({ ...box(table), rows:table.rows.length })) })),
      }
    })
    await page.pdf({ path:`${output}/${mode}.pdf`, printBackground:true, preferCSSPageSize:true })
    const { stdout } = await promisify(execFile)('pdfinfo', [`${output}/${mode}.pdf`])
    assert.match(stdout, /Pages:\s+1\b/, `${mode} must print one page`)
    assert.match(stdout, /Page size:\s+612 x 792 pts/, `${mode} must use Letter`)
    await page.screenshot({ path:`${output}/${mode}.png`, fullPage:true })
  }
  await fs.writeFile(`${output}/metrics.json`, JSON.stringify(metrics, null, 2) + '\n')
  if (!process.argv.includes('--measure-only')) {
    const close = (a, b, label) => assert.ok(Math.abs(a - b) < 0.2, `${label}: ${a} versus ${b}`)
    for (const mode of ['restored', 'unavailable', 'no-deductions', 'max', 'pa-four', 'fractional', 'missing-earnings']) {
      assert.equal(metrics[mode].stubs.length, 2)
      close(metrics[mode].bank.y, metrics.full.bank.y, `${mode} bank y`)
      close(metrics[mode].bank.height, metrics.full.bank.height, `${mode} bank height`)
      for (const [index, element] of metrics[mode].bankElements.entries()) {
        close(element.x, metrics.full.bankElements[index].x, `${mode} bank field ${index} x`)
        close(element.y, metrics.full.bankElements[index].y, `${mode} bank field ${index} y`)
      }
      for (const [index, stub] of metrics[mode].stubs.entries()) {
        close(stub.y, metrics.restored.stubs[index].y, `${mode} copy ${index} anchor`)
        assert.ok(stub.bottom <= metrics[mode].sheet.bottom, `${mode} copy ${index} clipped`)
        assert.match(stub.text, /WEEKLY TIME REPORT/)
        assert.match(stub.text, /EMPLOYEE TAXES/)
        assert.equal(stub.tables[2].rows, 9, 'Seven weekdays plus heading and total')
        assert.equal(stub.tables[3].rows, 9, 'Seven tax slots plus heading and original total')
      }
      assert.ok(metrics[mode].stubs[0].bottom < metrics[mode].stubs[1].y, `${mode} copies overlap`)
    }
    for (const stub of metrics.unavailable.stubs) {
      assert.match(stub.text, /Employee tax as paid/)
      assert.match(stub.text, /50\.00/)
      assert.doesNotMatch(stub.text, /Social Security|Federal Income Tax|\$0\.00/)
      assert.ok(stub.tables[2].rows === 9)
      assert.ok((stub.text.match(/—/g) || []).length >= 37, 'Unknown daily values and YTD use dashes')
    }
    for (const stub of metrics.fractional.stubs) {
      for (const amount of ['$400.13', '$7.25', '$407.38', '$247.38', '$1,234.56']) assert.ok(stub.text.includes(amount), `Saved cents ${amount} must remain exact without jurisdiction metadata`)
    }
    for (const stub of metrics['missing-earnings'].stubs) {
      assert.match(stub.text, /Regular Pay\s+50\.00\s+—/)
      assert.match(stub.text, /Overtime Pay\s+0\.00\s+—/)
      assert.match(stub.text, /Gross Pay\s+\$880/)
      assert.match(stub.text, /TOTAL\s+50\.00/)
    }
    assert.ok(metrics.max.bankPayee.scrollWidth <= metrics.max.bankPayee.clientWidth + 1, 'A long archived payee must fit without truncation')
    assert.ok(metrics.max.bankPayee.width <= 112 * 96 / 25.4 + 1, 'A long archived payee must remain left of the bank amount')
    assert.equal(metrics.max.bankPayee.text.trim(), 'Alexandra Catherine Montgomery Vanderbilt Jefferson Washington Alexandra Catherine Montgomery Vanderbilt Jefferson Washington', 'Fit the complete original name')
    assert.deepEqual(errors, []); assert.deepEqual(unexpected, [])
  }
  console.log(JSON.stringify({ passed:true, mode:'synthetic geometry', metrics:Object.fromEntries(Object.entries(metrics).map(([mode, value]) => [mode, { bank:value.bank, stubs:value.stubs.map(({ x, y, width, height, bottom }) => ({ x, y, width, height, bottom })) }])) }, null, 2))
} finally { await context.close(); await browser.close(); await server.close() }
