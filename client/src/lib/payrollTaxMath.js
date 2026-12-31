import {
  calculatePayrollTotals,
  getWeeksInSelectedPeriod,
  normalizePayrollRow,
  round2,
} from '../utils/payrollMath.js'
import {
  getPaLstHistory,
  getPaTaxSettingsErrors,
  getPaTaxSettingsWarnings,
  isPennsylvaniaEmployee,
  isMuncyPreset,
  paSettingsForPayment,
  PA_PAY_PERIODS_PER_YEAR,
  paPaymentDate,
} from '../utils/paTaxProfile.js'
import { njResidentWithholding } from './njResidentWithholding.js'
import { federalWithholding2027, PA_PAYROLL_YEARS } from './paPayrollYears.js'

const PAY_PERIODS_PER_YEAR = {
  weekly: 52,
  biweekly: 26,
  semimonthly: 24,
  monthly: 12,
}

const FEDERAL_2026_PERCENTAGE_TABLES = {
  weekly: {
    single: [
      [0, 310, 0, 0, 0],
      [310, 548, 0, 0.1, 310],
      [548, 1279, 23.8, 0.12, 548],
      [1279, 2342, 111.52, 0.22, 1279],
      [2342, 4190, 345.38, 0.24, 2342],
      [4190, 5237, 788.9, 0.32, 4190],
      [5237, 12629, 1123.94, 0.35, 5237],
      [12629, Infinity, 3711.14, 0.37, 12629],
    ],
    married: [
      [0, 619, 0, 0, 0],
      [619, 1096, 0, 0.1, 619],
      [1096, 2558, 47.7, 0.12, 1096],
      [2558, 4685, 223.14, 0.22, 2558],
      [4685, 8380, 691.08, 0.24, 4685],
      [8380, 10474, 1577.88, 0.32, 8380],
      [10474, 15402, 2247.96, 0.35, 10474],
      [15402, Infinity, 3972.76, 0.37, 15402],
    ],
    headOfHousehold: [
      [0, 464, 0, 0, 0],
      [464, 805, 0, 0.1, 464],
      [805, 1762, 34.1, 0.12, 805],
      [1762, 2497, 148.94, 0.22, 1762],
      [2497, 4344, 310.64, 0.24, 2497],
      [4344, 5391, 753.92, 0.32, 4344],
      [5391, 12784, 1088.96, 0.35, 5391],
      [12784, Infinity, 3676.51, 0.37, 12784],
    ],
  },
  biweekly: {
    single: [
      [0, 619, 0, 0, 0],
      [619, 1096, 0, 0.1, 619],
      [1096, 2558, 47.7, 0.12, 1096],
      [2558, 4685, 223.14, 0.22, 2558],
      [4685, 8380, 691.08, 0.24, 4685],
      [8380, 10474, 1577.88, 0.32, 8380],
      [10474, 25258, 2247.96, 0.35, 10474],
      [25258, Infinity, 7422.36, 0.37, 25258],
    ],
    married: [
      [0, 1238, 0, 0, 0],
      [1238, 2192, 0, 0.1, 1238],
      [2192, 5115, 95.4, 0.12, 2192],
      [5115, 9369, 446.16, 0.22, 5115],
      [9369, 16760, 1382.04, 0.24, 9369],
      [16760, 20948, 3155.88, 0.32, 16760],
      [20948, 30804, 4496.04, 0.35, 20948],
      [30804, Infinity, 7945.64, 0.37, 30804],
    ],
    headOfHousehold: [
      [0, 929, 0, 0, 0],
      [929, 1610, 0, 0.1, 929],
      [1610, 3523, 68.1, 0.12, 1610],
      [3523, 4994, 297.66, 0.22, 3523],
      [4994, 8688, 621.28, 0.24, 4994],
      [8688, 10783, 1507.84, 0.32, 8688],
      [10783, 25567, 2178.24, 0.35, 10783],
      [25567, Infinity, 7352.64, 0.37, 25567],
    ],
  },
  semimonthly: {
    single: [
      [0, 671, 0, 0, 0],
      [671, 1188, 0, 0.1, 671],
      [1188, 2771, 51.7, 0.12, 1188],
      [2771, 5075, 241.66, 0.22, 2771],
      [5075, 9078, 748.54, 0.24, 5075],
      [9078, 11347, 1709.26, 0.32, 9078],
      [11347, 27363, 2435.34, 0.35, 11347],
      [27363, Infinity, 8040.94, 0.37, 27363],
    ],
    married: [
      [0, 1342, 0, 0, 0],
      [1342, 2375, 0, 0.1, 1342],
      [2375, 5542, 103.3, 0.12, 2375],
      [5542, 10150, 483.34, 0.22, 5542],
      [10150, 18156, 1497.1, 0.24, 10150],
      [18156, 22694, 3418.54, 0.32, 18156],
      [22694, 33371, 4870.7, 0.35, 22694],
      [33371, Infinity, 8607.65, 0.37, 33371],
    ],
    headOfHousehold: [
      [0, 1006, 0, 0, 0],
      [1006, 1744, 0, 0.1, 1006],
      [1744, 3817, 73.8, 0.12, 1744],
      [3817, 5410, 322.56, 0.22, 3817],
      [5410, 9413, 673.02, 0.24, 5410],
      [9413, 11681, 1633.74, 0.32, 9413],
      [11681, 27698, 2359.5, 0.35, 11681],
      [27698, Infinity, 7965.45, 0.37, 27698],
    ],
  },
  monthly: {
    single: [
      [0, 1342, 0, 0, 0],
      [1342, 2375, 0, 0.1, 1342],
      [2375, 5542, 103.3, 0.12, 2375],
      [5542, 10150, 483.34, 0.22, 5542],
      [10150, 18156, 1497.1, 0.24, 10150],
      [18156, 22694, 3418.54, 0.32, 18156],
      [22694, 54725, 4870.7, 0.35, 22694],
      [54725, Infinity, 16081.55, 0.37, 54725],
    ],
    married: [
      [0, 2683, 0, 0, 0],
      [2683, 4750, 0, 0.1, 2683],
      [4750, 11083, 206.7, 0.12, 4750],
      [11083, 20300, 966.66, 0.22, 11083],
      [20300, 36313, 2994.4, 0.24, 20300],
      [36313, 45388, 6837.52, 0.32, 36313],
      [45388, 66742, 9741.52, 0.35, 45388],
      [66742, Infinity, 17215.42, 0.37, 66742],
    ],
    headOfHousehold: [
      [0, 2013, 0, 0, 0],
      [2013, 3488, 0, 0.1, 2013],
      [3488, 7633, 147.5, 0.12, 3488],
      [7633, 10821, 644.9, 0.22, 7633],
      [10821, 18825, 1346.26, 0.24, 10821],
      [18825, 23363, 3267.22, 0.32, 18825],
      [23363, 55396, 4719.38, 0.35, 23363],
      [55396, Infinity, 15930.93, 0.37, 55396],
    ],
  },
}

const NJ_ANNUAL_WITHHOLDING_TABLES = {
  A: [
    [0, 20000, 0, 0.015, 0],
    [20000, 35000, 300, 0.02, 20000],
    [35000, 40000, 600, 0.039, 35000],
    [40000, 75000, 795, 0.061, 40000],
    [75000, 500000, 2930, 0.07, 75000],
    [500000, 1000000, 32680, 0.099, 500000],
    [1000000, Infinity, 82180, 0.118, 1000000],
  ],
  B: [
    [0, 20000, 0, 0.015, 0],
    [20000, 50000, 300, 0.02, 20000],
    [50000, 70000, 900, 0.027, 50000],
    [70000, 80000, 1440, 0.039, 70000],
    [80000, 150000, 1830, 0.061, 80000],
    [150000, 500000, 6100, 0.07, 150000],
    [500000, 1000000, 30600, 0.099, 500000],
    [1000000, Infinity, 80100, 0.118, 1000000],
  ],
}

const NJ_ALLOWANCE_BY_PERIOD = {
  weekly: 19.2,
  biweekly: 38.4,
  semimonthly: 41.6,
  monthly: 83.3,
}

const TAX_LIMITS_2026 = {
  socialSecurityWageBase: 184500,
  njUiWorkforceWageBase: 44800,
  njDiFliWageBase: 171100,
}

// Employee FICA rates and the Additional Medicare withholding threshold are unchanged in 2027.
const FICA = {
  additionalMedicareThreshold: 200000,
  socialSecurity: 0.062,
  medicare: 0.0145,
  additionalMedicare: 0.009,
}

const TAX_RATES_2026 = {
  njUi: 0.003825,
  njWorkforce: 0.000425,
  njDisability: 0.0019,
  njFamilyLeave: 0.0023,
}

function moneyRound(value) {
  return Math.round((Number(value || 0) + Number.EPSILON) * 100) / 100
}

function numberOrZero(value) {
  const num = Number(value || 0)
  return Number.isFinite(num) ? num : 0
}

function getDeductionTotal(deductions = {}) {
  return moneyRound(
    numberOrZero(deductions.rent) +
      numberOrZero(deductions.electric) +
      numberOrZero(deductions.water) +
      numberOrZero(deductions.clean) +
      numberOrZero(deductions.transport)
  )
}

function getDateDiffDays(startValue, endValue) {
  const start = new Date(`${startValue}T00:00:00`)
  const end = new Date(`${endValue}T00:00:00`)

  if (Number.isNaN(start.getTime()) || Number.isNaN(end.getTime()) || end < start) {
    return 7
  }

  return Math.floor((end - start) / 86400000) + 1
}

function inferPayPeriod(periodStart, periodEnd) {
  const days = getDateDiffDays(periodStart, periodEnd)

  if (days <= 7) return 'weekly'
  if (days <= 14) return 'biweekly'
  if (days <= 16) return 'semimonthly'
  return 'monthly'
}

function getFederalFilingStatus(employee = {}) {
  const safeEmployee = employee || {}
  const raw = String(
    safeEmployee.federal_filing_status ||
      safeEmployee.w4_filing_status ||
      safeEmployee.filing_status ||
      ''
  )
    .trim()
    .toLowerCase()

  if (raw.includes('married') || raw === 'mfj') return 'married'
  if (raw.includes('head') || raw === 'hoh') return 'headOfHousehold'
  return 'single'
}

function getNjRateCode(employee = {}) {
  const safeEmployee = employee || {}
  const raw = String(safeEmployee.nj_withholding_rate || safeEmployee.nj_rate || '')
    .trim()
    .toUpperCase()

  if (raw === 'B') return 'B'

  const status = String(safeEmployee.nj_filing_status || safeEmployee.filing_status || '')
    .trim()
    .toLowerCase()

  if (status.includes('married') || status.includes('joint') || status.includes('head')) {
    return 'B'
  }

  return 'A'
}

function applyPercentageTable(amount, rows) {
  const wage = Math.max(0, numberOrZero(amount))
  const row = rows.find(([atLeast, lessThan]) => wage >= atLeast && wage < lessThan)
  if (!row) return 0

  const [, , baseTax, rate, excessOver] = row
  return moneyRound(baseTax + Math.max(0, wage - excessOver) * rate)
}

function calculateFederalIncomeTax({
  grossPay,
  employee,
  payPeriod,
  isTaxExempt,
  use2027,
  step2,
}) {
  if (isTaxExempt) return 0

  const safeEmployee = employee || {}
  const periodsPerYear = PAY_PERIODS_PER_YEAR[payPeriod] || 52
  const filingStatus = getFederalFilingStatus(safeEmployee)
  const otherIncome = numberOrZero(safeEmployee.federal_w4_step4a)
  const deductions = numberOrZero(safeEmployee.federal_w4_step4b)
  const credits = numberOrZero(safeEmployee.federal_w4_step3)
  const additional = numberOrZero(safeEmployee.federal_w4_step4c)
  if (use2027) {
    return federalWithholding2027({grossPay, periodsPerYear, filingStatus, step2, otherIncome, deductions, credits, additional})
  }
  const rows =
    FEDERAL_2026_PERCENTAGE_TABLES[payPeriod]?.[filingStatus] ||
    FEDERAL_2026_PERCENTAGE_TABLES.weekly.single
  const adjustedWage = Math.max(0, grossPay + otherIncome / periodsPerYear - deductions / periodsPerYear)
  const tentative = applyPercentageTable(adjustedWage, rows)
  const afterCredits = Math.max(0, tentative - credits / periodsPerYear)

  return moneyRound(afterCredits + additional)
}

function taxableByWageBase(currentWages, priorYtdWages, wageBase) {
  return moneyRound(
    Math.max(0, Math.min(numberOrZero(currentWages), wageBase - numberOrZero(priorYtdWages)))
  )
}

function calculateNewJerseyIncomeTax({
  grossPay,
  employee,
  payPeriod,
  isTaxExempt,
}) {
  const safeEmployee = employee || {}
  if (isTaxExempt || safeEmployee.nj_exempt === true) return 0

  const periodsPerYear = PAY_PERIODS_PER_YEAR[payPeriod] || 52
  const rateCode = getNjRateCode(safeEmployee)
  const allowances = Math.max(0, numberOrZero(safeEmployee.nj_allowances))
  const additional = numberOrZero(safeEmployee.nj_additional_withholding)
  const allowanceValue = NJ_ALLOWANCE_BY_PERIOD[payPeriod] || NJ_ALLOWANCE_BY_PERIOD.weekly
  const periodTaxableWages = Math.max(0, grossPay - allowances * allowanceValue)
  const annualTaxableWages = periodTaxableWages * periodsPerYear
  const annualWithholding = applyPercentageTable(
    annualTaxableWages,
    NJ_ANNUAL_WITHHOLDING_TABLES[rateCode] || NJ_ANNUAL_WITHHOLDING_TABLES.A
  )

  return moneyRound(annualWithholding / periodsPerYear + additional)
}

function calculatePennsylvaniaTaxes({ grossPay, settings, employee, paymentDate, priorPayments, payPeriod }) {
  const date = paPaymentDate(paymentDate)
  const year = date ? Number(date.slice(0, 4)) : null
  // Unsupported years can only produce a blocked preview, never a payable snapshot.
  const rules = PA_PAYROLL_YEARS[year] ?? PA_PAYROLL_YEARS[2026]
  const errors = getPaTaxSettingsErrors(settings, { paymentDate, priorPayments })
  const warnings = getPaTaxSettingsWarnings(settings, { paymentDate, priorPayments })
  if (grossPay < 0) errors.push('PA payroll requires nonnegative wages; corrections need a separate review.')
  const history = getPaLstHistory(settings, { paymentDate, priorPayments })
  const validNumber = value => typeof value === 'number' && Number.isFinite(value) && value >= 0
  const residentRate = validNumber(settings.resident_eit_rate) && settings.resident_eit_rate <= 100 ? settings.resident_eit_rate : null
  const configuredWorkRate = validNumber(settings.work_eit_rate) && settings.work_eit_rate <= 100
  const workRate = configuredWorkRate ? settings.work_eit_rate : 0.5
  const eitRate = Math.max(residentRate ?? 0, workRate)
  if (residentRate === null) warnings.push('Residence EIT is not configured; the calculation uses the worksite EIT rate only.')
  if (!configuredWorkRate) warnings.push('Worksite EIT is not configured; using the Muncy factory nonresident rate of 0.5%.')
  const taxableWages = Math.max(0, grossPay)
  const annual = validNumber(settings.lst_annual) ? settings.lst_annual : 52
  if (!validNumber(settings.lst_annual)) warnings.push('Annual LST is not configured; using the Muncy factory annual LST of $52.')
  const nonexemptAnnual = Math.min(annual, validNumber(settings.lst_nonexempt_annual) ? settings.lst_nonexempt_annual : 0)
  const periodsPerYear = PA_PAY_PERIODS_PER_YEAR[payPeriod] || 52
  // DCED requires rounding DOWN each installment, not normal money rounding.
  const installment = annual > 10 ? Math.floor((annual * 100 + 0.0000001) / periodsPerYear) / 100 : annual
  const nonexemptInstallment = annual > 10 ? Math.floor((nonexemptAnnual * 100 + 0.0000001) / periodsPerYear) / 100 : nonexemptAnnual
  const openingPriorWithheld = history.openingPriorWithheld ?? 0
  const openingExemptPeriods = settings.opening_year === year && Number.isSafeInteger(settings.lst_prior_exempt_periods) && settings.lst_prior_exempt_periods >= 0
    ? settings.lst_prior_exempt_periods : 0
  const withheldBefore = moneyRound(openingPriorWithheld + history.snapshotWithheld)
  const remaining = Math.max(0, moneyRound(annual - withheldBefore))
  const openingExemptAmount = (annual > 10 ? openingExemptPeriods : Math.min(1, openingExemptPeriods)) * Math.max(0, installment - nonexemptInstallment)
  const outstandingExemptAmount = Math.max(0, moneyRound(openingExemptAmount + history.exemptAmount - history.catchUpAmount))
  const outstandingExemptPeriods = Math.max(0, openingExemptPeriods + history.exemptPeriods - history.catchUpPeriods)
  const certificateCurrent = settings.lst_exemption_year === year
  const exemption = certificateCurrent ? settings.lst_exemption : 'none'
  const threshold = validNumber(settings.lst_low_income_threshold) ? settings.lst_low_income_threshold : 12000
  const localWagesBefore = moneyRound((history.openingPriorLocalWages ?? 0) + history.snapshotLocalWages)
  const localWagesAfter = moneyRound(localWagesBefore + taxableWages)
  const lowIncomeExempt = exemption === 'low_income' && localWagesAfter <= threshold
  const fullyExempt = exemption === 'other_employer' || exemption === 'military'
  let lst = 0
  let exemptAmountThisPayment = 0
  let exemptPeriodsThisPayment = 0
  let catchUpAmount = 0
  let catchUpPeriods = 0
  if (taxableWages > 0 && !fullyExempt) {
    if (lowIncomeExempt) {
      lst = Math.min(remaining, nonexemptInstallment, Math.max(0, moneyRound(nonexemptAnnual - withheldBefore)))
      exemptAmountThisPayment = annual > 10
        ? Math.max(0, moneyRound(Math.min(installment, remaining) - lst))
        : Math.max(0, moneyRound(remaining - lst - outstandingExemptAmount))
      exemptPeriodsThisPayment = exemptAmountThisPayment > 0 ? 1 : 0
    } else {
      const currentInstallment = annual <= 10 && outstandingExemptAmount > 0 ? 0 : Math.min(installment, remaining)
      lst = Math.min(remaining, moneyRound(currentInstallment + outstandingExemptAmount))
      catchUpAmount = Math.max(0, moneyRound(lst - currentInstallment))
      catchUpPeriods = catchUpAmount >= outstandingExemptAmount ? outstandingExemptPeriods : 0
    }
  }
  lst = moneyRound(lst)
  const residencePsdPending = settings.resident_psd === ''
  const njResident = settings.residence_state === 'NJ' && settings.nj_reciprocity_on_file &&
    paPaymentDate(settings.nj_reciprocity_date) && settings.nj_reciprocity_date <= date
  if (settings.residence_state === 'NJ') {
    if (!['A','B'].includes(String(employee.nj_withholding_rate || 'A'))) warnings.push('PA payroll supports NJ-W4 Rate A or B; other rates need separate setup.')
    if (!Number.isSafeInteger(Number(employee.nj_allowances ?? 0)) || Number(employee.nj_allowances ?? 0) < 0) warnings.push('NJ allowances must be a nonnegative whole number.')
    if (!Number.isFinite(Number(employee.nj_additional_withholding ?? 0)) || Number(employee.nj_additional_withholding ?? 0) < 0) warnings.push('Additional NJ withholding must be nonnegative.')
  }
  // Integer cents and basis points avoid losing a cent at half-cent boundaries.
  const paWithholding = percent => Math.round(Math.round(taxableWages * 100) * Math.round(percent * 100) / 10000) / 100
  const stateTax = njResident ? njResidentWithholding({ grossPay:taxableWages, rate:getNjRateCode(employee), period:payPeriod, allowances:Math.max(0,numberOrZero(employee.nj_allowances)), additional:Math.max(0,numberOrZero(employee.nj_additional_withholding)), exempt:employee.nj_exempt === true }) : paWithholding(rules.incomePercent)
  return {
    taxes: [
      { key: njResident ? 'njStateIncomeTax' : 'paStateIncomeTax', label: njResident ? 'NJ State Income Tax (PA reciprocity)' : 'PA State Income Tax', amount: stateTax, taxableWages },
      { key: 'paUnemploymentInsurance', label: 'PA Unemployment Compensation', amount: paWithholding(rules.ucPercent), taxableWages },
      { key: 'paLocalEarnedIncomeTax', label: 'PA Local Earned Income Tax', amount: moneyRound(taxableWages * (eitRate ?? 0) / 100), taxableWages },
      { key: 'paLocalServicesTax', label: 'PA Local Services Tax', amount: lst },
    ],
    meta: {
      jurisdiction: 'PA', isReady: errors.length === 0, errors, warnings: [...new Set(warnings)],
      paymentDate: date, year, payPeriod, periodsPerYear,
      localRatePreset: isMuncyPreset(settings.local_rate_preset) ? `muncy_${year}` : settings.local_rate_preset,
      ...(year === 2027 ? {
        federalMethod:'IRS 15-T 2027 Worksheet 1A',
        federalW4Step2:settings.federal_w4_step2_2027,
        socialSecurityWageBase:rules.socialSecurityWageBase,
      } : {}),
      residencePsdPending, filingReady: errors.length === 0 && warnings.length === 0 && !residencePsdPending,
      residentPsd: settings.resident_psd, workPsd: settings.work_psd,
      residenceState: settings.residence_state, addressVersion: settings.address_version,
      addressEffectiveDate: settings.address_effective_date, locationVerifiedAt: settings.location_verified_at,
      locationSource: settings.location_source, stateIncomeJurisdiction: njResident ? 'NJ' : 'PA',
      njReciprocityCertificateDate: njResident ? settings.nj_reciprocity_date : null,
      stateWithholding: njResident ? { jurisdiction:'NJ', rate:getNjRateCode(employee), allowances:numberOrZero(employee.nj_allowances), additional:numberOrZero(employee.nj_additional_withholding), exempt:employee.nj_exempt === true } : { jurisdiction:'PA',rate:rules.incomePercent },
      residentEitRate: residentRate, workEitRate: workRate, localEitRate: eitRate,
      rateSources: { residentEit:residentRate === null ? 'unconfirmed' : 'configured', workEit:configuredWorkRate ? 'configured' : 'muncy_worksite_default', lst:validNumber(settings.lst_annual) ? 'configured' : 'muncy_worksite_default' },
      paIncomeTaxRate: njResident ? 0 : rules.incomePercent, paUcRate: rules.ucPercent,
      lst: {
        annual, installment, nonexemptAnnual, exemption: settings.lst_exemption,
        exemptionYear: settings.lst_exemption_year,
        exemptionApplied: fullyExempt || lowIncomeExempt,
        lowIncomeThreshold: threshold, openingYear: settings.opening_year,
        openingPriorWithheld, openingPriorExemptPeriods: openingExemptPeriods,
        openingPriorLocalWages: history.openingPriorLocalWages,
        localWagesBefore, localWagesThisPayment: taxableWages, localWagesAfter,
        withheldBefore, withheldThisPayment: lst, withheldAfter: moneyRound(withheldBefore + lst),
        exemptPeriodsThisPayment, exemptAmountThisPayment,
        catchUpPeriods, catchUpAmount, outstandingExemptAmountBefore: outstandingExemptAmount,
      },
    },
  }
}

export function getDefaultPaystubPeriod(baseDate = new Date()) {
  const today = new Date(baseDate)
  today.setHours(0, 0, 0, 0)

  const day = today.getDay()
  const diffToMonday = day === 0 ? -6 : 1 - day

  const thisMonday = new Date(today)
  thisMonday.setDate(today.getDate() + diffToMonday)
  thisMonday.setHours(0, 0, 0, 0)

  const start = new Date(thisMonday)
  start.setDate(thisMonday.getDate() - 7)

  const end = new Date(start)
  end.setDate(start.getDate() + 6)

  return {
    start: start.toISOString().slice(0, 10),
    end: end.toISOString().slice(0, 10),
  }
}

export function calculatePaystubDetails({
  employee = {},
  taxProfile = {},
  logs = [],
  deductions = {},
  reimbursements = 0,
  periodStart,
  periodEnd,
  priorYtdGross = 0,
  priorYtdEmployeeTaxes = 0,
  priorYtdDeductions = 0,
  priorYtdDeductionBreakdown = {},
  priorYtdReimbursements = 0,
  priorYtdNetPay = 0,
  recordedPayment = null,
  paymentDate,
  priorPayments = [],
} = {}) {
  const employeeWithTaxProfile = {
    ...(employee || {}),
    ...(taxProfile || {}),
  }

  const filteredLogs = logs.filter((row) => {
    if (!row.work_date) return true
    if (periodStart && row.work_date < periodStart) return false
    if (periodEnd && row.work_date > periodEnd) return false
    return true
  })

  const normalizedRows = filteredLogs
    .map((row) => normalizePayrollRow(row, employeeWithTaxProfile))
    .sort((a, b) => String(a.work_date || '').localeCompare(String(b.work_date || '')))

  const payrollTotals = calculatePayrollTotals(normalizedRows, employeeWithTaxProfile)
  const weeksCount = getWeeksInSelectedPeriod(periodStart, periodEnd)
  const employerForm = String(employeeWithTaxProfile?.employer_form || '').trim().toUpperCase()
  const isTaxExempt = employerForm === 'OTHER' || employerForm === '1099'
  const isPaPayroll = isPennsylvaniaEmployee(employee) && !isTaxExempt
  const paSettings = isPaPayroll ? paSettingsForPayment(employeeWithTaxProfile.pa_tax_settings, paymentDate) : null
  const paYear = isPaPayroll ? Number(paPaymentDate(paymentDate).slice(0,4)) : null
  const socialSecurityWageBase = PA_PAYROLL_YEARS[paYear]?.socialSecurityWageBase ?? TAX_LIMITS_2026.socialSecurityWageBase

  let grossPay = numberOrZero(payrollTotals.totalLabor)

  if (employeeWithTaxProfile?.pay_type === 'monthly') {
    grossPay = moneyRound((numberOrZero(employeeWithTaxProfile?.monthly_salary) / 4) * weeksCount)
  }

  if (employeeWithTaxProfile?.pay_type === 'one_time') {
    grossPay = moneyRound(employeeWithTaxProfile?.monthly_salary)
  }

  const mainLabor =
    employeeWithTaxProfile?.pay_type === 'hourly' ? moneyRound(payrollTotals.mainLabor) : grossPay
  const overtimeLabor =
    employeeWithTaxProfile?.pay_type === 'hourly' ? moneyRound(payrollTotals.overtimeLabor) : 0
  const payPeriod = isPaPayroll && Object.hasOwn(PA_PAY_PERIODS_PER_YEAR, paSettings.pay_frequency)
    ? paSettings.pay_frequency : inferPayPeriod(periodStart, periodEnd)
  const ytdGrossBefore = moneyRound(priorYtdGross)
  const ytdGrossAfter = moneyRound(ytdGrossBefore + grossPay)

  const socialSecurityTaxable = isTaxExempt
    ? 0
    : taxableByWageBase(grossPay, ytdGrossBefore, socialSecurityWageBase)
  const njUiWorkforceTaxable = isTaxExempt
    ? 0
    : taxableByWageBase(grossPay, ytdGrossBefore, TAX_LIMITS_2026.njUiWorkforceWageBase)
  const njDiFliTaxable = isTaxExempt
    ? 0
    : taxableByWageBase(grossPay, ytdGrossBefore, TAX_LIMITS_2026.njDiFliWageBase)
  const additionalMedicareTaxable = isTaxExempt
    ? 0
    : moneyRound(
        Math.max(0, ytdGrossAfter - FICA.additionalMedicareThreshold) -
          Math.max(0, ytdGrossBefore - FICA.additionalMedicareThreshold)
      )

  const federalIncomeTax = calculateFederalIncomeTax({
    grossPay,
    employee: employeeWithTaxProfile,
    payPeriod,
    isTaxExempt,
    use2027: paYear === 2027,
    step2: paSettings?.federal_w4_step2_2027,
  })
  const socialSecurity = moneyRound(socialSecurityTaxable * FICA.socialSecurity)
  const medicare = isTaxExempt ? 0 : moneyRound(grossPay * FICA.medicare)
  const additionalMedicare = moneyRound(
    additionalMedicareTaxable * FICA.additionalMedicare
  )
  const njStateIncomeTax = calculateNewJerseyIncomeTax({
    grossPay,
    employee: employeeWithTaxProfile,
    payPeriod,
    isTaxExempt,
  })
  const njSuiWorkforce = moneyRound(
    njUiWorkforceTaxable * (TAX_RATES_2026.njUi + TAX_RATES_2026.njWorkforce)
  )
  const njDisabilityInsurance = moneyRound(
    njDiFliTaxable * TAX_RATES_2026.njDisability
  )
  const njFamilyLeaveInsurance = moneyRound(
    njDiFliTaxable * TAX_RATES_2026.njFamilyLeave
  )

  const employeeTaxes = [
    {
      key: 'federalIncomeTax',
      label: 'Federal Income Tax',
      amount: federalIncomeTax,
    },
    {
      key: 'socialSecurity',
      label: 'Social Security',
      amount: socialSecurity,
      taxableWages: socialSecurityTaxable,
    },
    {
      key: 'medicare',
      label: additionalMedicare > 0 ? 'Medicare + Additional Medicare' : 'Medicare',
      amount: moneyRound(medicare + additionalMedicare),
      taxableWages: grossPay,
    },
    {
      key: 'njStateIncomeTax',
      label: 'NJ State Income Tax',
      amount: njStateIncomeTax,
    },
    {
      key: 'njSuiWorkforce',
      label: 'NJ SUI / Workforce Development',
      amount: njSuiWorkforce,
      taxableWages: njUiWorkforceTaxable,
    },
    {
      key: 'njDisabilityInsurance',
      label: 'NJ Disability Insurance',
      amount: njDisabilityInsurance,
      taxableWages: njDiFliTaxable,
    },
    {
      key: 'njFamilyLeaveInsurance',
      label: 'NJ Family Leave Insurance',
      amount: njFamilyLeaveInsurance,
      taxableWages: njDiFliTaxable,
    },
  ]

  const paTaxes = isPaPayroll ? calculatePennsylvaniaTaxes({
    grossPay, settings: paSettings, employee: employeeWithTaxProfile, paymentDate, priorPayments, payPeriod,
  }) : null
  if (paTaxes) employeeTaxes.splice(3, employeeTaxes.length - 3, ...paTaxes.taxes)

  const totalEmployeeTaxes = moneyRound(
    employeeTaxes.reduce((sum, tax) => sum + tax.amount, 0)
  )
  const totalDeductions = getDeductionTotal(deductions)
  const totalReimbursements = moneyRound(reimbursements)
  const netPay = moneyRound(
    grossPay - totalEmployeeTaxes - totalDeductions + totalReimbursements
  )
  const regularRate = numberOrZero(employeeWithTaxProfile.hourly_rate)
  const overtimeRate =
    employeeWithTaxProfile?.pay_type === 'hourly' &&
    employeeWithTaxProfile?.overtime_enabled === true
      ? moneyRound(regularRate * 1.5)
      : 0
  const ytdEmployeeTaxes = moneyRound(
    priorYtdEmployeeTaxes + numberOrZero(recordedPayment?.employee_tax ?? totalEmployeeTaxes)
  )
  const ytdDeductions = moneyRound(priorYtdDeductions + totalDeductions)
  const ytdReimbursements = moneyRound(priorYtdReimbursements + totalReimbursements)
  const ytdNetPay = moneyRound(
    priorYtdNetPay + numberOrZero(recordedPayment?.net_pay ?? netPay)
  )

  return {
    rows: normalizedRows,
    grossPay,
    mainHours: round2(payrollTotals.mainHours),
    overtimeHours: round2(payrollTotals.overtimeHours),
    regularRate,
    overtimeRate,
    mainLabor,
    overtimeLabor,
    ytdGrossPay: ytdGrossAfter,
    employeeTaxes,
    totalEmployeeTaxes,
    ytdEmployeeTaxes,
    deductions: {
      rent: moneyRound(deductions.rent),
      electric: moneyRound(deductions.electric),
      water: moneyRound(deductions.water),
      clean: moneyRound(deductions.clean),
      transport: moneyRound(deductions.transport),
      ytdRent: moneyRound(numberOrZero(priorYtdDeductionBreakdown.rent) + numberOrZero(deductions.rent)),
      ytdElectric: moneyRound(numberOrZero(priorYtdDeductionBreakdown.electric) + numberOrZero(deductions.electric)),
      ytdWater: moneyRound(numberOrZero(priorYtdDeductionBreakdown.water) + numberOrZero(deductions.water)),
      ytdClean: moneyRound(numberOrZero(priorYtdDeductionBreakdown.clean) + numberOrZero(deductions.clean)),
      ytdTransport: moneyRound(numberOrZero(priorYtdDeductionBreakdown.transport) + numberOrZero(deductions.transport)),
      total: totalDeductions,
      ytdTotal: ytdDeductions,
    },
    reimbursements: totalReimbursements,
    ytdReimbursements,
    netPay,
    ytdNetPay,
    taxMeta: paTaxes ? {
      ...paTaxes.meta,
      federalFilingStatus: getFederalFilingStatus(employeeWithTaxProfile),
      ytdGrossBefore,
      ytdGrossAfter,
      isTaxExempt,
    } : {
      year: 2026,
      payPeriod,
      periodsPerYear: PAY_PERIODS_PER_YEAR[payPeriod] || 52,
      federalFilingStatus: getFederalFilingStatus(employeeWithTaxProfile),
      njRateCode: getNjRateCode(employeeWithTaxProfile),
      njAllowances: Math.max(0, numberOrZero(employeeWithTaxProfile.nj_allowances)),
      ytdGrossBefore,
      ytdGrossAfter,
      isTaxExempt,
    },
  }
}
