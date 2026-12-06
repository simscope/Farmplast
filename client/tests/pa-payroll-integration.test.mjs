import test from 'node:test'
import assert from 'node:assert/strict'
import { verifiedResidence } from './fixtures/verifiedResidence.mjs'
import { calculatePaystubDetails as calculateCurrentPaystub } from '../src/lib/payrollTaxMath.js'
import { calculatePaystubDetails, paPayrollCheckFields, assertPaCheckAmount } from '../src/utils/payrollTaxSnapshot.js'
import { savePrintedPayrollRows } from '../src/utils/payrollPrint.js'
import { saveEmployeePayment } from '../src/utils/paymentHistory.js'
import { getPayrollPaymentDate, getPayrollYtdTotals } from '../src/utils/payrollYtd.js'

const settings = {
  ...verifiedResidence,
  resident: true, resident_psd: '410601', resident_eit_rate: 1.75,
  work_psd: '410601', work_eit_rate: 0.5, lst_annual: 52,
  lst_prior_withheld: 0, opening_year: 2026,
}
const input = {
  employee: { id: 'pa-worker', plant_location: 'PA', employer_form: 'W2', pay_type: 'one_time', monthly_salary: 1000 },
  taxProfile: { pa_tax_settings: settings },
  periodStart: '2026-11-23', periodEnd: '2026-11-29', paymentDate: '2026-11-30',
}
const week = { startText: input.periodStart, endText: input.periodEnd }
const rowFor = (details, id = 'pa-worker') => ({
  employee: { ...input.employee, id }, paymentDate: details.taxMeta.paymentDate,
  checkTotals: paPayrollCheckFields(details),
})

function database() {
  const tables = { employee_payments: [], payroll_checks: [], employees: [] }
  const calls = []
  let number = 100
  return {
    tables, calls,
    async rpc(name, payload) {
      calls.push({ name, payload })
      if (name === 'create_payroll_check') {
        const check = { id: `check-${++number}`, check_number: number, status: 'draft', voided_at: null }
        for (const [key, value] of Object.entries(payload)) check[key.slice(2)] = value
        tables.payroll_checks.push(check)
        return { data: check, error: null }
      }
      const check = tables.payroll_checks.find(row => row.id === payload.p_check_id)
      assert.ok(check.tax_snapshot, 'PA snapshot is saved before check confirmation')
      check.status = 'printed'
      return { data: check, error: null }
    },
    from(table) {
      let action = 'select', values, single = false, limit = Infinity
      const predicates = []
      const query = {
        select() { return query },
        eq(key, value) { predicates.push(row => key === 'tax_snapshot' ? JSON.stringify(row[key]) === value : row[key] === value); return query },
        in(key, values) { predicates.push(row => values.includes(row[key])); return query },
        is(key, value) { predicates.push(row => (row[key] ?? null) === value); return query },
        order() { return query },
        limit(value) { limit = value; return query },
        maybeSingle() { single = true; return query },
        update(payload) { action = 'update'; values = payload; return query },
        insert(payload) { action = 'insert'; values = payload; return query },
        then(resolve, reject) {
          try {
            let rows = tables[table].filter(row => predicates.every(predicate => predicate(row))).slice(0, limit)
            if (action === 'insert') {
              const saved = { id: `payment-${tables[table].length + 1}`, ...structuredClone(values) }
              tables[table].push(saved); rows = [saved]
            }
            if (action === 'update') rows.forEach(row => Object.assign(row, structuredClone(values)))
            if (action !== 'select') calls.push({ table, action, values: structuredClone(values) })
            return Promise.resolve({ data: single ? rows[0] || null : rows, error: null }).then(resolve, reject)
          } catch (error) { return Promise.reject(error).then(resolve, reject) }
        },
      }
      return query
    },
  }
}

test('PA adapters preserve exact tax cents, gross and snapshot through check and payment storage', async () => {
  const details = calculatePaystubDetails(input)
  assert.equal(details.totalEmployeeTaxes, 204.44)
  assert.equal(details.netPay, 795.56)
  const row = rowFor(details)
  const db = database()
  await savePrintedPayrollRows(db, week, [row])
  const payment = db.tables.employee_payments[0]
  const check = db.tables.payroll_checks[0]
  assert.equal(payment.employee_tax, 204.44)
  assert.equal(payment.net_pay, 795.56)
  assert.equal(check.net_pay, 795.56)
  assert.equal(getPayrollPaymentDate(payment.paid_at), '2026-11-30')
  assert.deepEqual(payment.tax_snapshot, details.taxSnapshot)
  assert.deepEqual(check.tax_snapshot, payment.tax_snapshot)
  await assert.rejects(savePrintedPayrollRows(db, week, [row]), /already been paid/)
  assert.equal(db.calls.filter(call => call.name === 'create_payroll_check').length, 1)

  const { id: ignoredId, ...retryPayload } = payment
  assert.ok(ignoredId)
  const writesBeforeRetry = db.calls.length
  await saveEmployeePayment(db, retryPayload)
  assert.equal(db.calls.length, writesBeforeRetry, 'an exact confirmation retry does not rewrite the paid snapshot')
  await assert.rejects(saveEmployeePayment(db, { ...retryPayload, net_pay: 800 }), /cannot be replaced/)
})

test('saved PA check reprints with original amounts/date even after employee settings and wages change', async () => {
  const db = database()
  const original = calculatePaystubDetails(input)
  await savePrintedPayrollRows(db, week, [rowFor(original)])
  const payment = db.tables.employee_payments[0]
  const ytd = getPayrollYtdTotals([payment], { employeeId: input.employee.id, periodStart: input.periodStart, periodEnd: input.periodEnd })
  const reopened = calculatePaystubDetails({
    ...input, employee: { ...input.employee, monthly_salary: 5000 }, taxProfile: {},
    ...ytd, recordedPayment: ytd.referencePayment,
  })
  assert.equal(reopened.grossPay, 1000)
  assert.equal(reopened.netPay, 795.56)
  assert.equal(reopened.taxMeta.paymentDate, '2026-11-30')
  assert.deepEqual(reopened.employeeTaxes, original.employeeTaxes)
  const reprint = rowFor(reopened)
  const count = db.calls.length
  await savePrintedPayrollRows(db, week, [reprint])
  assert.equal(db.calls.length, count, 'reprint never creates another check or overwrites history')
  assert.equal(reprint.print_check_number, 101)
})

test('legacy PA payment preserves authoritative aggregates and marks unavailable tax/earnings details', () => {
  const recordedPayment = { id: 'legacy', total_labor: 1000, employee_tax: 192, net_pay: 808, paid_at: '2026-11-20T17:00:00Z' }
  const details = calculatePaystubDetails({ ...input, recordedPayment, priorYtdGross: 2000, priorYtdEmployeeTaxes: 300, priorYtdNetPay: 1700 })
  assert.equal(details.totalEmployeeTaxes, 192)
  assert.equal(details.netPay, 808)
  assert.equal(details.ytdEmployeeTaxes, 492)
  assert.equal(details.ytdNetPay, 2508)
  assert.equal(details.taxMeta.historicalBreakdownUnavailable, true)
  assert.deepEqual(details.employeeTaxes.map(tax => tax.key), ['recordedEmployeeTaxes'])
  assert.equal(details.taxSnapshot, null)
})

test('missing PA setup does not block a mixed batch and its warnings follow the saved check and payment', async () => {
  const ready = rowFor(calculatePaystubDetails(input))
  const incomplete = rowFor(calculatePaystubDetails({ ...input, taxProfile: {} }), 'incomplete')
  const db = database()
  assert.equal(incomplete.checkTotals.taxMeta.isReady, true)
  assert.ok(incomplete.checkTotals.taxMeta.warnings.length > 0)
  await savePrintedPayrollRows(db, week, [ready, incomplete])
  assert.equal(db.tables.payroll_checks.length, 2)
  assert.equal(db.tables.employee_payments.length, 2)
  const check = db.tables.payroll_checks.find(row => row.employee_id === 'incomplete')
  const payment = db.tables.employee_payments.find(row => row.employee_id === 'incomplete')
  assert.equal(check.status, 'printed')
  assert.deepEqual(check.tax_snapshot.taxMeta.warnings, incomplete.checkTotals.taxMeta.warnings)
  assert.deepEqual(payment.tax_snapshot, check.tax_snapshot)
  assert.equal(payment.net_pay, incomplete.checkTotals.netPay)
  assert.throws(() => assertPaCheckAmount(ready.checkTotals, 796), /must match calculated net pay/)
})

test('saved Muncy rates without an address retain the same payable amount and a persistent warning', async () => {
  const unverified = { ...settings, residence_state: '', address_version: '', address_effective_date: '', location_verified: false, resident_psd: '' }
  const details = calculatePaystubDetails({ ...input, taxProfile: { pa_tax_settings: unverified } })
  assert.equal(details.netPay, 795.56)
  assert.equal(details.taxMeta.isReady, true)
  assert.equal(details.taxMeta.filingReady, false)
  const db = database()
  await savePrintedPayrollRows(db, week, [rowFor(details)])
  const payment = db.tables.employee_payments[0]
  assert.deepEqual(payment.tax_snapshot.taxMeta.warnings, details.taxMeta.warnings)
  const reopened = calculatePaystubDetails({ ...input, taxProfile: {}, recordedPayment: payment })
  assert.equal(reopened.netPay, 795.56)
  assert.deepEqual(reopened.taxMeta.warnings, details.taxMeta.warnings)
})

test('an invalid payment date, unsupported year or negative wages stops a batch before any writes', async () => {
  for (const changes of [
    { paymentDate: '2026-02-30' },
    { paymentDate: '2027-01-01' },
    { employee: { ...input.employee, monthly_salary: -100 } },
  ]) {
    const invalid = calculatePaystubDetails({ ...input, ...changes })
    assert.equal(invalid.taxMeta.isReady, false)
    assert.ok(invalid.taxMeta.errors.length > 0)
    assert.equal(invalid.taxSnapshot, null)
    const db = database()
    await assert.rejects(savePrintedPayrollRows(db, week, [rowFor(calculatePaystubDetails(input)), rowFor(invalid, 'invalid')]), /Pennsylvania tax setup/)
    assert.equal(db.calls.length, 0)
  }
})

test('PA wages with cents retain cents before taxation, while NJ wrapper output stays unchanged', () => {
  const employee = { ...input.employee, pay_type: 'hourly', hourly_rate: 25.13, overtime_enabled: false, downtime_enabled: false }
  const details = calculatePaystubDetails({ ...input, employee, logs: [{ work_date: '2026-11-23', time_in: '08:00', time_out: '15:15', lunch_hours: 0 }] })
  assert.equal(details.grossPay, 182.19)
  assert.equal(paPayrollCheckFields(details).totalLabor, 182.19)
  const njInput = { ...input, employee: { ...employee, plant_location: 'NJ' }, recordedPayment: { employee_tax: 50, net_pay: 100 } }
  assert.deepEqual(calculatePaystubDetails(njInput), calculateCurrentPaystub(njInput))
})
