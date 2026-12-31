import { calcDayHours } from './payrollMath.js'
import { getPayrollPaymentDate } from './payrollYtd.js'

const deductions = ['rent', 'electric', 'water', 'clean', 'transport']
const financial = {regular_hours:'mainHours', overtime_hours:'overtimeHours', regular_labor:'mainLabor', overtime_labor:'overtimeLabor', gross_pay:'totalLabor', employee_tax:'employeeTaxNum', net_pay:'netPay', ...Object.fromEntries(deductions.map(key => [key, `${key}Num`]))}
const numeric = value => ['number', 'string'].includes(typeof value) && String(value).trim() !== '' && Number.isFinite(Number(value))
const rounded = value => Math.round((Number(value) + Number.EPSILON) * 100) / 100
const equal = (a, b) => numeric(a) && numeric(b) && Math.abs(Number(a) - Number(b)) < 0.005
const instant = value => value && Number.isFinite(Date.parse(value)) ? Date.parse(value) : null
const day = value => getPayrollPaymentDate(value)
const clone = value => structuredClone(value)
const section = (source, reason, extra = {}) => ({source, reason, ...extra})
const clock = value => typeof value === 'string' && /^(?:[01]\d|2[0-3]):[0-5]\d(?::[0-5]\d)?$/.test(value) ? value : null
const numberOrNull = value => numeric(value) && Number(value) >= 0 ? Number(value) : null
const periodKey = row => JSON.stringify([row.employee_id, row.period_start || row.pay_period_start, row.period_end || row.pay_period_end])

function datesFrom(start) {
  if (!day(start)) return []
  return Array.from({length:7}, (_, index) => {
    const date = new Date(`${start}T12:00:00Z`)
    date.setUTCDate(date.getUTCDate() + index)
    return date.toISOString().slice(0, 10)
  })
}
function emptyRow(date) {
  return {work_date:date, time_in:null, time_out:null, lunch_hours:null, downtime_hours:null, reg_hours:null, restoration_status:'unavailable', hoursUnavailable:true}
}
function weekKey(date) {
  const value = new Date(`${date}T12:00:00Z`)
  value.setUTCDate(value.getUTCDate() - (value.getUTCDay() + 6) % 7)
  return value.toISOString().slice(0, 10)
}
function hoursMatch(rows, check) {
  if (!rows.length || rows.some(row => !numeric(row.reg_hours) || Number(row.reg_hours) < 0)) return false
  const weeks = new Map()
  for (const row of rows) weeks.set(weekKey(row.work_date), (weeks.get(weekKey(row.work_date)) || 0) + Number(row.reg_hours))
  const overtime = Number(check.overtime_hours || 0) > 0
  const regular = [...weeks.values()].reduce((sum, hours) => sum + (overtime ? Math.min(40, hours) : hours), 0)
  const extra = overtime ? [...weeks.values()].reduce((sum, hours) => sum + Math.max(0, hours - 40), 0) : 0
  return equal(rounded(regular), check.regular_hours || 0) && equal(rounded(extra), check.overtime_hours || 0)
}
function frameRows(frame, rows, source) {
  return frame.map(date => {
    const stored = rows.find(row => row.work_date === date)
    if (!stored) return emptyRow(date)
    return {...emptyRow(date), ...clone(stored), work_date:date, time_in:clock(stored.time_in), time_out:clock(stored.time_out),
      lunch_hours:numberOrNull(stored.lunch_hours), downtime_hours:numberOrNull(stored.downtime_hours),
      reg_hours:numberOrNull(stored.reg_hours), restoration_status:source, hoursUnavailable:!numeric(stored.reg_hours)}
  })
}
function snapshotFinanciallyMatches(snapshot, check) {
  if (snapshot?.version !== 1 || snapshot.jurisdiction !== 'PA' || !day(snapshot.paymentDate) || day(snapshot.paymentDate) !== snapshot.paymentDate) return false
  // An older check has no adjustment. Never infer one from a mismatch.
  const adjusted = Object.hasOwn(snapshot, 'netAdjustment')
  const adjustment = adjusted ? snapshot.netAdjustment : 0
  if (!Number.isFinite(adjustment) || (adjusted && adjustment === 0)) return false
  const cents = Math.round(adjustment * 100)
  if (!Number.isSafeInteger(cents) || cents / 100 !== adjustment) return false
  const amounts = {grossPay:'gross_pay', totalEmployeeTaxes:'employee_tax', netPay:'net_pay', mainHours:'regular_hours', overtimeHours:'overtime_hours', mainLabor:'regular_labor', overtimeLabor:'overtime_labor'}
  return Object.entries(amounts).every(([key, saved]) => equal(snapshot[key], check[saved] || 0)) &&
    deductions.every(key => equal(snapshot.deductions?.[key], check[key] || 0)) &&
    equal(snapshot.deductions?.total, deductions.reduce((sum, key) => sum + Number(check[key] || 0), 0)) &&
    numeric(snapshot.reimbursements) && equal(Number(snapshot.grossPay) - Number(snapshot.totalEmployeeTaxes) - Number(snapshot.deductions.total) + Number(snapshot.reimbursements) + adjustment, snapshot.netPay) &&
    Array.isArray(snapshot.employeeTaxes) && snapshot.employeeTaxes.every(tax => typeof tax.label === 'string' && numeric(tax.amount) && Number(tax.amount) >= 0) &&
    equal(snapshot.employeeTaxes.reduce((sum, tax) => sum + Number(tax.amount), 0), check.employee_tax || 0)
}
function snapshotTime(snapshot, check, frame) {
  if (!Array.isArray(snapshot.workRows)) return null
  const rows = snapshot.workRows
  const seen = new Set()
  if (rows.some(row => {
    if (!frame.includes(row.work_date) || seen.has(row.work_date) || !numeric(row.reg_hours) || Number(row.reg_hours) < 0) return true
    seen.add(row.work_date)
    return false
  })) return null
  if (!hoursMatch(rows, check) && !(rows.length === 0 && equal(check.regular_hours || 0, 0) && equal(check.overtime_hours || 0, 0))) return null
  return frameRows(frame, rows, 'snapshot')
}
function restoreTime(context, check, snapshot, frame) {
  if (snapshot) {
    const rows = snapshotTime(snapshot, check, frame)
    if (rows) return {rows, metadata:section('snapshot', 'Original work rows were saved in the tax snapshot.')}
  }
  const anchor = instant(check.created_at)
  const logs = (context.work_logs || []).filter(row => row.employee_id === check.employee_id && row.work_date >= check.pay_period_start && row.work_date <= check.pay_period_end)
  const counts = new Map()
  for (const row of logs) counts.set(row.work_date, (counts.get(row.work_date) || 0) + 1)
  const eligible = logs.filter(row => {
    const created = instant(row.created_at), updated = row.updated_at ? instant(row.updated_at) : created
    return anchor !== null && created !== null && updated !== null && created <= anchor && updated <= anchor && row.is_deleted !== true && counts.get(row.work_date) === 1
  })
  const known = frameRows(frame, eligible.map(row => ({...row, reg_hours:null})), 'unavailable')
  if (frame.length !== 7 || frame[6] !== check.pay_period_end || eligible.length !== logs.length || !eligible.length) {
    return {rows:known, metadata:section('unavailable', 'Work rows are missing, duplicated, deleted, changed after this check, or do not describe one complete payroll week.')}
  }
  if (hoursMatch(eligible, check)) return {rows:frameRows(frame, eligible, 'reconstructed'), metadata:section('reconstructed', 'Stored day hours reconcile with the saved regular and overtime hours.', {method:'stored-hours'})}
  if (eligible.every(row => clock(row.time_in) && clock(row.time_out) && numberOrNull(row.lunch_hours) !== null && numberOrNull(row.downtime_hours) !== null)) {
    const derived = eligible.map(row => ({...row, reg_hours:calcDayHours(row.time_in, row.time_out, Number(row.lunch_hours), Number(row.downtime_hours))}))
    if (hoursMatch(derived, check)) return {rows:frameRows(frame, derived, 'reconstructed'), metadata:section('reconstructed', 'Quarter-hour clock calculations using the stored lunch and downtime reconcile with the saved hours.', {method:'stored-clock-quarter-hours'})}
  }
  return {rows:known, metadata:section('unavailable', 'The stored day rows do not reconcile with the saved regular and overtime hours.')}
}
function samePayment(check, payment) {
  return payment.employee_id === check.employee_id && payment.period_start === check.pay_period_start && payment.period_end === check.pay_period_end &&
    equal(payment.total_labor, check.gross_pay) && equal(payment.employee_tax, check.employee_tax) && equal(payment.net_pay, check.net_pay) &&
    deductions.every(key => equal(payment[key] || 0, check[key] || 0))
}
function paymentMatchesCheck(payment, check) { return samePayment(check, payment) }
function unavailableYtd(reason) { return {values:{}, metadata:section('unavailable', reason), warnings:[]} }
function restoreYtd(context, check, payDate) {
  const anchor = instant(check.created_at)
  if (!payDate || anchor === null || !Array.isArray(context.payments) || !Array.isArray(context.checks)) return unavailableYtd('The original payment date or complete payment context is unavailable.')
  const ownPeriod = JSON.stringify([check.employee_id, check.pay_period_start, check.pay_period_end])
  const payments = context.payments.filter(payment => payment.employee_id === check.employee_id)
  const own = payments.filter(payment => periodKey(payment) === ownPeriod)
  if (own.length !== 1 || !samePayment(check, own[0]) || day(own[0].paid_at) !== payDate || instant(own[0].created_at) === null) return unavailableYtd('The saved check does not have one unambiguous matching payment and payment date.')
  const ownPayment = own[0]
  if (ownPayment.updated_at && (instant(ownPayment.updated_at) === null || instant(ownPayment.updated_at) > anchor)) return unavailableYtd('The matching payment was changed after this check was created.')
  const year = payDate.slice(0, 4)
  const relevantPrior = payments.filter(payment => periodKey(payment) !== ownPeriod && day(payment.paid_at)?.slice(0, 4) === year && day(payment.paid_at) <= payDate)
  if (relevantPrior.some(payment => {
    const created = instant(payment.created_at), updated = payment.updated_at ? instant(payment.updated_at) : created
    return created === null || updated === null || created > anchor || updated > anchor
  })) return unavailableYtd('An earlier-dated payment was recorded or changed after this check; omitting it would produce an incomplete year-to-date balance.')
  const prior = payments.filter(payment => {
    const date = day(payment.paid_at), created = instant(payment.created_at), updated = payment.updated_at ? instant(payment.updated_at) : created
    if (periodKey(payment) === ownPeriod || !date || date.slice(0, 4) !== year || date > payDate || created === null || created > anchor || updated === null || updated > anchor) return false
    if (date === payDate && instant(ownPayment.created_at) !== null && created > instant(ownPayment.created_at)) return false
    return true
  })
  const selected = [...prior, ownPayment]
  const keys = selected.map(periodKey)
  if (new Set(keys).size !== keys.length) return unavailableYtd('Multiple payment records exist for a payroll period in this year-to-date history.')
  // A ledger row may have been overwritten or moved to another payment year.
  // Do not publish a smaller YTD just because that row disappeared from the
  // selected ledger. Earlier issued checks are independent evidence of a gap.
  for (const issued of context.checks.filter(item => item.employee_id === check.employee_id)) {
    const wasIssued = ['printed', 'paid', 'reprint'].includes(issued.status) ||
      (['void', 'voided'].includes(issued.status) && instant(issued.printed_confirmed_at) !== null)
    const created = instant(issued.created_at)
    if (!wasIssued || created === null || created > anchor) continue
    const savedSnapshot = snapshotFinanciallyMatches(issued.tax_snapshot, issued) ? issued.tax_snapshot : null
    const issuedDate = savedSnapshot ? savedSnapshot.paymentDate : day(issued.printed_at) || day(issued.created_at)
    if (!issuedDate || issuedDate.slice(0, 4) !== year || issuedDate > payDate) continue
    if (!selected.some(payment => paymentMatchesCheck(payment, issued))) {
      return unavailableYtd('An earlier issued check has no matching payment in the selected year-to-date history; its original payment chronology is incomplete.')
    }
  }
  for (const payment of selected) {
    if (!numeric(payment.total_labor) || !numeric(payment.employee_tax) || !numeric(payment.net_pay) || deductions.some(key => !numeric(payment[key] ?? 0))) return unavailableYtd('A payment in the year-to-date history has incomplete saved amounts.')
    const checks = context.checks.filter(item => item.employee_id === check.employee_id && periodKey(item) === periodKey(payment) &&
      (['printed', 'paid', 'reprint'].includes(item.status) || (['void', 'voided'].includes(item.status) && instant(item.printed_confirmed_at) !== null)))
    if (checks.length !== 1 || !paymentMatchesCheck(payment, checks[0]) || instant(checks[0].created_at) === null || instant(checks[0].created_at) > anchor || checks[0].voided_at || ['void', 'voided', 'reprint'].includes(checks[0].status)) {
      return unavailableYtd('A payroll period has a reissued, voided, conflicting or missing printed check, so its original year-to-date balance cannot be established.')
    }
  }
  const sum = key => rounded(selected.reduce((total, payment) => total + Number(payment[key] || 0), 0))
  const values = {ytdGrossPay:sum('total_labor'), ytdEmployeeTaxes:sum('employee_tax'), ytdNetPay:sum('net_pay'), ...Object.fromEntries(deductions.map(key => [`ytd${key[0].toUpperCase()}${key.slice(1)}`, sum(key)]))}
  const warnings = ['Year-to-date totals are reconstructed from the payment ledger; they are not an original printed snapshot.']
  if (instant(ownPayment.created_at) > anchor) warnings.push('The matching payment was recorded after the check was created; year-to-date totals are a ledger reconstruction only.')
  return {values, metadata:section('ledger-reconstruction', 'Matching payment records in the New York payment year, through this payment date and check creation cutoff.', {paymentIds:selected.map(payment => payment.id).filter(Boolean)}), warnings}
}

// Financial values always come from the saved check. This module does not read
// current wages, employee lunch/downtime flags, tax cards, or current tax rules.
export function restoreArchivedPayroll(context) {
  const check = context?.check
  if (!check?.id || !check.employee_id || !day(check.pay_period_start) || !day(check.pay_period_end) || check.pay_period_start > check.pay_period_end ||
    (context.check_id && context.check_id !== check.id) || (context.employee_id && context.employee_id !== check.employee_id) ||
    (context.period_start && context.period_start !== check.pay_period_start) || (context.period_end && context.period_end !== check.pay_period_end)) throw Error('The historical payroll context does not match the saved check.')
  const totals = Object.fromEntries(Object.entries(financial).map(([stored, displayed]) => [displayed, Number(check[stored] || 0)]))
  if (Object.values(totals).some(value => !Number.isFinite(value))) throw Error('The saved check has invalid financial amounts.')
  const warnings = []
  const candidate = check.tax_snapshot
  const snapshot = snapshotFinanciallyMatches(candidate, check) ? candidate : null
  if (candidate && !snapshot) warnings.push('The stored tax snapshot does not reconcile with this check; its itemized details were not used.')
  const payDate = snapshot ? candidate.paymentDate : day(context.archive_pay_date ?? context.pay_date)
  const frame = datesFrom(check.pay_period_start)
  const time = restoreTime(context, check, snapshot, frame)
  let taxes = [{key:'recordedEmployeeTaxes', label:'Employee tax as paid', amount:totals.employeeTaxNum}]
  let taxMetadata = section('recorded-total', 'Only the total employee tax withheld was saved; itemized taxes are unavailable.', {itemizationAvailable:false})
  if (snapshot && Array.isArray(snapshot.employeeTaxes) && snapshot.employeeTaxes.every(tax => typeof tax.label === 'string' && numeric(tax.amount) && Number(tax.amount) >= 0) &&
    equal(snapshot.employeeTaxes.reduce((sum, tax) => sum + Number(tax.amount), 0), check.employee_tax || 0)) {
    taxes = clone(snapshot.employeeTaxes)
    taxMetadata = section('snapshot', 'Original itemized employee taxes were saved in the tax snapshot.', {itemizationAvailable:true})
  }
  const ytd = restoreYtd(context, check, payDate)
  const sections = {time:time.metadata, taxes:taxMetadata, ytd:ytd.metadata}
  const resultTotals = {...totals, ...ytd.values, totalReg:rounded(totals.mainHours + totals.overtimeHours), taxableHours:totals.mainHours, taxableLabor:totals.mainLabor,
    ...(snapshot ? {taxSnapshot:clone(snapshot)} : {}),
    employeeDeductions:rounded(deductions.reduce((sum, key) => sum + totals[`${key}Num`], 0)), employeeTaxes:taxes,
    rows:time.rows, filteredForView:time.rows, rowsByDate:Object.fromEntries(time.rows.map(row => [row.work_date, row])), archiveRestoration:sections,
    taxMeta:{jurisdiction:candidate?.jurisdiction === 'PA' ? 'PA' : 'NJ', recorded:true, isReady:true, paymentDate:payDate, historicalTimeRecordsUnavailable:time.metadata.source === 'unavailable', historicalBreakdownUnavailable:!equal(totals.mainLabor + totals.overtimeLabor, totals.totalLabor)},
  }
  resultTotals.totalDeductions = rounded(resultTotals.employeeDeductions + totals.employeeTaxNum)
  const persistedEmployee = context.historical_employee
  const historicalEmployee = persistedEmployee?.employee_id === check.employee_id &&
    Number.isSafeInteger(Number(persistedEmployee.employee_number)) && Number(persistedEmployee.employee_number) > 0 &&
    instant(persistedEmployee.recorded_at) !== null && instant(persistedEmployee.recorded_at) <= instant(check.created_at) &&
    day(persistedEmployee.hire_date) && day(persistedEmployee.hire_date) <= check.pay_period_start &&
    (!persistedEmployee.termination_date || (day(persistedEmployee.termination_date) && day(persistedEmployee.termination_date) >= check.pay_period_end)) &&
    persistedEmployee.legacy_inactive === false ? clone(persistedEmployee) : null
  return {checkId:check.id, check:clone(check), payDate, paymentDate:payDate, totals:resultTotals, sections, rows:time.rows, historicalEmployee, warnings:[...warnings, ...ytd.warnings]}
}

export async function loadArchivedPayrollRestoration(client, checkId, {signal} = {}) {
  if (typeof checkId !== 'string' || !checkId) throw Error('Select a saved payroll check.')
  const query = client.rpc('get_archived_check_reconstruction', {p_check_id:checkId})
  const result = await (query.abortSignal ? query.abortSignal(signal || AbortSignal.timeout(30000)) : query)
  if (result.error) throw result.error
  if (Array.isArray(result.data) && result.data.length !== 1) throw Error('The historical payroll context could not be verified.')
  const context = Array.isArray(result.data) ? result.data[0] : result.data
  if (context?.check?.id !== checkId) throw Error('The historical payroll context returned a different check.')
  return restoreArchivedPayroll(context)
}
