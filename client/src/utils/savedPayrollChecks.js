import { getPayrollPaymentDate, getPayrollYtdTotals } from './payrollYtd.js'
import { samePayrollSnapshot } from './payrollTaxSnapshot.js'

const pageSize = 500
const fields = 'id,employee_id,check_number,pay_period_start,pay_period_end,status,voided_at,regular_hours,overtime_hours,regular_labor,overtime_labor,gross_pay,employee_tax,rent,electric,water,clean,transport,net_pay,created_at,printed_at,tax_snapshot'
const deductions = ['rent', 'electric', 'water', 'clean', 'transport']
const amounts = {
  regular_labor:'mainLabor', overtime_labor:'overtimeLabor', gross_pay:'totalLabor',
  employee_tax:'employeeTaxNum', rent:'rentNum', electric:'electricNum', water:'waterNum',
  clean:'cleanNum', transport:'transportNum', net_pay:'netPay',
}
const hours = { regular_hours:'mainHours', overtime_hours:'overtimeHours' }
const reviewError = () => Error('The saved check does not match this payroll. Review the saved payment before issuing or reprinting a check.')
const money = value => Math.round((Number(value || 0) + Number.EPSILON) * 100) / 100
const amountEqual = (left, right) => money(left) === money(right)
const hourEqual = (left, right) => Math.abs(Number(left || 0) - Number(right || 0)) < 0.000001
const totalValues = item => item?.checkTotals || item?.totals || {
  mainHours:item?.regularHours, overtimeHours:item?.overtimeHours, mainLabor:item?.regularLabor,
  overtimeLabor:item?.overtimeLabor, totalLabor:item?.grossPay, netPay:item?.netPay,
  employeeTaxNum:item?.deductions?.tax, ...Object.fromEntries(deductions.map(key => [`${key}Num`, item?.deductions?.[key]])),
}
const sourceRows = item => item.grouped_company ? item.grouped_items || [] : [item]
const ownerId = item => sourceRows(item)[0]?.employee?.id
const isFinal = check => ['printed', 'paid'].includes(check?.status) && !check.voided_at
const timestamp = value => Number.isFinite(Date.parse(value)) ? Date.parse(value) : 0
const latestFirst = (left, right) => timestamp(right.created_at) - timestamp(left.created_at) || Number(right.check_number) - Number(left.check_number)

function eligible(check, employeeId, week) {
  return Boolean(check?.id && employeeId && String(check.employee_id) === String(employeeId) &&
    check.pay_period_start === week.startText && check.pay_period_end === week.endText && isFinal(check) &&
    Number.isSafeInteger(Number(check.check_number)) && Number(check.check_number) > 0)
}

function assertSavedAmounts(check) {
  if (Object.keys({ ...amounts, ...hours }).some(key => !Number.isFinite(Number(check[key] ?? 0))) ||
    check.gross_pay == null || check.net_pay == null || check.employee_tax == null) throw reviewError()
}

function matchesTotals(check, totals) {
  return Object.entries(amounts).every(([stored, rendered]) => amountEqual(check[stored], totals[rendered])) &&
    Object.entries(hours).every(([stored, rendered]) => hourEqual(check[stored], totals[rendered]))
}

function matchesPaTotals(check, totals) {
  // Legacy PA payments retain authoritative aggregates but explicitly have no
  // historical earnings split. Do not compare their placeholder hours/split to
  // the separately stored check's original earnings details.
  if (!totals.taxMeta?.historicalBreakdownUnavailable) return matchesTotals(check, totals)
  return Object.entries(amounts).filter(([stored]) => !['regular_labor', 'overtime_labor'].includes(stored))
    .every(([stored, rendered]) => amountEqual(check[stored], totals[rendered]))
}

function matchesPayment(check, payment) {
  return amountEqual(check.gross_pay, payment.total_labor) && amountEqual(check.employee_tax, payment.employee_tax) &&
    amountEqual(check.net_pay, payment.net_pay) && deductions.every(key => amountEqual(check[key], payment[key]))
}

function paymentFor(employeeId, week, check, payments) {
  return payments.filter(payment => String(payment.employee_id) === String(employeeId) &&
    payment.period_start === week.startText && payment.period_end === week.endText &&
    getPayrollPaymentDate(payment.paid_at) && matchesPayment(check, payment))
    .sort((left, right) => Math.max(timestamp(right.paid_at), timestamp(right.created_at)) - Math.max(timestamp(left.paid_at), timestamp(left.created_at)))[0]
}

function savedDate(item, week, check, payments) {
  if (!item.grouped_company) {
    const payment = paymentFor(item.employee.id, week, check, payments)
    const recordedPaDate = totalValues(item).taxMeta?.jurisdiction === 'PA' && totalValues(item).taxMeta?.recorded
      ? getPayrollPaymentDate(totalValues(item).taxMeta.paymentDate) : ''
    return getPayrollPaymentDate(payment?.paid_at) || recordedPaDate ||
      getPayrollPaymentDate(check.printed_at) || getPayrollPaymentDate(check.created_at)
  }
  const dates = sourceRows(item).map(source => {
    const totals = totalValues(source)
    const paymentShape = {
      gross_pay:totals.totalLabor, employee_tax:totals.employeeTaxNum, net_pay:totals.netPay,
      ...Object.fromEntries(deductions.map(key => [key, totals[`${key}Num`]])),
    }
    return getPayrollPaymentDate(paymentFor(source.employee.id, week, paymentShape, payments)?.paid_at)
  })
  return dates.length && dates.every(date => date && date === dates[0]) ? dates[0] :
    getPayrollPaymentDate(check.printed_at) || getPayrollPaymentDate(check.created_at)
}

function savedYtd(item, week, check, date, payments) {
  const total = { ytdEmployeeTaxes:0, ytdNetPay:0, ...Object.fromEntries(deductions.map(key => [`ytd${key[0].toUpperCase()}${key.slice(1)}`, 0])) }
  for (const source of sourceRows(item)) {
    const prior = getPayrollYtdTotals(payments, { employeeId:source.employee.id, periodStart:week.startText, periodEnd:week.endText, paymentDate:date })
    const current = item.grouped_company ? totalValues(source) : Object.fromEntries(Object.entries(amounts).map(([stored, rendered]) => [rendered, Number(check[stored] || 0)]))
    total.ytdEmployeeTaxes += prior.priorYtdEmployeeTaxes + Number(current.employeeTaxNum || 0)
    total.ytdNetPay += prior.priorYtdNetPay + Number(current.netPay || 0)
    for (const key of deductions) total[`ytd${key[0].toUpperCase()}${key.slice(1)}`] += prior.priorYtdDeductionBreakdown[key] + Number(current[`${key}Num`] || 0)
  }
  return Object.fromEntries(Object.entries(total).map(([key, value]) => [key, money(value)]))
}

function attachSavedCheck(item, week, check, payments) {
  assertSavedAmounts(check)
  const previous = totalValues(item)
  const unchanged = matchesTotals(check, previous)
  const paymentDate = savedDate(item, week, check, payments)
  if (!paymentDate) throw reviewError()
  const savedTotals = {
    ...previous,
    ...Object.fromEntries(Object.entries({ ...amounts, ...hours }).map(([stored, rendered]) => [rendered, Number(check[stored] || 0)])),
    ...savedYtd(item, week, check, paymentDate, payments),
  }
  savedTotals.totalReg = savedTotals.mainHours + savedTotals.overtimeHours
  savedTotals.taxableHours = savedTotals.mainHours
  savedTotals.taxableLabor = savedTotals.mainLabor
  savedTotals.employeeDeductions = money(deductions.reduce((sum, key) => sum + Number(check[key] || 0), 0))
  savedTotals.totalDeductions = money(savedTotals.employeeDeductions + savedTotals.employeeTaxNum)
  savedTotals.taxMeta = {
    ...previous.taxMeta, jurisdiction:previous.taxMeta?.jurisdiction || check.tax_snapshot?.jurisdiction || 'NJ',
    recorded:true, paymentDate, isReady:true, errors:[],
  }
  if (!unchanged) {
    savedTotals.employeeTaxes = [{ key:'recordedEmployeeTaxes', label:'Employee taxes as originally paid', amount:savedTotals.employeeTaxNum }]
    savedTotals.taxMeta.historicalBreakdownUnavailable = true
    savedTotals.taxMeta.historicalTimeRecordsUnavailable = true
    savedTotals.rows = []; savedTotals.filteredForView = []; savedTotals.rowsByDate = {}
  }
  const result = {
    ...item, recordedCheck:{ ...check }, recordedPaymentDate:paymentDate,
    print_check_number:Number(check.check_number), paymentDate, checkTotals:savedTotals, totals:savedTotals,
    regularHours:savedTotals.mainHours, overtimeHours:savedTotals.overtimeHours,
    regularLabor:savedTotals.mainLabor, overtimeLabor:savedTotals.overtimeLabor,
    grossPay:savedTotals.totalLabor, netPay:savedTotals.netPay,
    deductions:{ tax:savedTotals.employeeTaxNum, ...Object.fromEntries(deductions.map(key => [key, Number(check[key] || 0)])) },
    otherDeductions:savedTotals.employeeDeductions, totalDeductions:savedTotals.totalDeductions,
  }
  if (!unchanged) { result.rows = []; result.rowsByDate = {}; result.days = [] }
  if (item.grouped_company) result.grouped_items = sourceRows(item).map(source => ({ ...source, paymentDate }))
  return result
}

// Load by employee AND exact period. An employee's last_check_number can refer
// to another week and must never be used to fill a payroll preview.
export async function hydrateSavedPayrollRows(supabase, week, rows, priorPayments = []) {
  if (!Array.isArray(rows) || !rows.length) return []
  if (!getPayrollPaymentDate(week?.startText) || !getPayrollPaymentDate(week?.endText) || week.startText > week.endText) throw reviewError()
  const ids = [...new Set(rows.map(ownerId).filter(Boolean))]
  if (!ids.length) return rows
  const checks = []
  for (let offset = 0; ; offset += pageSize) {
    const { data, error } = await supabase.from('payroll_checks').select(fields)
      .in('employee_id', ids).eq('pay_period_start', week.startText).eq('pay_period_end', week.endText)
      .in('status', ['printed', 'paid']).is('voided_at', null)
      .order('created_at', { ascending:false }).order('check_number', { ascending:false }).order('id', { ascending:true })
      .range(offset, offset + pageSize - 1)
    if (error) throw error
    checks.push(...(data || []))
    if (!data || data.length < pageSize) break
  }
  return rows.map(item => {
    const candidates = checks.filter(check => eligible(check, ownerId(item), week)).sort(latestFirst)
    const totals = totalValues(item)
    const isPa = totals.taxMeta?.jurisdiction === 'PA'
    const expectedSnapshot = totals.taxSnapshot
    const selected = isPa ? candidates.find(check => matchesPaTotals(check, totals) &&
      (!expectedSnapshot || samePayrollSnapshot(check.tax_snapshot, expectedSnapshot))) : candidates[0]
    if (!selected) {
      if (isPa && (candidates.length || totals.taxMeta?.recorded)) throw reviewError()
      return item
    }
    if (item.grouped_company && !matchesTotals(selected, totals)) throw reviewError()
    return attachSavedCheck(item, week, selected, priorPayments)
  })
}

// A recorded row is only printable as the original immutable check. This guard
// runs before any batch writes, so accidental editing cannot trigger reissuance.
export function validateRecordedPayrollRow(item, week) {
  const check = item?.recordedCheck
  if (!eligible(check, ownerId(item), week) || !matchesTotals(check, totalValues(item)) ||
    Number(item.print_check_number) !== Number(check.check_number) ||
    !getPayrollPaymentDate(item.recordedPaymentDate) || item.paymentDate !== item.recordedPaymentDate ||
    (item.grouped_company && sourceRows(item).some(source => source.paymentDate !== item.paymentDate)) ||
    (totalValues(item).taxSnapshot && !samePayrollSnapshot(totalValues(item).taxSnapshot, check.tax_snapshot))) throw reviewError()
  assertSavedAmounts(check)
  return check
}

export async function revalidateRecordedPayrollRow(supabase, week, item) {
  const original = validateRecordedPayrollRow(item, week)
  const { data, error } = await supabase.from('payroll_checks').select(fields).eq('id', original.id)
    .eq('employee_id', original.employee_id).eq('pay_period_start', week.startText).eq('pay_period_end', week.endText)
    .in('status', ['printed', 'paid']).is('voided_at', null).maybeSingle()
  if (error) throw error
  if (!data || !eligible(data, ownerId(item), week) || Number(data.check_number) !== Number(original.check_number) ||
    !matchesTotals(data, totalValues(item)) || !samePayrollSnapshot(data.tax_snapshot, original.tax_snapshot)) throw reviewError()
  return data
}
