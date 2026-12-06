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
const reviewError = () => Error('Не удалось проверить данные чека. Загрузите его повторно перед просмотром или печатью.')

function legacyTotals(check) {
  const totals = Object.fromEntries(Object.entries(fields).map(([stored, displayed]) => [displayed, Number(check[stored] || 0)]))
  if (Object.values(totals).some(value => !Number.isFinite(value))) throw reviewError()
  const splitAvailable = equalMoney(totals.mainLabor + totals.overtimeLabor, totals.totalLabor)
  if (!splitAvailable) { totals.mainLabor = totals.totalLabor; totals.overtimeLabor = 0; totals.mainHours = 0; totals.overtimeHours = 0 }
  return {
    ...totals, taxableHours:totals.mainHours, taxableLabor:totals.mainLabor,
    employeeDeductions:deductions.reduce((sum, key) => sum + totals[`${key}Num`], 0),
    employeeTaxes:[], rows:[], filteredForView:[], rowsByDate:{},
    taxMeta:{ jurisdiction:check.tax_snapshot?.jurisdiction || 'NJ', recorded:true, isReady:true,
      historicalBreakdownUnavailable:!splitAvailable, historicalTimeRecordsUnavailable:true },
  }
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
  const payDate = getPayrollPaymentDate(row.pay_date)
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
  const totals = frozen ? mapPayrollRowToCheckTotals(frozen) : legacyTotals(original)
  const employee = frozen?.employee || { ...(detail.employee || {}), ...(row.company ? {company_name:row.company} : {}) }
  const fullName = frozen?.fullName || row.payee || [employee.first_name, employee.last_name].filter(Boolean).join(' ') || 'Получатель не сохранился'
  return {
    row, detail, kind:'payroll', checkNumber:row.check_number, payee:employee.employer_form === 'Other' && employee.company_name ? employee.company_name : fullName, payDate,
    amount:Number(original.net_pay), pending, draft, voided, frozen:Boolean(frozen),
    canPrint:active && Boolean(frozen) && Boolean(payDate), grouped:Boolean(frozen?.grouped_company),
    bankProps:{ employee, fullName, ...(frozen?.grouped_company ? {companyName:fullName} : {}), totals,
      groupedItems:frozen?.grouped_items || [], periodStart:row.period_start, periodEnd:row.period_end,
      checkNumber:String(row.check_number), payDate, checkAmount:Number(original.net_pay) },
  }
}
