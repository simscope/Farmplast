import test from 'node:test'
import assert from 'node:assert/strict'
import { canonicalCheckNumber, checkStockPresentation, checkMicrFieldLayout, MICR_PITCH_MM, micrPositionRightMm } from '../src/utils/checkStock.js'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { createServer } from 'vite'
import { parseManualCheckAmount } from '../src/utils/manualCheck.js'

test('the check figure is a single decimal amount matching the written cents across all stock types', async () => {
  const server = await createServer({ server: { middlewareMode: true, watch: null, hmr: false }, appType: 'custom' })
  try {
    const { default: Payroll } = await server.ssrLoadModule('/src/components/payroll/PayrollCheck.jsx')
    const { default: Company } = await server.ssrLoadModule('/src/components/payroll/CompanyPayrollCheck.jsx')
    const render = (Component, props) => renderToStaticMarkup(createElement(Component, {
      checkNumber: 1, payDate: '2026-12-14', showEmployeeCopy: false, showEmployerCopy: false, ...props,
    }))
    const figures = html => [...html.matchAll(/class="payroll-check-amount"[^>]*>([^<]*)<\/div>/g)].map(m => m[1])
    for (const [value, result] of [[548, '$548.00'], [12.5, '$12.50'], [0.01, '$0.01'], [1.005, '$1.01'], [7.999, '$8.00']]) {
      const html = render(Payroll, { totals: { netPay: 1 }, checkAmount: value })
      assert.deepEqual(figures(html), [result])
      assert.ok(html.includes(`and ${result.slice(-2)}/100`))
      assert.doesNotMatch(html, /100\/100/)
    }
    assert.deepEqual(figures(render(Company, { totals: { totalLabor: 78.9 } })), ['$78.90'])
    for (const [raw, expected] of [['', ''], ['548', '$548.00'], ['.05', '$0.05'], ['999,999,999.99', '$999999999.99']]) {
      const html = render(Payroll, { manualFields: { payee: 'VOID', amount: parseManualCheckAmount(raw), memo: '' } })
      assert.deepEqual(figures(html), [expected, expected, expected])
      assert.doesNotMatch(html, /data-large-check-text="true"/)
      const large = render(Payroll, { largeCheckText: true, manualFields: { payee: 'VOID', amount: parseManualCheckAmount(raw), memo: '' } })
      assert.deepEqual(figures(large), figures(html))
      assert.equal((large.match(/data-large-check-text="true"/g) || []).length, 3)
      assert.doesNotMatch(large, /class="payroll-micr"/)
      assert.equal(large.replace(/<[^>]*>/g, ''), html.replace(/<[^>]*>/g, ''))
    }
  } finally {
    await server.close()
  }
})

test('one canonical check number feeds the visible serial and original MICR', () => {
  for (const number of [12666, 12668, 12669]) {
    for (const input of [number, String(number), `00${number}`]) {
      const stock = checkStockPresentation({ checkNumber: input, printMode: 'original', originalAuthorized: true })
      assert.equal(stock.mode, 'original')
      assert.equal(stock.visibleNumber, String(number))
      assert.equal(stock.micrNumber, `0${number}`)
      assert.equal(Number(stock.micrNumber), Number(stock.visibleNumber))
    }
  }
})

test('no number or employee fallback may create a negotiable zero/pending/invalid check', () => {
  for (const input of [undefined, null, '', 'pending', 'Automatic', 0, '000', -1, 1.5,
    NaN, Infinity, true, {}, [], '12 666', ' 12666', '12666 ', '1e5', '12.0', 2147483648]) {
    assert.equal(canonicalCheckNumber(input), null, `invalid serial ${String(input)}`)
    const stock = checkStockPresentation({ checkNumber: input, printMode: 'original', originalAuthorized: true })
    assert.equal(stock.mode, 'draft')
    assert.equal(stock.visibleNumber, '—')
    assert.equal(stock.micrNumber, null)
    assert.equal(stock.label, 'DRAFT — NOT VALID')
  }
})

test('omitting or forging original authorization leaves no negotiable MICR', () => {
  for (const printMode of [undefined, 'copy', 'draft', 'unknown', 'original']) {
    const stock = checkStockPresentation({ checkNumber: 12668, printMode })
    assert.equal(stock.original, false)
    assert.equal(stock.micrNumber, null)
    assert.equal(stock.visibleNumber, '12668')
  }
  assert.equal(checkStockPresentation({ checkNumber: 12668 }).label, 'COPY — NOT NEGOTIABLE')
  assert.equal(checkStockPresentation({ checkNumber: 12668, printMode: 'original' }).mode, 'draft')
})

test('canonical serial accepts the complete database integer range without truncating digits', () => {
  assert.equal(canonicalCheckNumber(1), '1')
  assert.equal(canonicalCheckNumber('2147483647'), '2147483647')
  const stock = checkStockPresentation({ checkNumber: 2147483647, printMode: 'original', originalAuthorized: true })
  assert.equal(stock.micrNumber, '2147483647')
  assert.equal(stock.visibleNumber, stock.micrNumber)
})

test('MICR fields keep their numbered positions as the serial grows', () => {
  assert.equal(MICR_PITCH_MM, 3.175)
  assert.ok(Math.abs(micrPositionRightMm(45) - 147.20548502604166) < 1e-9)
  for (const serial of ['000001', '012666', '012668', '012669', '999999', '1000000', '2147483647']) {
    const layout = checkMicrFieldLayout(serial)
    assert.equal(layout.serial.last, 45)
    assert.equal(layout.serial.first, 46 + serial.length)
    assert.deepEqual(layout.transit, { first: 43, last: 33, rightMm: micrPositionRightMm(33) })
    assert.deepEqual(layout.account, { first: 31, last: 21, rightMm: micrPositionRightMm(21) })
    // Position44 is the reserved EPC separator; position32 remains blank.
    assert.equal(layout.serial.last - layout.transit.first, 2)
    assert.equal(layout.transit.last - layout.account.first, 2)
  }
})

test('all stock wrappers default to non-negotiable copies and cannot use forged original permits', async () => {
  const server = await createServer({ server: { middlewareMode: true, watch: null, hmr: false }, appType: 'custom' })
  try {
    const [{ default: Stock }, { default: Payroll }, { default: Company }] = await Promise.all([
      server.ssrLoadModule('/src/components/payroll/CheckStockPrint.jsx'),
      server.ssrLoadModule('/src/components/payroll/PayrollCheck.jsx'),
      server.ssrLoadModule('/src/components/payroll/CompanyPayrollCheck.jsx'),
    ])
    const props = { fullName: 'Synthetic Payee', companyName: 'Synthetic Company', checkNumber: 12668,
      employee: { last_check_number: 12666 }, totals: { netPay: 0 }, payDate: '2026-12-11' }
    const stockModes = html => [...html.matchAll(/<div[^>]* data-print-mode="([^"]+)"/g)].map(match => match[1])
    const bankEncoding = /class="payroll-micr"|C012668C|A\d{9}A \d+C/
    for (const Component of [Stock, Payroll, Company]) {
      const html = renderToStaticMarkup(createElement(Component, props))
      assert.deepEqual(stockModes(html), ['copy'])
      assert.match(html, /COPY — NOT NEGOTIABLE/)
      assert.match(html, /NOT VALID FOR PAYMENT/)
      assert.doesNotMatch(html, bankEncoding)
      for (const badNumber of [undefined, 'pending', 0]) {
        const draft = renderToStaticMarkup(createElement(Component, { ...props, checkNumber: badNumber, printMode: 'original', originalPrintPermit: {} }))
        assert.deepEqual(stockModes(draft), ['draft'])
        assert.doesNotMatch(draft, /data-check-number="12666"|class="payroll-micr"/)
      }
      const forged = renderToStaticMarkup(createElement(Component, { ...props, printMode: 'original', originalPrintPermit: { checkNumber: 12668, active: true } }))
      assert.deepEqual(stockModes(forged), ['draft'])
      assert.doesNotMatch(forged, bankEncoding)
    }
    const manual = renderToStaticMarkup(createElement(Payroll, { ...props, printMode: 'original', originalPrintPermit: {},
      manualFields: { payee: 'Synthetic Payee', amount: null, memo: '' } }))
    assert.deepEqual(stockModes(manual), ['draft', 'copy', 'copy'])
    assert.doesNotMatch(manual, bankEncoding)

    // The fake RPC is deliberately in-memory. Exercise the actual opaque permit
    // module shared by these SSR components, without invoking a native printer.
    const { createCheckPrintRequest, claimOriginalCheckPrints, printClaimedCheckOriginals } = await server.ssrLoadModule('/src/utils/checkPrintReservations.js')
    for (const [index, Component] of [Stock, Payroll, Company].entries()) {
      const number = [12666, 12668, 12669][index]
      const payload = { payee: 'Synthetic Payee', pay_date: '2026-12-11', amount_cents: 0, memo: 'VOID SAMPLE' }
      const row = { request_id: crypto.randomUUID(), kind: 'manual', check_number: number, status: 'printing', payload }
      const request = createCheckPrintRequest('manual', row)
      const claims = await claimOriginalCheckPrints({ async rpc(name, args) {
        assert.equal(name, 'claim_check_original_print_batch')
        const [{ attempt_id: attempt }] = args.p_requests
        return { data: { granted: true, permits: [{ granted: true, attempt_id: attempt,
          reservation: { ...row, original_print_attempt: attempt, original_print_claimed_at: '2026-12-11T12:00:00Z' } }] } }
      } }, [request])
      const originalProps = { ...props, checkNumber: number, printMode: 'original', originalPrintPermit: claims[0].permit }
      const render = extra => renderToStaticMarkup(createElement(Component, { ...originalProps, ...extra }))
      assert.deepEqual(stockModes(render()), ['draft'], 'A claimed permit remains inactive before the native-print stack')
      let snapshot, restored = false
      const attributes = new Map()
      const target = { document: { documentElement: { setAttribute: (key, value) => attributes.set(key, value), removeAttribute: key => attributes.delete(key) } },
        print() { assert.equal(attributes.get('data-check-original-print-active'), 'true'); assert.match(snapshot, /class="payroll-micr"/) } }
      printClaimedCheckOriginals(target, claims, {
        renderOriginal() {
          snapshot = render()
          assert.deepEqual(stockModes(snapshot), ['original'])
          assert.match(snapshot, new RegExp(`class="payroll-check-number"[^>]*>${number}<`))
          assert.match(snapshot, new RegExp(`data-micr-field="serial"[^>]*>C0${number}C<`))
          assert.deepEqual(stockModes(render({ checkNumber: number + 1 })), ['draft'], 'An active permit cannot print a different serial')
          if (Component === Payroll) {
            const three = render({ manualFields: { payee: 'Synthetic Payee', amount: null, memo: '' } })
            assert.deepEqual(stockModes(three), ['original', 'copy', 'copy'])
            assert.equal([...three.matchAll(/class="payroll-micr"/g)].length, 1)
          }
        },
        renderCopy() { restored = true },
      })
      assert.equal(restored, true)
      assert.equal(attributes.size, 0)
      assert.deepEqual(stockModes(render()), ['draft'], 'A consumed/revoked permit cannot render another original')
    }
  } finally {
    await server.close()
  }
})
