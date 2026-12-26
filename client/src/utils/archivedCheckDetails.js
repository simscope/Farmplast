import { getPayrollPaymentDate } from './payrollYtd.js'
import { parseManualCheckAmount } from './manualCheck.js'
import { isManualCheckVoid } from './manualCheckPersistence.js'
import { mapPayrollRowToCheckTotals } from './payrollPrint.js'

const deductions = ['rent', 'electric', 'water', 'clean', 'transport']
const fields = {
  regular_hours:'mainHours', overtime_hours:'overtimeHours', regular_labor:'mainLabor',
  overtime_labor:'overtimeLabor', gross_pay:'totalLabor', employee_tax:'employeeTaxNum',
  ...Object.fromEntries(deductions.map(key => [key, `${key}Num`])), net_pay:'netPay',
}
const money = value => Math.round((Number(value) + Number.EPSILON) * 100) / 100
const equalMoney = (left, right) => Number.isFinite(Number(left)) && Number.isFinite(Number(right)) && money(left) === money(right)
const reviewError = () => Error('Unable to verify the check details. Reload the check before viewing or printing.')

function legacyTotals(check) {
  const totals = Object.fromEntries(Object.entries(fields).map(([stored, displayed]) => [displayed, Number(check[stored] || 0)]))
  if (Object.values(totals).some(value => !Number.isFinite(value))) throw reviewError()
  const splitAvailable = equalMoney(totals.mainLabor + totals.overtimeLabor, totals.totalLabor)
  return {
    ...totals, taxableHours:totals.mainHours, taxableLabor:totals.mainLabor,
    employeeDeductions:deductions.reduce((sum, key) => sum + totals[`${key}Num`], 0),
    employeeTaxes:[], rows:[], filteredForView:[], rowsByDate:{},
    archiveRestoration:{
      time:{source:'unavailable',reason:'Historical daily time entries could not be verified.'},
      taxes:{source:'recorded-total',itemizationAvailable:false,reason:'Only the recorded total withholding is available.'},
      ytd:{source:'unavailable',reason:'Historical year-to-date totals could not be verified.'},
    },
    taxMeta:{ jurisdiction:check.tax_snapshot?.jurisdiction || 'NJ', recorded:true, isReady:true,
      historicalBreakdownUnavailable:!splitAvailable, historicalTimeRecordsUnavailable:true },
  }
}

function verifiedRestoration(detail) {
  const restored = detail.restoration
  if (!restored) return null
  const scope = ['id', 'employee_id', 'check_number', 'pay_period_start', 'pay_period_end', 'created_at', 'printed_at', 'printed_confirmed_at', 'status', 'voided_at']
  if (restored.checkId !== detail.check?.id || !restored.check || !restored.totals ||
    scope.some(key => (restored.check[key] ?? null) !== (detail.check[key] ?? null)) ||
    JSON.stringify(restored.check.tax_snapshot ?? null) !== JSON.stringify(detail.check.tax_snapshot ?? null) ||
    Object.entries(fields).some(([stored, displayed]) => !equalMoney(restored.totals[displayed], detail.check[stored] || 0))) throw reviewError()
  return restored
}

function verifiedFrozenRow(detail) {
  const payload = detail.reservation?.payload
  const display = payload?.display?.row
  if (!display) return null
  const totals = mapPayrollRowToCheckTotals(display)
  const stored = detail.check || payload
  if (Object.entries(fields).some(([storedKey, displayKey]) => !equalMoney(totals[displayKey] || 0, stored[storedKey] || 0)) ||
    !equalMoney(payload.net_pay, detail.row.amount) ||
    getPayrollPaymentDate(payload.pay_date) !== getPayrollPaymentDate(detail.row.pay_date) ||
    payload.pay_period_start !== detail.row.period_start || payload.pay_period_end !== detail.row.period_end) throw reviewError()
  if (detail.check && Object.keys(fields).some(key => !equalMoney(payload[key] || 0, detail.check[key] || 0))) throw reviewError()
  if (display.grouped_company) {
    if (!Array.isArray(display.grouped_items) || !display.grouped_items.length) throw reviewError()
    const sum = display.grouped_items.reduce((total, child) => total + Number(mapPayrollRowToCheckTotals(child).netPay || 0), 0)
    if (!equalMoney(sum, payload.net_pay)) throw reviewError()
  }
  return structuredClone(display)
}

// Render only saved values. Current wages, current tax profiles and live work
// logs never participate in an archived bank amount or tax breakdown.
export function archivedCheckView(detail) {
  const row = detail?.row
  if (!row || !['manual', 'payroll'].includes(row.kind) || !Number.isSafeInteger(row.check_number) || row.check_number < 1) throw reviewError()
  const check = detail.check
  const payload = detail.reservation?.payload
  let payDate = getPayrollPaymentDate(row.pay_date)
  const voided = row.status === 'void' || Boolean(check?.voided_at) || ['void', 'voided'].includes(check?.status) ||
    (row.kind === 'manual' && isManualCheckVoid(check))
  const pending = row.status === 'printing' || row.source === 'reservation'
  const draft = row.status === 'draft'
  const active = !voided && !pending && !draft && row.status === 'printed'
  if (check && Number(check.check_number) !== row.check_number) throw reviewError()
  if (row.kind === 'manual') {
    const original = check || payload
    const amount = original && parseManualCheckAmount((Number(original.amount_cents) / 100).toFixed(2))
    const originalDate = getPayrollPaymentDate(original?.pay_date)
    if (!amount || !original?.payee || originalDate !== payDate || !equalMoney(amount.amount, row.amount)) throw reviewError()
    return {
      row, detail, kind:'manual', checkNumber:row.check_number, payee:original.payee, payDate,
      amount:amount.amount, pending, draft, voided, frozen:true, canPrint:active,
      bankProps:{ employee:{}, fullName:original.payee, checkNumber:String(row.check_number), payDate,
        checkAmount:amount.amount, totals:{netPay:amount.amount}, manualFields:{payee:original.payee, memo:original.memo || '', amount} },
    }
  }
  const frozen = verifiedFrozenRow(detail)
  const original = check || payload
  if (!original || !equalMoney(original.net_pay, row.amount)) throw reviewError()
  const restoration = !frozen ? verifiedRestoration(detail) : null
  if (restoration?.payDate && restoration.payDate !== payDate) {
    const originalSnapshotDate = getPayrollPaymentDate(check?.tax_snapshot?.paymentDate)
    if (restoration.sections?.taxes?.source !== 'snapshot' || restoration.payDate !== originalSnapshotDate) throw reviewError()
    payDate = originalSnapshotDate
  }
  const totals = frozen ? mapPayrollRowToCheckTotals(frozen) : restoration?.totals || legacyTotals(original)
  // Current profile values are not a historical employee-number/pay-type record.
  const employee = frozen?.employee || {id:original.employee_id, employee_number:restoration?.historicalEmployee?.employee_number}
  const frozenName = [frozen?.employee?.first_name, frozen?.employee?.last_name].filter(Boolean).join(' ')
  const fullName = frozen?.fullName || frozenName || row.payee || [detail.employee?.first_name, detail.employee?.last_name].filter(Boolean).join(' ') || 'Payee unavailable'
  return {
    row, detail, kind:'payroll', checkNumber:row.check_number, payee:employee.employer_form === 'Other' && employee.company_name ? employee.company_name : fullName, payDate,
    amount:Number(original.net_pay), pending, draft, voided, frozen:Boolean(frozen),
    restoration, restorationSections:totals.archiveRestoration, archiveLayout:!frozen,
    canPrint:active && Boolean(frozen) && Boolean(payDate), grouped:Boolean(frozen?.grouped_company),
    bankProps:{ employee, fullName, ...(frozen?.grouped_company ? {companyName:fullName} : {}), totals,
      groupedItems:frozen?.grouped_items || [], periodStart:row.period_start, periodEnd:row.period_end,
      checkNumber:String(row.check_number), payDate, checkAmount:Number(original.net_pay) },
  }
}
