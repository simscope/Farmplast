import test from 'node:test'
import assert from 'node:assert/strict'
import { verifiedResidence } from './fixtures/verifiedResidence.mjs'
import { calculatePaystubDetails } from '../src/lib/payrollTaxMath.js'
import { createPaTaxSnapshot, getPaTaxSettingsErrors, getPaTaxSettingsWarnings, normalizePaTaxSettings } from '../src/utils/paTaxProfile.js'

// Synthetic jurisdiction inputs; real profiles must use verified DCED codes/rates.
const settings = {
  ...verifiedResidence,
  resident: true, resident_psd: '410301', resident_eit_rate: 1.75,
  work_psd: '410801', work_eit_rate: 1.25,
  lst_annual: 52, lst_prior_withheld: 0, opening_year: 2026, pay_frequency: 'weekly',
}
const employee = { plant_location: 'PA', employer_form: 'W2', pay_type: 'one_time', monthly_salary: 1000 }
const period = { paymentDate: '2026-11-30', periodStart: '2026-11-23', periodEnd: '2026-11-29' }
function calculate(changes = {}, profileChanges = {}) {
  return calculatePaystubDetails({ employee, ...period, ...changes,
    taxProfile: { pa_tax_settings: { ...settings, ...profileChanges }, ...changes.taxProfile },
  })
}
const tax = (details, key) => details.employeeTaxes.find(item => item.key === key).amount
const payment = details => ({ tax_snapshot: createPaTaxSnapshot(details, details.taxMeta.paymentDate) })

test('PA weekly $1,000 uses verified state rates, higher local EIT and $1 LST, with no NJ taxes', () => {
  const result = calculate()
  assert.equal(result.taxMeta.isReady, true)
  assert.deepEqual(result.taxMeta.errors, [])
  assert.equal(result.taxMeta.jurisdiction, 'PA')
  assert.equal(tax(result, 'federalIncomeTax'), 78.04)
  assert.equal(tax(result, 'socialSecurity'), 62)
  assert.equal(tax(result, 'medicare'), 14.5)
  assert.equal(tax(result, 'paStateIncomeTax'), 30.7)
  assert.equal(tax(result, 'paUnemploymentInsurance'), 0.7)
  assert.equal(tax(result, 'paLocalEarnedIncomeTax'), 17.5)
  assert.equal(tax(result, 'paLocalServicesTax'), 1)
  assert.equal(result.totalEmployeeTaxes, 204.44)
  assert.equal(result.netPay, 795.56)
  assert.ok(result.employeeTaxes.every(item => !item.key.startsWith('nj')))
})

test('local EIT chooses the greater verified resident or workplace rate', () => {
  const resident = calculate({}, { resident_eit_rate: 2.25, work_eit_rate: 1 })
  const workplace = calculate({}, { resident_eit_rate: 1, work_eit_rate: 2.5 })
  assert.equal(tax(resident, 'paLocalEarnedIncomeTax'), 22.5)
  assert.equal(tax(workplace, 'paLocalEarnedIncomeTax'), 25)
  assert.equal(workplace.taxMeta.localEitRate, 2.5)
})

test('PA UC is uncapped while Social Security and Additional Medicare retain federal limits', () => {
  const capped = calculate({ priorYtdGross: 184450 })
  assert.equal(tax(capped, 'socialSecurity'), 3.1)
  assert.equal(tax(capped, 'paUnemploymentInsurance'), 0.7)
  const medicare = calculate({ priorYtdGross: 199500 })
  assert.equal(tax(medicare, 'socialSecurity'), 0)
  assert.equal(tax(medicare, 'medicare'), 19)
  assert.equal(tax(medicare, 'paUnemploymentInsurance'), 0.7)
})

test('overtime enabled and disabled remain employee decisions; PA taxes cover all paid wages', () => {
  const logs = ['23', '24', '25', '26', '27'].map(day => ({ work_date: `2026-11-${day}`, time_in: '08:00', time_out: '18:00', lunch_hours: 0, source: 'manual' }))
  const hourly = { ...employee, pay_type: 'hourly', hourly_rate: 20, downtime_enabled: false }
  const enabled = calculate({ employee: { ...hourly, overtime_enabled: true }, logs })
  const disabled = calculate({ employee: { ...hourly, overtime_enabled: false }, logs })
  assert.deepEqual([enabled.mainHours, enabled.overtimeHours, enabled.grossPay], [40, 10, 1100])
  assert.deepEqual([disabled.mainHours, disabled.overtimeHours, disabled.grossPay], [50, 0, 1000])
  assert.equal(tax(enabled, 'paStateIncomeTax'), 33.77)
  assert.equal(tax(enabled, 'paUnemploymentInsurance'), 0.77)
})

test('missing setup remains unverified but can be paid using explicit worksite defaults and warnings', () => {
  const empty = normalizePaTaxSettings({})
  for (const key of ['resident_eit_rate', 'work_eit_rate', 'lst_annual', 'lst_prior_withheld']) assert.equal(empty[key], '')
  assert.equal(empty.resident, false)
  const result = calculate({ taxProfile: { pa_tax_settings: {} } })
  assert.equal(result.taxMeta.isReady, true)
  assert.equal(result.taxMeta.filingReady, false)
  assert.deepEqual(result.taxMeta.errors, [])
  assert.ok(result.taxMeta.warnings.length >= 6)
  assert.equal(tax(result, 'paStateIncomeTax'), 30.7)
  assert.equal(tax(result, 'paUnemploymentInsurance'), 0.7)
  assert.equal(result.taxMeta.localEitRate, 0.5)
  assert.equal(tax(result, 'paLocalEarnedIncomeTax'), 5)
  assert.equal(tax(result, 'paLocalServicesTax'), 1)
  assert.ok(result.employeeTaxes.every(item => !item.key.startsWith('nj')))
  const snapshot = createPaTaxSnapshot(result, period.paymentDate)
  assert.deepEqual(snapshot.taxMeta.warnings, result.taxMeta.warnings)
  assert.equal(snapshot.taxMeta.filingReady, false)
  assert.equal(calculate({}, { resident_eit_rate: 0, work_eit_rate: 0, lst_annual: 0 }).taxMeta.isReady, true)
})

test('invalid dates and unsupported tax years remain errors, while tax setup issues are warnings', () => {
  assert.equal(calculate({ paymentDate: '2027-01-08' }).taxMeta.isReady, false)
  assert.equal(calculate({ paymentDate: '2026-02-30' }).taxMeta.isReady, false)
  for (const changes of [{ resident: false }, { resident_psd: '510101' }, { work_psd: '880000' }, { work_eit_rate: false }]) {
    const result = calculate({}, changes)
    assert.equal(result.taxMeta.isReady, true)
    assert.ok(result.taxMeta.warnings.length > 0)
    assert.deepEqual(result.taxMeta.errors, [])
  }
  assert.deepEqual(getPaTaxSettingsErrors({ ...settings, lst_prior_withheld: '' }, period), [])
  assert.ok(getPaTaxSettingsWarnings({ ...settings, lst_prior_withheld: '' }, period).some(message => /already withheld/.test(message)))
  const expired = calculate({}, { lst_exemption: 'military', lst_exemption_year: 2025 })
  assert.equal(expired.taxMeta.isReady, true)
  assert.ok(expired.taxMeta.warnings.some(message => /exemption.*year/.test(message)))
  assert.equal(tax(expired, 'paLocalServicesTax'), 1)
})

test('LST uses configured payroll frequency and rounds each installment downward', () => {
  assert.equal(tax(calculate({}, { lst_annual: 36 }), 'paLocalServicesTax'), 0.69)
  const monthly = calculate({}, { pay_frequency: 'monthly' })
  assert.equal(monthly.taxMeta.payPeriod, 'monthly')
  assert.equal(monthly.taxMeta.periodsPerYear, 12)
  assert.equal(tax(monthly, 'paLocalServicesTax'), 4.33)
})

test('LST caps by opening withholding plus actual saved snapshots without double counting opening amounts', () => {
  const first = calculate({}, { lst_prior_withheld: 51.5 })
  assert.equal(tax(first, 'paLocalServicesTax'), 0.5)
  assert.equal(first.taxMeta.lst.withheldAfter, 52)
  const second = calculate({ paymentDate: '2026-12-07', priorPayments: [payment(first)] }, { lst_prior_withheld: 51.5 })
  assert.equal(tax(second, 'paLocalServicesTax'), 0)
  const inherited = calculate({ paymentDate: '2026-12-07', priorPayments: [payment(first)] }, { lst_prior_withheld: '' })
  assert.equal(inherited.taxMeta.isReady, true)
  assert.equal(inherited.taxMeta.lst.openingPriorWithheld, 51.5)
  assert.equal(tax(inherited, 'paLocalServicesTax'), 0)
})

test('low-income LST restoration catches up only missed installments and never repeats the catch-up', () => {
  const profile = { lst_exemption: 'low_income', lst_exemption_year: 2026, lst_prior_exempt_periods: 2, lst_prior_local_wages: 11000 }
  const half = { ...employee, monthly_salary: 500 }
  const first = calculate({ employee: half, priorYtdGross: 11000, paymentDate: '2026-11-09' }, profile)
  const second = calculate({ employee: half, priorYtdGross: 11500, paymentDate: '2026-11-16', priorPayments: [payment(first)] }, profile)
  assert.equal(tax(first, 'paLocalServicesTax'), 0)
  assert.equal(tax(second, 'paLocalServicesTax'), 0)
  const restored = calculate({ employee: half, priorYtdGross: 12000, paymentDate: '2026-11-23', priorPayments: [payment(first), payment(second)] }, profile)
  assert.equal(tax(restored, 'paLocalServicesTax'), 5)
  assert.equal(restored.taxMeta.lst.catchUpAmount, 4)
  const next = calculate({ employee: half, priorYtdGross: 12500, paymentDate: '2026-11-30', priorPayments: [payment(first), payment(second), payment(restored)] }, profile)
  assert.equal(tax(next, 'paLocalServicesTax'), 1)
  assert.equal(next.taxMeta.lst.catchUpAmount, 0)
})

test('school LST portion can remain payable under a municipal low-income exemption', () => {
  const profile = { lst_exemption: 'low_income', lst_exemption_year: 2026, lst_nonexempt_annual: 5, lst_prior_local_wages: 0 }
  const first = calculate({ priorYtdGross: 0 }, profile)
  assert.equal(tax(first, 'paLocalServicesTax'), 0.09)
  assert.equal(first.taxMeta.lst.exemptAmountThisPayment, 0.91)
  const crossing = calculate({ employee: { ...employee, monthly_salary: 11050 }, priorYtdGross: 11950, paymentDate: '2026-12-07', priorPayments: [payment(first)] }, profile)
  assert.equal(tax(crossing, 'paLocalServicesTax'), 1.91)
  assert.equal(crossing.taxMeta.lst.catchUpAmount, 0.91)
})

test('documented annual military and principal-employer exemptions withhold no LST', () => {
  for (const lst_exemption of ['military', 'other_employer']) {
    const result = calculate({}, { lst_exemption, lst_exemption_year: 2026 })
    assert.equal(result.taxMeta.isReady, true)
    assert.equal(tax(result, 'paLocalServicesTax'), 0)
    assert.equal(tax(result, 'paStateIncomeTax'), 30.7)
  }
})

test('LST of $10 or less is collected once, including correct restoration of an exempt portion', () => {
  const first = calculate({}, { lst_annual: 10 })
  assert.equal(tax(first, 'paLocalServicesTax'), 10)
  const next = calculate({ paymentDate: '2026-12-07', priorPayments: [payment(first)] }, { lst_annual: 10 })
  assert.equal(tax(next, 'paLocalServicesTax'), 0)
  const profile = { lst_annual: 10, lst_nonexempt_annual: 5, lst_exemption: 'low_income', lst_exemption_year: 2026, lst_prior_local_wages: 0 }
  const exempt = calculate({ priorYtdGross: 0 }, profile)
  const stillExempt = calculate({ priorYtdGross: 1000, paymentDate: '2026-12-07', priorPayments: [payment(exempt)] }, profile)
  const restored = calculate({ employee: { ...employee, monthly_salary: 10500 }, priorYtdGross: 12000, paymentDate: '2026-12-14', priorPayments: [payment(exempt), payment(stillExempt)] }, profile)
  assert.equal(tax(exempt, 'paLocalServicesTax'), 5)
  assert.equal(tax(stillExempt, 'paLocalServicesTax'), 0)
  assert.equal(tax(restored, 'paLocalServicesTax'), 5)
  assert.equal(restored.taxMeta.lst.catchUpAmount, 5)
})

test('low-income LST uses worksite wages, not federal wages from another plant', () => {
  const profile = { lst_exemption: 'low_income', lst_exemption_year: 2026, lst_prior_local_wages: 0 }
  const first = calculate({ priorYtdGross: 50000 }, profile)
  assert.equal(first.taxMeta.isReady, true)
  assert.equal(first.taxMeta.lst.localWagesAfter, 1000)
  assert.equal(tax(first, 'paLocalServicesTax'), 0)
  const unknownOpening = calculate({}, { ...profile, lst_prior_local_wages: '' })
  assert.equal(unknownOpening.taxMeta.isReady, true)
  assert.ok(unknownOpening.taxMeta.warnings.some(message => /wages at this worksite/.test(message)))
  const next = calculate({ paymentDate: '2026-12-07', priorYtdGross: 51000, priorPayments: [payment(first)] }, { ...profile, lst_prior_local_wages: '' })
  assert.equal(next.taxMeta.isReady, true)
  assert.equal(next.taxMeta.lst.localWagesBefore, 1000)
  assert.equal(tax(next, 'paLocalServicesTax'), 0)
})

test('PA contractors retain existing zero withholding and do not need PA tax setup', () => {
  for (const employer_form of ['1099', 'Other']) {
    const result = calculate({ employee: { ...employee, employer_form }, taxProfile: {} })
    assert.equal(result.totalEmployeeTaxes, 0)
    assert.equal(result.netPay, 1000)
    assert.equal(result.taxMeta.jurisdiction, undefined)
    assert.equal(createPaTaxSnapshot(result, period.paymentDate), null)
  }
})

test('PA snapshots freeze the exact result and payment date; incomplete local history is recorded as a warning', () => {
  const result = calculate()
  const snapshot = createPaTaxSnapshot(result, period.paymentDate)
  assert.deepEqual(snapshot.employeeTaxes, result.employeeTaxes)
  assert.equal(snapshot.grossPay - snapshot.totalEmployeeTaxes, snapshot.netPay)
  result.employeeTaxes[0].amount = 999
  assert.equal(snapshot.employeeTaxes[0].amount, 78.04)
  const hourly = calculate({ employee: { ...employee, pay_type: 'hourly', hourly_rate: 20, downtime_enabled: false },
    logs: [{ work_date: '2026-11-23', time_in: '08:00', time_out: '16:00', lunch_hours: 0, source: 'manual', employee_id: 'not-part-of-snapshot' }],
  })
  const frozenHours = createPaTaxSnapshot(hourly, period.paymentDate)
  hourly.rows[0].time_out = '18:00'
  assert.equal(frozenHours.workRows[0].time_out, '16:00')
  assert.equal(frozenHours.workRows[0].reg_hours, 8)
  assert.equal(frozenHours.workRows[0].employee_id, undefined)
  assert.throws(() => createPaTaxSnapshot(result, '2026-12-01'), /match the selected payment date/)
  const broken = structuredClone(snapshot)
  delete broken.taxMeta.lst.catchUpAmount
  const current = calculate({ priorPayments: [{ tax_snapshot: broken }] })
  assert.equal(current.taxMeta.isReady, true)
  assert.ok(current.taxMeta.warnings.some(message => /incomplete LST history/.test(message)))
  assert.deepEqual(createPaTaxSnapshot(current, period.paymentDate).taxMeta.warnings, current.taxMeta.warnings)
})

test('an unknown residence never suppresses known workplace EIT or silently certifies the home rate', () => {
  const result = calculate({}, { residence_state: '', resident_psd: '', resident_eit_rate: '', location_verified: false, address_version: '' })
  assert.equal(result.taxMeta.isReady, true)
  assert.equal(result.taxMeta.filingReady, false)
  assert.equal(result.taxMeta.residentEitRate, null)
  assert.equal(result.taxMeta.localEitRate, 1.25)
  assert.equal(tax(result, 'paLocalEarnedIncomeTax'), 12.5)
  assert.ok(result.taxMeta.warnings.length > 0)
})
