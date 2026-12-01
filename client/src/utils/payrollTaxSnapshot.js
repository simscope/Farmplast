import { calculatePaystubDetails as calculateCurrentPaystub } from '../lib/payrollTaxMath.js'
import { createPaTaxSnapshot } from './paTaxProfile.js'
import { getPayrollPaymentDate } from './payrollYtd.js'

export { getDefaultPaystubPeriod } from '../lib/payrollTaxMath.js'

const deductionKeys = ['rent', 'electric', 'water', 'clean', 'transport']
const money = value => Math.round((Number(value || 0) + Number.EPSILON) * 100) / 100

// A payment is the source of truth once issued. Never regenerate a historical
// PA tax breakdown from today's employee settings, rates, or time records.
export function calculatePaystubDetails(options = {}) {
  const details = calculateCurrentPaystub(options)
  const recorded = options.recordedPayment
  const stored = recorded?.tax_snapshot
  const isPa = details.taxMeta?.jurisdiction === 'PA' || stored?.jurisdiction === 'PA'
  if (!isPa) return details
  if (!recorded) {
    return {
      ...details,
      taxSnapshot: details.taxMeta?.jurisdiction === 'PA' && details.taxMeta.isReady
        ? createPaTaxSnapshot(details, options.paymentDate) : null,
    }
  }

  const hasSnapshot = stored?.version === 1 && stored?.jurisdiction === 'PA'
  const deductions = Object.fromEntries(deductionKeys.map(key => [key, money(recorded[key])]))
  const totalDeductions = money(Object.values(deductions).reduce((sum, value) => sum + value, 0))
  const grossPay = money(recorded.total_labor)
  const totalEmployeeTaxes = money(recorded.employee_tax)
  const netPay = money(recorded.net_pay)
  // Legacy rows may have an adjusted printed amount. Preserve it explicitly;
  // do not invent a reimbursement or a historical earnings/tax breakdown.
  const reimbursements = hasSnapshot ? money(stored.reimbursements) : 0
  const paymentDate = getPayrollPaymentDate(recorded.paid_at)
  const priorDeductionBreakdown = options.priorYtdDeductionBreakdown || {}
  for (const key of deductionKeys) {
    deductions[`ytd${key[0].toUpperCase()}${key.slice(1)}`] = money(Number(priorDeductionBreakdown[key] || 0) + deductions[key])
  }
  return {
    ...details,
    ...(hasSnapshot ? Object.fromEntries([
      'mainHours', 'overtimeHours', 'regularRate', 'overtimeRate', 'mainLabor', 'overtimeLabor',
    ].map(key => [key, money(stored[key])])) : {
      mainLabor: grossPay, overtimeLabor: 0, mainHours: 0, overtimeHours: 0, regularRate: 0, overtimeRate: 0,
    }),
    rows: hasSnapshot && Array.isArray(stored.workRows) ? stored.workRows : [],
    grossPay,
    employeeTaxes: hasSnapshot ? stored.employeeTaxes : [{
      key: 'recordedEmployeeTaxes', label: 'Employee taxes as originally paid', amount: totalEmployeeTaxes,
    }],
    totalEmployeeTaxes,
    netPay,
    reimbursements,
    ytdGrossPay: money(Number(options.priorYtdGross || 0) + grossPay),
    ytdEmployeeTaxes: money(Number(options.priorYtdEmployeeTaxes || 0) + totalEmployeeTaxes),
    ytdNetPay: money(Number(options.priorYtdNetPay || 0) + netPay),
    ytdReimbursements: money(Number(options.priorYtdReimbursements || 0) + reimbursements),
    deductions: { ...deductions, total: totalDeductions, ytdTotal: money(Number(options.priorYtdDeductions || 0) + totalDeductions) },
    taxSnapshot: hasSnapshot ? stored : null,
    taxMeta: {
      ...(hasSnapshot ? stored.taxMeta : {}),
      jurisdiction: 'PA', year: Number(paymentDate.slice(0, 4)), paymentDate,
      isReady: true, errors: [], recorded: true, recordedPaymentId: recorded.id,
      historicalBreakdownUnavailable: !hasSnapshot,
      historicalTimeRecordsUnavailable: !hasSnapshot || !Array.isArray(stored.workRows),
      ytdGrossBefore: money(options.priorYtdGross), ytdGrossAfter: money(Number(options.priorYtdGross || 0) + grossPay),
    },
  }
}

// Preserve cents across the card/report/check adapters for PA; NJ adapters keep
// their existing behavior. The same snapshot follows the calculated amounts.
export function paPayrollCheckFields(details) {
  if (details.taxMeta?.jurisdiction !== 'PA') return {}
  const deductions = details.deductions
  return {
    taxMeta: details.taxMeta, taxSnapshot: details.taxSnapshot,
    totalLabor: details.grossPay, mainLabor: details.mainLabor, overtimeLabor: details.overtimeLabor,
    mainHours: details.mainHours, overtimeHours: details.overtimeHours,
    totalReg: money(details.mainHours + details.overtimeHours),
    taxableHours: details.mainHours, taxableLabor: details.mainLabor,
    employeeTaxNum: details.totalEmployeeTaxes, employeeTaxes: details.employeeTaxes,
    rentNum: deductions.rent, electricNum: deductions.electric, waterNum: deductions.water,
    cleanNum: deductions.clean, transportNum: deductions.transport,
    ytdRent: deductions.ytdRent, ytdElectric: deductions.ytdElectric, ytdWater: deductions.ytdWater,
    ytdClean: deductions.ytdClean, ytdTransport: deductions.ytdTransport,
    employeeDeductions: deductions.total,
    totalDeductions: money(details.totalEmployeeTaxes + deductions.total),
    netPay: details.netPay, ytdEmployeeTaxes: details.ytdEmployeeTaxes, ytdNetPay: details.ytdNetPay,
    ...(details.taxMeta.recorded ? {
      rows: details.rows, filteredForView: details.rows,
      rowsByDate: Object.fromEntries(details.rows.filter(row => row.work_date).map(row => [row.work_date, row])),
    } : {}),
  }
}

export function assertPaPayrollReady(totals) {
  if (totals?.taxMeta?.jurisdiction !== 'PA') return
  if (totals.taxMeta.isReady !== true) {
    throw new Error(`Complete Pennsylvania tax setup before issuing a check: ${(totals.taxMeta.errors || []).join(' ')}`)
  }
  if (!totals.taxMeta.recorded && !totals.taxSnapshot) throw new Error('The Pennsylvania tax calculation must be refreshed before printing.')
}

export function assertPaCheckAmount(totals, amount) {
  assertPaPayrollReady(totals)
  if (totals?.taxMeta?.jurisdiction === 'PA' && money(amount) !== money(totals.netPay)) {
    throw new Error('The PA check amount must match calculated net pay. Update the earnings or deductions before printing.')
  }
}

export async function findRecordedPaCheck(supabase, employeeId, periodStart, periodEnd, totals) {
  let query = supabase.from('payroll_checks')
    .select('id,check_number,net_pay,status,created_at,printed_at,tax_snapshot')
    .eq('employee_id', employeeId).eq('pay_period_start', periodStart).eq('pay_period_end', periodEnd)
    .in('status', ['printed', 'paid']).is('voided_at', null)
    .eq('gross_pay', totals.totalLabor).eq('employee_tax', totals.employeeTaxNum).eq('net_pay', totals.netPay)
    .eq('rent', totals.rentNum).eq('electric', totals.electricNum).eq('water', totals.waterNum)
    .eq('clean', totals.cleanNum).eq('transport', totals.transportNum)
  if (totals.taxSnapshot) query = query.eq('tax_snapshot', JSON.stringify(totals.taxSnapshot))
  const { data, error } = await query.order('created_at', { ascending: false }).limit(1).maybeSingle()
  if (error) throw error
  if (!data || (totals.taxSnapshot && !samePayrollSnapshot(data.tax_snapshot, totals.taxSnapshot))) {
    throw new Error('This period was already paid. No matching issued check is available to reprint; review the saved payment.')
  }
  return data
}

function sorted(value) {
  if (Array.isArray(value)) return value.map(sorted)
  if (value && typeof value === 'object') return Object.fromEntries(Object.keys(value).sort().map(key => [key, sorted(value[key])]))
  return value
}

export function samePayrollSnapshot(a, b) {
  return JSON.stringify(sorted(a)) === JSON.stringify(sorted(b))
}
