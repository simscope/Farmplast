import test from 'node:test'
import assert from 'node:assert/strict'
import { calculatePaystubDetails } from '../src/lib/payrollTaxMath.js'
import {
  createPaTaxSnapshot,
  getMuncyTaxSettings,
  getPaTaxSettingsErrors,
  MUNCY_2026_PSD_CODES,
  normalizePaTaxSettings,
} from '../src/utils/paTaxProfile.js'

const employee = { plant_location: 'PA', employer_form: 'W2', pay_type: 'one_time', monthly_salary: 1000 }
const period = { paymentDate: '2026-12-01', periodStart: '2026-11-23', periodEnd: '2026-11-29' }
const currentEmployeeSettings = () => getMuncyTaxSettings({ lst_prior_withheld: 0 })
const calculate = (settings = currentEmployeeSettings(), changes = {}) => calculatePaystubDetails({
  employee, ...period, taxProfile: { pa_tax_settings: settings }, ...changes,
})
const lst = details => details.employeeTaxes.find(item => item.key === 'paLocalServicesTax').amount

test('Muncy preset keeps the residence code unknown and requires an explicit opening LST balance', () => {
  const settings = getMuncyTaxSettings()
  assert.equal(settings.resident_psd, '')
  assert.equal(settings.lst_prior_withheld, '')
  assert.equal(settings.lst_prior_local_wages, '')
  assert.equal(settings.local_rate_preset, 'muncy_2026')
  assert.deepEqual(normalizePaTaxSettings(JSON.parse(JSON.stringify(settings))), settings)
  assert.equal(normalizePaTaxSettings({}).local_rate_preset, '')
  const errors = getPaTaxSettingsErrors(settings, period)
  assert.equal(errors.length, 1)
  assert.match(errors[0], /already withheld/)
  assert.equal(calculate(settings).taxMeta.isReady, false)
})

test('Muncy $1,000 payroll is payable at $795.56 while residence filing information remains pending', () => {
  const details = calculate()
  assert.equal(details.taxMeta.isReady, true)
  assert.deepEqual(details.taxMeta.errors, [])
  assert.equal(details.taxMeta.localRatePreset, 'muncy_2026')
  assert.equal(details.taxMeta.residencePsdPending, true)
  assert.equal(details.taxMeta.filingReady, false)
  assert.equal(details.taxMeta.residentPsd, '')
  assert.equal(details.taxMeta.workPsd, '410601')
  assert.equal(details.taxMeta.residentEitRate, 1.75)
  assert.equal(details.taxMeta.workEitRate, 0.5)
  assert.equal(details.taxMeta.localEitRate, 1.75)
  assert.equal(lst(details), 1)
  assert.equal(details.totalEmployeeTaxes, 204.44)
  assert.equal(details.netPay, 795.56)
  assert.ok(details.employeeTaxes.every(item => !item.key.startsWith('nj')))
  const snapshot = createPaTaxSnapshot(details, period.paymentDate)
  assert.equal(snapshot.taxMeta.localRatePreset, 'muncy_2026')
  assert.equal(snapshot.taxMeta.residentPsd, '')
  assert.equal(snapshot.taxMeta.residencePsdPending, true)
  assert.equal(snapshot.taxMeta.filingReady, false)
  details.taxMeta.residentPsd = '410601'
  assert.equal(snapshot.taxMeta.residentPsd, '')
})

test('all three verified Muncy residence codes can complete local filing information without changing withholding', () => {
  assert.deepEqual(MUNCY_2026_PSD_CODES, ['410601', '410602', '410603'])
  for (const resident_psd of MUNCY_2026_PSD_CODES) {
    const settings = getMuncyTaxSettings({ resident_psd, lst_prior_withheld: 0 })
    assert.equal(settings.resident_psd, resident_psd)
    const details = calculate(settings)
    assert.equal(details.taxMeta.isReady, true)
    assert.equal(details.taxMeta.residencePsdPending, false)
    assert.equal(details.taxMeta.filingReady, true)
    assert.equal(details.netPay, 795.56)
  }
  assert.equal(getMuncyTaxSettings({ resident_psd: '410301' }).resident_psd, '')
})

test('applying the preset preserves LST balances, certificates and opening exemption history', () => {
  const existing = {
    lst_prior_withheld: 51.5, lst_prior_local_wages: 11000,
    lst_exemption: 'low_income', lst_exemption_year: 2026,
    lst_low_income_threshold: 12000, lst_nonexempt_annual: 5,
    lst_prior_exempt_periods: 2,
  }
  const settings = getMuncyTaxSettings(existing)
  for (const [key, value] of Object.entries(existing)) assert.equal(settings[key], value)
  assert.equal(settings.pay_frequency, 'weekly')
  assert.equal(settings.opening_year, 2026)
  const capped = calculate(getMuncyTaxSettings({ lst_prior_withheld: 51.5 }))
  assert.equal(lst(capped), 0.5)
  const snapshot = createPaTaxSnapshot(capped, period.paymentDate)
  const next = calculate(getMuncyTaxSettings(), {
    paymentDate: '2026-12-08', priorPayments: [{ tax_snapshot: snapshot }],
  })
  assert.equal(next.taxMeta.isReady, true)
  assert.equal(next.taxMeta.lst.openingPriorWithheld, 51.5)
  assert.equal(lst(next), 0)
})

test('applying Muncy rates does not relabel another year or an unconfirmed opening year', () => {
  for (const opening_year of [2025, '']) {
    const settings = getMuncyTaxSettings({
      opening_year, lst_prior_withheld: 51.5, lst_prior_local_wages: 11000,
      lst_prior_exempt_periods: 2, lst_exemption: 'military', lst_exemption_year: 2025,
    })
    assert.equal(settings.opening_year, opening_year)
    assert.equal(settings.lst_prior_withheld, 51.5)
    assert.equal(settings.lst_prior_local_wages, 11000)
    assert.equal(settings.lst_prior_exempt_periods, 2)
    assert.equal(settings.lst_exemption_year, 2025)
    const details = calculate(settings)
    assert.equal(details.taxMeta.isReady, false)
    assert.ok(details.taxMeta.errors.some(message => /opening LST amounts for the payment tax year/.test(message)))
    assert.throws(() => createPaTaxSnapshot(details, period.paymentDate), /Complete and verify/)
  }
  const current = getMuncyTaxSettings({ opening_year: 2026, lst_prior_withheld: 51.5 })
  assert.equal(current.opening_year, 2026)
  assert.equal(calculate(current).taxMeta.isReady, true)
  assert.equal(lst(calculate(current)), 0.5)
  assert.equal(getMuncyTaxSettings({ lst_prior_withheld: 0 }).opening_year, 2026)
})

test('blank residence PSD allowance is limited to the exact Muncy preset, residency and 2026 rates', () => {
  const changes = [
    { local_rate_preset: '' },
    { local_rate_preset: 'muncy_2027' },
    { resident: false },
    { resident_eit_rate: 1.7 },
    { resident_eit_rate: '' },
    { work_eit_rate: 1.75 },
    { work_psd: '410602' },
    { work_psd: '' },
    { lst_annual: 0 },
  ]
  for (const change of changes) {
    const details = calculate({ ...currentEmployeeSettings(), ...change })
    assert.equal(details.taxMeta.isReady, false, JSON.stringify(change))
    assert.equal(details.taxMeta.filingReady, false)
    assert.ok(details.taxMeta.errors.some(message => /Residence PSD/.test(message)))
    assert.throws(() => createPaTaxSnapshot(details, period.paymentDate), /Complete and verify/)
  }
  for (const paymentDate of ['2025-12-01', '2027-01-01', '2026-02-30']) {
    const details = calculate(currentEmployeeSettings(), { paymentDate })
    assert.equal(details.taxMeta.isReady, false)
    assert.equal(details.taxMeta.filingReady, false)
  }
})

test('a preset cannot hide malformed or non-Muncy residence PSDs or override other setup requirements', () => {
  for (const resident_psd of ['410301', '510101', '000000', '880000', '41060', 'Muncy']) {
    const details = calculate({ ...currentEmployeeSettings(), resident_psd })
    assert.equal(details.taxMeta.isReady, false, resident_psd)
    assert.ok(details.taxMeta.errors.some(message => /manual local tax settings/.test(message)))
  }
  const invalid = [
    { lst_prior_withheld: '' },
    { lst_prior_withheld: -1 },
    { opening_year: 2025 },
    { pay_frequency: 'daily' },
    { lst_exemption: 'military', lst_exemption_year: 2025 },
    { lst_exemption: 'low_income', lst_exemption_year: 2026, lst_prior_local_wages: '' },
  ]
  for (const change of invalid) {
    assert.equal(calculate({ ...currentEmployeeSettings(), ...change }).taxMeta.isReady, false, JSON.stringify(change))
  }
  assert.equal(calculate({ ...currentEmployeeSettings(), resident_psd: '410601', resident_eit_rate: 2 }).taxMeta.isReady, false)
  assert.equal(calculate({ ...currentEmployeeSettings(), resident_psd: '410601', local_rate_preset: 'unknown' }).taxMeta.isReady, false)
  const manual = calculate({ ...currentEmployeeSettings(), local_rate_preset: '', resident_psd: '410301', resident_eit_rate: 2 })
  assert.equal(manual.taxMeta.isReady, true)
  assert.equal(manual.taxMeta.filingReady, true)
})
