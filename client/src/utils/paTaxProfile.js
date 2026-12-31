import { PA_PAYROLL_YEARS } from '../lib/paPayrollYears.js'

export const PA_TAX_YEAR = 2027
export const PA_PAY_PERIODS_PER_YEAR = { weekly: 52, biweekly: 26, semimonthly: 24, monthly: 12 }
// DCED official register, effective January 1, 2027, rows 1502–1504.
// https://apps.dced.pa.gov/munstats-public/ReportToPdf.aspx?report=EitWithCollector_Dyn_Excel&paramList=O;2027
export const MUNCY_PSD_CODES = Object.freeze(['410601', '410602', '410603'])
export const isMuncyPreset = preset => preset === 'muncy_2026' || preset === 'muncy_2027'

function numericInput(value, fallback = '') {
  if (value === null || value === undefined) return fallback
  if (typeof value !== 'number' && typeof value !== 'string') return String(value)
  if (typeof value === 'string' && value.trim() === '') return ''
  const number = Number(value)
  return Number.isFinite(number) ? number : String(value).trim()
}

export function isPennsylvaniaEmployee(employee) {
  return String(employee?.plant_location || '').trim().toUpperCase() === 'PA'
}

function openingFields(value) {
  return {
    lst_exemption: String(value?.lst_exemption ?? 'none'),
    lst_exemption_year: numericInput(value?.lst_exemption_year),
    lst_prior_withheld: numericInput(value?.lst_prior_withheld),
    lst_prior_local_wages: numericInput(value?.lst_prior_local_wages),
    lst_prior_exempt_periods: numericInput(value?.lst_prior_exempt_periods, 0),
  }
}

// Keep incomplete fields blank: saving a profile is separate from approving a
// payroll calculation, and an unknown local rate is not a zero tax rate.
export function normalizePaTaxSettings(value) {
  const settings = value && typeof value === 'object' && !Array.isArray(value) ? value : {}
  // Unversioned balances came from the original 2026 form. Never roll those
  // amounts into a later year simply because the UI now defaults to 2027.
  const legacyOpening = ['lst_prior_withheld','lst_prior_local_wages','lst_prior_exempt_periods']
    .some(key => settings[key] != null && settings[key] !== '')
  return {
    federal_w4_step2_2027: settings.federal_w4_step2_2027 === true,
    residence_state: String(settings.residence_state ?? '').trim().toUpperCase(),
    address_version: String(settings.address_version ?? '').trim(),
    address_effective_date: String(settings.address_effective_date ?? '').trim(),
    location_verified: settings.location_verified === true,
    location_verified_at: String(settings.location_verified_at ?? '').trim(),
    location_source: String(settings.location_source ?? '').trim(),
    nj_reciprocity_on_file: settings.nj_reciprocity_on_file === true,
    nj_reciprocity_date: String(settings.nj_reciprocity_date ?? '').trim(),
    local_rate_preset: String(settings.local_rate_preset ?? '').trim(),
    resident: settings.resident === true,
    resident_psd: String(settings.resident_psd ?? '').trim(),
    resident_eit_rate: numericInput(settings.resident_eit_rate),
    work_psd: String(settings.work_psd ?? '').trim(),
    work_eit_rate: numericInput(settings.work_eit_rate),
    lst_annual: numericInput(settings.lst_annual),
    lst_low_income_threshold: numericInput(settings.lst_low_income_threshold, 12000),
    lst_nonexempt_annual: numericInput(settings.lst_nonexempt_annual, 0),
    ...openingFields(settings),
    lst_openings: Object.fromEntries(Object.keys(PA_PAYROLL_YEARS)
      .filter(year => settings.lst_openings?.[year])
      .map(year => [year, openingFields(settings.lst_openings[year])])),
    opening_year: numericInput(settings.opening_year, legacyOpening ? 2026 : PA_TAX_YEAR),
    pay_frequency: String(settings.pay_frequency ?? 'weekly'),
  }
}

// Switch the form without re-dating prior amounts. A saved prior year remains
// available to backdated checks even after a new year's opening is entered.
export function selectPaOpeningYear(value, year) {
  const settings = normalizePaTaxSettings(value)
  if (settings.opening_year === year || !Object.hasOwn(PA_PAYROLL_YEARS,year)) return settings
  const openings = { ...settings.lst_openings, [settings.opening_year]: openingFields(settings) }
  const next = openingFields(openings[year])
  // Earlier forms allowed a new certificate before switching the opening year.
  if (settings.lst_exemption_year === year && next.lst_exemption === 'none') {
    next.lst_exemption = settings.lst_exemption
    next.lst_exemption_year = year
    openings[settings.opening_year].lst_exemption = 'none'
    openings[settings.opening_year].lst_exemption_year = ''
  }
  delete openings[year]
  return { ...settings, ...next, opening_year:year, lst_openings:openings }
}

// The $5 school portion is still due under the municipal low-income exemption.
export function muncyLstRules(settings, year) {
  return year === 2027 && settings.work_psd === '410601' && settings.lst_annual === 52
    ? { lst_low_income_threshold:12000, lst_nonexempt_annual:5 } : null
}

export function paSettingsForPayment(value, paymentDate) {
  const settings = normalizePaTaxSettings(value)
  const year = Number(paPaymentDate(paymentDate).slice(0,4))
  if (year !== settings.opening_year && settings.lst_openings[year]) {
    Object.assign(settings, settings.lst_openings[year], {opening_year:year})
  }
  return Object.assign(settings, muncyLstRules(settings,year))
}

// These three Muncy municipalities share a resident EIT rate. Selecting
// that rate does not establish which municipality contains a home address.
// Existing LST balances and certificates must survive applying the preset;
// unknown prior withholding remains blank until the payroll operator confirms it.
// Keep an existing opening year with its balances when applying a new preset.
export function getMuncyTaxSettings(existing = {}) {
  const settings = normalizePaTaxSettings(existing)
  return {
    ...settings,
    local_rate_preset: 'muncy_2027',
    location_verified: false,
    resident: true,
    resident_psd: MUNCY_PSD_CODES.includes(settings.resident_psd) ? settings.resident_psd : '',
    resident_eit_rate: 1.75,
    work_psd: '410601',
    work_eit_rate: 0.5,
    lst_annual: 52,
    lst_low_income_threshold: 12000,
    lst_nonexempt_annual: 5,
    pay_frequency: 'weekly',
  }
}

function finite(value, minimum = 0, maximum = Infinity) {
  return typeof value === 'number' && Number.isFinite(value) && value >= minimum && value <= maximum
}

function money(value) {
  return finite(value) && Math.abs(value * 100 - Math.round(value * 100)) < 0.000001
}

export function paPaymentDate(value) {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return ''
  const date = new Date(`${value}T12:00:00Z`)
  return !Number.isNaN(date.getTime()) && date.toISOString().slice(0, 10) === value ? value : ''
}

// priorPayments is the employee's earlier, non-voided payments selected by the
// existing YTD loader. Opening amounts cover pre-rollout withholding only.
export function getPaLstHistory(value, { paymentDate, priorPayments = [] } = {}) {
  const settings = paSettingsForPayment(value,paymentDate)
  const date = paPaymentDate(paymentDate)
  const year = date ? Number(date.slice(0, 4)) : null
  const snapshots = priorPayments.map(payment => payment?.tax_snapshot).filter(snapshot =>
    snapshot?.version === 1 && snapshot.jurisdiction === 'PA' &&
    snapshot.taxMeta?.year === year && paPaymentDate(snapshot.paymentDate) && snapshot.paymentDate <= date
  )
  const openingSnapshots = snapshots.filter(snapshot =>
    snapshot.taxMeta?.lst?.openingYear === year && money(snapshot.taxMeta.lst.openingPriorWithheld)
  ).sort((a, b) => b.paymentDate.localeCompare(a.paymentDate))
  const explicitOpening = settings.opening_year === year && money(settings.lst_prior_withheld)
  const openingPriorWithheld = explicitOpening ? settings.lst_prior_withheld
    : openingSnapshots[0]?.taxMeta.lst.openingPriorWithheld ?? null
  const wageSnapshots = snapshots.filter(snapshot =>
    snapshot.taxMeta?.lst?.openingYear === year && money(snapshot.taxMeta.lst.openingPriorLocalWages)
  ).sort((a, b) => b.paymentDate.localeCompare(a.paymentDate))
  const openingPriorLocalWages = settings.opening_year === year && money(settings.lst_prior_local_wages)
    ? settings.lst_prior_local_wages : wageSnapshots[0]?.taxMeta.lst.openingPriorLocalWages ?? null
  let snapshotWithheld = 0
  let snapshotLocalWages = 0
  let exemptPeriods = 0
  let exemptAmount = 0
  let catchUpPeriods = 0
  let catchUpAmount = 0
  const errors = []
  for (const snapshot of snapshots) {
    const lst = snapshot.taxMeta?.lst
    const tax = snapshot.employeeTaxes?.find(item => item.key === 'paLocalServicesTax')
    if (!lst || !money(tax?.amount) || !money(lst.exemptAmountThisPayment) ||
        !money(lst.catchUpAmount) || !Number.isSafeInteger(lst.exemptPeriodsThisPayment) ||
        !Number.isSafeInteger(lst.catchUpPeriods) || lst.exemptPeriodsThisPayment < 0 || lst.catchUpPeriods < 0) {
      errors.push('A prior PA payment has incomplete LST history. Review its recorded withholding before continuing.')
      continue
    }
    if (snapshot.taxMeta.workPsd && snapshot.taxMeta.workPsd !== settings.work_psd) {
      errors.push('The PA work PSD changed during this tax year. Review local withholding before continuing.')
    }
    if (snapshot.taxMeta.workPsd === settings.work_psd && money(snapshot.grossPay)) snapshotLocalWages += snapshot.grossPay
    snapshotWithheld += tax.amount
    exemptPeriods += lst.exemptPeriodsThisPayment
    exemptAmount += lst.exemptAmountThisPayment
    catchUpPeriods += lst.catchUpPeriods
    catchUpAmount += lst.catchUpAmount
  }
  return {
    year, snapshots, hasKnownHistory: openingSnapshots.length > 0,
    openingPriorWithheld, snapshotWithheld, openingPriorLocalWages, snapshotLocalWages, exemptPeriods, exemptAmount,
    catchUpPeriods, catchUpAmount, errors,
  }
}

export function getPaTaxSettingsErrors(value, context = {}) {
  const date = paPaymentDate(context.paymentDate)
  if (!date) return ['Choose a valid payment date for PA payroll.']
  const year = Number(date.slice(0, 4))
  return Object.hasOwn(PA_PAYROLL_YEARS,year) ? [] : [`PA payroll supports 2026 and 2027. Confirm the tax rules for ${year} before printing.`]
}

// Tax setup is advisory. An incomplete address or certificate must never stop
// ordinary payroll; snapshots retain the warnings and the rates actually used.
export function getPaTaxSettingsWarnings(value, context = {}) {
  const settings = paSettingsForPayment(value,context.paymentDate)
  const date = paPaymentDate(context.paymentDate)
  const year = date ? Number(date.slice(0, 4)) : null
  const history = getPaLstHistory(settings, context)
  const errors = [...history.errors]
  const muncy = isMuncyPreset(settings.local_rate_preset)
  const hasMuncyRates = settings.resident === true &&
    settings.resident_eit_rate === 1.75 && settings.work_psd === '410601' &&
    settings.work_eit_rate === 0.5 && settings.lst_annual === 52
  if (!['PA', 'NJ'].includes(settings.residence_state)) errors.push('The employee home address and state have not been entered.')
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(settings.address_version) || !settings.location_verified) errors.push('Verify the local tax locations and rates for the saved home address.')
  if (!paPaymentDate(settings.address_effective_date) || settings.address_effective_date > date) errors.push('Review the address effective date for this payment.')
  if (settings.resident !== (settings.residence_state === 'PA')) errors.push('PA residency must agree with the saved home state.')
  if (settings.residence_state === 'NJ' && (!settings.nj_reciprocity_on_file || !paPaymentDate(settings.nj_reciprocity_date) || settings.nj_reciprocity_date > date)) errors.push('NJ REV-419EX is missing or not effective for this payment; PA state income tax is withheld until a valid certificate is recorded.')
  if (settings.local_rate_preset && !muncy) errors.push('Choose a supported PA local rate preset or use manual local tax settings.')
  if (muncy && !hasMuncyRates) {
    errors.push('The Muncy preset requires PA residency, resident EIT 1.75%, work PSD 410601, worksite EIT 0.5% and annual LST $52. Use manual settings for a different locality or rate.')
  }
  if (muncy && settings.resident_psd && !MUNCY_PSD_CODES.includes(settings.resident_psd)) {
    errors.push('The residence PSD is outside the Muncy preset. Use manual local tax settings for this residence.')
  }
  for (const [label, key] of [['Residence', 'resident_psd'], ['Worksite', 'work_psd']]) {
    if (key === 'resident_psd' && settings.residence_state === 'NJ') {
      if (settings[key] !== '880000' || settings.resident_eit_rate !== 0) errors.push('An NJ resident must use residence PSD 880000 and a PA resident EIT rate of 0%.')
      continue
    }
    if (!/^\d{6}$/.test(settings[key]) || settings[key] === '000000' || settings[key] === '880000') {
      errors.push(`${label} PSD must be the verified six-digit Pennsylvania code.`)
    } else if (settings[key].startsWith('51')) {
      errors.push('Philadelphia wage tax requires a separate calculation; this PA setup supports Act 32 EIT only.')
    }
  }
  for (const [label, key] of [['Resident EIT', 'resident_eit_rate'], ['Worksite nonresident EIT', 'work_eit_rate']]) {
    if (!finite(settings[key], 0, 100)) errors.push(`Enter the verified ${label} rate as a percentage, including 0 when applicable.`)
  }
  if (!money(settings.lst_annual)) errors.push('Enter the verified annual LST amount, including 0 when applicable.')
  if (!Object.hasOwn(PA_PAY_PERIODS_PER_YEAR, settings.pay_frequency)) errors.push('Choose a supported PA pay frequency.')
  if (!['none', 'low_income', 'other_employer', 'military'].includes(settings.lst_exemption)) errors.push('Choose a valid LST exemption type.')
  if (settings.lst_exemption !== 'none' && settings.lst_exemption_year !== year) errors.push('An LST exemption must be documented for the payment tax year.')
  if (!money(settings.lst_nonexempt_annual) || (money(settings.lst_annual) && settings.lst_nonexempt_annual > settings.lst_annual)) {
    errors.push('The nonexempt LST portion must be between 0 and the combined annual LST.')
  }
  if (settings.lst_exemption === 'low_income' && (!money(settings.lst_low_income_threshold) || settings.lst_low_income_threshold <= 0)) {
    errors.push('Enter the verified LST low-income exemption threshold.')
  }
  if (!Number.isSafeInteger(settings.lst_prior_exempt_periods) || settings.lst_prior_exempt_periods < 0) {
    errors.push('Prior exempt payroll periods must be a nonnegative whole number.')
  }
  if (settings.opening_year !== year) errors.push(`Review ${year} LST opening amounts. Prior-year balances and exemptions do not carry over.`)
  if (settings.lst_prior_withheld !== '' && !money(settings.lst_prior_withheld)) errors.push('Opening LST withholding must be a nonnegative dollar amount.')
  if (history.openingPriorWithheld === null) errors.push('Enter LST already withheld before PA payroll setup, including an explicit 0 if none.')
  if (settings.lst_prior_local_wages !== '' && !money(settings.lst_prior_local_wages)) errors.push('Opening worksite wages must be a nonnegative dollar amount.')
  if (settings.lst_exemption === 'low_income' && history.openingPriorLocalWages === null) {
    errors.push('Enter wages at this worksite before PA payroll setup to verify the low-income LST exemption, including an explicit 0 if none.')
  }
  return [...new Set(errors)]
}

export function createPaTaxSnapshot(details, paymentDate) {
  if (details?.taxMeta?.jurisdiction !== 'PA') return null
  if (details.taxMeta.isReady !== true) throw Error('Complete and verify the PA tax setup before saving a payroll snapshot.')
  const date = paPaymentDate(paymentDate)
  if (!date || date !== details.taxMeta.paymentDate) throw Error('The PA tax calculation must match the selected payment date.')
  const snapshot = { version: 1, jurisdiction: 'PA', paymentDate: date }
  for (const key of ['grossPay', 'totalEmployeeTaxes', 'netPay', 'reimbursements', 'mainHours', 'overtimeHours', 'regularRate', 'overtimeRate', 'mainLabor', 'overtimeLabor']) {
    if (!Number.isFinite(details[key])) throw Error(`The PA payroll snapshot is missing ${key}.`)
    snapshot[key] = details[key]
  }
  snapshot.deductions = Object.fromEntries(['rent', 'electric', 'water', 'clean', 'transport', 'total'].map(key => [key, details.deductions[key]]))
  snapshot.employeeTaxes = details.employeeTaxes
  snapshot.taxMeta = details.taxMeta
  const workFields = ['work_date', 'time_in', 'time_out', 'lunch_hours', 'downtime_hours', 'reg_hours', 'labor_amount', 'shift_letter']
  snapshot.workRows = (details.rows || []).map(row => Object.fromEntries(
    workFields.filter(key => Object.hasOwn(row, key)).map(key => [key, row[key]])
  ))
  return JSON.parse(JSON.stringify(snapshot))
}
