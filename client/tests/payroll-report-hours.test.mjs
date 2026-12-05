import test from 'node:test'
import assert from 'node:assert/strict'
import { createServer } from 'vite'
import { calculatePayrollTotals } from '../src/utils/payrollMath.js'
import { calculatePaystubDetails, paPayrollCheckFields } from '../src/utils/payrollTaxSnapshot.js'
import { payrollReportTimeFields } from '../src/utils/payrollReportTime.js'

const employee = {
  id: 'report-worker', first_name: 'Report', last_name: 'Worker', employee_number: 999,
  plant_location: 'PA', employer_form: 'W2', pay_type: 'hourly', hourly_rate: 16,
  overtime_enabled: true, downtime_enabled: false,
}
const period = { periodStart: '2026-11-23', periodEnd: '2026-11-29' }
const logs = ['2026-11-24', '2026-11-25', '2026-11-27'].map(work_date => ({
  work_date, time_in: '07:00', time_out: '19:00', lunch_hours: 1,
  source: 'manual', manually_edited: true,
}))
const payment = {
  id: 'legacy', total_labor: 500, employee_tax: 79.66, net_pay: 420,
  paid_at: '2026-11-30T17:00:00Z', tax_snapshot: null,
}

function reportRow(currentLogs = logs, recordedPayment = payment, worker = employee) {
  const workTotals = calculatePayrollTotals(currentLogs, worker)
  const paidDetails = calculatePaystubDetails({
    ...period, employee: worker, logs: workTotals.rows, recordedPayment,
  })
  const totals = {
    ...workTotals, ...paPayrollCheckFields(paidDetails),
    ...payrollReportTimeFields(workTotals),
  }
  return {
    employee: worker, totals, rows: totals.rows,
    rowsByDate: Object.fromEntries(totals.rows.map(row => [row.work_date, row])),
  }
}

test('weekly PA display retains manual work-log hours without changing the issued payment', () => {
  const original = structuredClone({ employee, logs, payment })
  const row = reportRow()
  assert.equal(row.rows.length, 3)
  assert.equal(row.totals.totalReg, 33)
  assert.equal(row.totals.mainHours, 33)
  assert.equal(row.totals.overtimeHours, 0)
  assert.equal(row.rowsByDate['2026-11-27'].reg_hours, 11)
  assert.equal(row.totals.totalLabor, 500)
  assert.equal(row.totals.employeeTaxNum, 79.66)
  assert.equal(row.totals.netPay, 420)
  assert.equal(row.totals.taxMeta.historicalBreakdownUnavailable, true)
  assert.deepEqual({ employee, logs, payment }, original)

  // The historical check/paystub adapter must still avoid inventing details.
  const check = paPayrollCheckFields(calculatePaystubDetails({
    ...period, employee, logs, recordedPayment: payment,
  }))
  assert.equal(check.totalReg, 0)
  assert.deepEqual(check.rows, [])
})

test('weekly overnight hours and overtime follow the work log, independently of paid earnings', () => {
  const nightLogs = [23, 24, 25, 26, 27].map(day => ({
    work_date: `2026-11-${day}`, time_in: '19:00', time_out: '07:00',
    lunch_hours: 1, source: 'manual', manually_edited: true,
  }))
  const row = reportRow(nightLogs)
  assert.equal(row.totals.totalReg, 55)
  assert.equal(row.totals.mainHours, 40)
  assert.equal(row.totals.overtimeHours, 15)
  assert.equal(row.rowsByDate['2026-11-23'].shift_letter, 'N')
  assert.equal(row.totals.totalLabor, 500)
  assert.equal(row.totals.netPay, 420)
})

test('a paid snapshot keeps its amounts while the weekly report shows subsequent work-log edits', () => {
  const tax_snapshot = {
    version: 1, jurisdiction: 'PA', mainHours: 25, overtimeHours: 0,
    regularRate: 20, overtimeRate: 30, mainLabor: 500, overtimeLabor: 0,
    workRows: [], employeeTaxes: [{ key: 'federalIncomeTax', amount: 79.66 }],
    taxMeta: { jurisdiction: 'PA', isReady: true },
  }
  for (const workRows of [undefined, [], [{ ...logs[0], reg_hours: 25 }]]) {
    const saved = { ...payment, tax_snapshot: { ...tax_snapshot, workRows } }
    const before = structuredClone(saved)
    const row = reportRow(logs, saved)
    assert.equal(row.totals.totalReg, 33)
    assert.equal(row.rows.length, 3)
    assert.equal(row.totals.totalLabor, 500)
    assert.equal(row.totals.netPay, 420)
    assert.equal(row.totals.mainLabor, 500)
    assert.deepEqual(saved, before)
  }
})

test('an empty current work log has zero weekly hours and leaves recorded money intact', () => {
  const row = reportRow([])
  assert.equal(row.totals.totalReg, 0)
  assert.equal(row.totals.overtimeHours, 0)
  assert.equal(row.rows.length, 0)
  assert.equal(row.totals.totalLabor, 500)
  assert.equal(row.totals.netPay, 420)
})

test('NJ work-log fields retain their existing calculation', () => {
  const worker = { ...employee, plant_location: 'NJ' }
  const totals = calculatePayrollTotals(logs, worker)
  assert.deepEqual({ ...totals, ...payrollReportTimeFields(totals) }, totals)
})

test('printed legacy PA rows and mixed-report hour summaries remain visible', async () => {
  const server = await createServer({
    define: {
      'import.meta.env.VITE_SUPABASE_URL': JSON.stringify('https://example.supabase.co'),
      'import.meta.env.VITE_SUPABASE_ANON_KEY': JSON.stringify('test-anon-key'),
    },
    optimizeDeps: { noDiscovery: true },
    server: { middlewareMode: true, watch: null, hmr: false }, appType: 'custom',
    plugins: [{
      name: 'expose-weekly-report-renderer', enforce: 'pre',
      transform(code, id) {
        if (id.replaceAll('\\', '/').endsWith('/src/components/PayrollReport.jsx')) {
          return `${code}\nexport { buildPayrollReportHtml };`
        }
      },
    }],
  })
  try {
    const { buildPayrollReportHtml } = await server.ssrLoadModule('/src/components/PayrollReport.jsx')
    const week = { startText: period.periodStart, endText: period.periodEnd,
      days: Array.from({ length: 7 }, (_, index) => new Date(`2026-11-${23 + index}T12:00:00`)) }
    const current = reportRow(logs, null, { ...employee, id: 'unpaid', first_name: 'Unpaid' })
    for (const excludedOnly of [false, true]) {
      const html = buildPayrollReportHtml(week, [reportRow(), current], { plantLocation: 'PA', excludedOnly })
      assert.equal((html.match(/<b>11h<\/b>/g) || []).length, 6)
      assert.match(html, /<span>Total hours<\/span><b>66<\/b>/)
      assert.match(html, /<span>OT hours<\/span><b>0<\/b>/)
      assert.match(html, /<td class="num">33<\/td>/)
      assert.match(html, /<td class="num strong">0<\/td>/)
      assert.match(html, /<td class="num strong">\$500\.00<\/td>/)
      assert.match(html, /<td class="num strong net-cell">\$420\.00<\/td>/)
      assert.match(html, /Hours are from the current work log/)
      // Missing historical financial detail remains explicit, rather than
      // being regenerated from the updated 33 hours and current hourly rate.
      assert.match(html, /<td class="num">—<\/td>/)
    }
  } finally { await server.close() }
})
