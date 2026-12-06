import test from 'node:test'
import assert from 'node:assert/strict'
import { archivedCheckView } from '../src/utils/archivedCheckDetails.js'
import { payrollPrintPayload } from '../src/utils/payrollPrintReservations.js'

const week = {startText:'2026-11-23', endText:'2026-11-29'}
const employee = {id:'employee', first_name:'Original', last_name:'Payee', pay_type:'hourly', employer_form:'W2'}
const source = {employee, fullName:'Original Payee', paymentDate:'2026-12-05', checkTotals:{mainHours:40, overtimeHours:0, mainLabor:800, overtimeLabor:0, totalLabor:800, employeeTaxNum:100, netPay:700, rows:[{work_date:'2026-11-23', reg_hours:8}], employeeTaxes:[{key:'saved',label:'Original tax',amount:100}]}}
function payroll() {
  const payload = payrollPrintPayload(source, week)
  return {row:{kind:'payroll', source:'issued', status:'printed', check_number:12761, payee:'Current renamed worker', company:'', pay_date:'2026-12-05', period_start:week.startText, period_end:week.endText, amount:700}, check:{...payload, check_number:12761, status:'printed'}, reservation:{payload}, employee:{...employee,first_name:'Changed',hourly_rate:9999}, payments:[]}
}

test('frozen payroll view preserves original payee, date, amount and tax/time snapshot despite current employee changes', () => {
  const detail = payroll()
  const view = archivedCheckView(detail)
  assert.equal(view.payee,'Original Payee'); assert.equal(view.amount,700); assert.equal(view.payDate,'2026-12-05')
  assert.equal(view.bankProps.totals.employeeTaxes[0].label,'Original tax')
  assert.equal(view.bankProps.totals.rows[0].work_date,'2026-11-23')
  assert.equal(view.canPrint,true)
  assert.equal(view.bankProps.companyName,undefined,'Individual payroll must retain the shared payer company header')
  detail.reservation.payload.display.row.checkTotals.netPay = 999
  assert.equal(view.bankProps.totals.netPay,700,'The rendered frozen record must be an independent snapshot')
})

test('mismatched frozen amount or check date is rejected before printing', () => {
  const badAmount = payroll(); badAmount.reservation.payload.display.row.checkTotals.netPay = 701
  assert.throws(() => archivedCheckView(badAmount), /Не удалось проверить/)
  const badDate = payroll(); badDate.row.pay_date = '2026-12-06'
  assert.throws(() => archivedCheckView(badDate), /Не удалось проверить/)
})

test('legacy payroll displays saved financial totals and never invents time records, tax items or YTD from current payroll', () => {
  const detail = payroll(); detail.reservation = null
  const view = archivedCheckView(detail)
  assert.equal(view.amount,700); assert.equal(view.bankProps.totals.totalLabor,800)
  assert.deepEqual(view.bankProps.totals.rows,[]); assert.deepEqual(view.bankProps.totals.employeeTaxes,[])
  assert.equal(view.bankProps.totals.ytdNetPay,undefined); assert.equal(view.bankProps.totals.ytdEmployeeTaxes,undefined)
  assert.equal(view.canPrint,false); assert.equal(view.frozen,false)
})

test('pending, draft, raw reprint and void payroll remain read-only even with a frozen snapshot', () => {
  for (const status of ['printing','draft','reprint','void']) {
    const detail = payroll(); detail.row.status = status
    if (status === 'printing') { detail.row.source = 'reservation'; detail.check = null }
    const view = archivedCheckView(detail)
    assert.equal(view.canPrint,false,status)
    assert.equal(view.voided,status === 'void')
  }
})

test('manual archive uses stored cents, payee and memo and any void event disables active printing', () => {
  const detail = {row:{kind:'manual',source:'issued',status:'printed',check_number:12770,pay_date:'2026-12-05',amount:123.45},check:{check_number:12770,payee:'Original vendor',pay_date:'2026-12-05',amount_cents:12345,memo:'Original memo',void_record:null}}
  const view = archivedCheckView(detail)
  assert.equal(view.payee,'Original vendor'); assert.equal(view.amount,123.45)
  assert.equal(view.bankProps.manualFields.amount.words,'One hundred twenty-three dollars and 45/100')
  assert.equal(view.bankProps.manualFields.memo,'Original memo'); assert.equal(view.canPrint,true)
  detail.check.void_record=[{}]
  assert.equal(archivedCheckView(detail).voided,true); assert.equal(archivedCheckView(detail).canPrint,false)
})
