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
  assert.throws(() => archivedCheckView(badAmount), /Unable to verify/)
  const badDate = payroll(); badDate.row.pay_date = '2026-12-06'
  assert.throws(() => archivedCheckView(badDate), /Unable to verify/)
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

test('restored archive sections keep the issued bank amount and enable the full fixed stub layout without reissuing or claiming an original snapshot', () => {
  const detail=payroll();detail.reservation=null;detail.check.id='saved-check'
  const totals={...source.checkTotals,rentNum:0,electricNum:0,waterNum:0,cleanNum:0,transportNum:0,overtimeHours:0,overtimeLabor:0,
    archiveRestoration:{time:{source:'reconstructed'},taxes:{source:'recorded-total'},ytd:{source:'ledger-reconstruction'}},ytdNetPay:1500}
  detail.restoration={checkId:'saved-check',check:structuredClone(detail.check),payDate:detail.row.pay_date,totals,sections:totals.archiveRestoration,warnings:[]}
  const view=archivedCheckView(detail)
  assert.equal(view.amount,700);assert.equal(view.checkNumber,12761);assert.equal(view.archiveLayout,true)
  assert.equal(view.bankProps.totals.ytdNetPay,1500);assert.equal(view.restorationSections.time.source,'reconstructed')
  assert.equal(view.canPrint,false);assert.equal(view.frozen,false)
  detail.restoration.totals.netPay=701
  assert.throws(()=>archivedCheckView(detail),/Unable to verify/,'Restoration cannot replace the original bank amount')
})

test('another check or inferred date cannot be attached to a restored historical bank check', () => {
  const detail=payroll();detail.reservation=null;detail.check.id='saved-check'
  const totals={...source.checkTotals,rentNum:0,electricNum:0,waterNum:0,cleanNum:0,transportNum:0,overtimeHours:0,overtimeLabor:0}
  detail.restoration={checkId:'different-check',check:structuredClone(detail.check),totals,sections:{}}
  assert.throws(()=>archivedCheckView(detail),/Unable to verify/)
  detail.restoration.checkId='saved-check';detail.restoration.payDate='2026-12-06'
  assert.throws(()=>archivedCheckView(detail),/Unable to verify/)
})

test('separate archive reads cannot mix changed employee, period, state or snapshot scopes even when their totals match', () => {
  for (const [key,value] of Object.entries({employee_id:'other-employee',pay_period_start:'2026-11-16',pay_period_end:'2026-11-22',created_at:'2026-12-04T17:00:00Z',check_number:12762,status:'void',tax_snapshot:{version:1}})) {
    const detail=payroll();detail.reservation=null;detail.check.id='saved-check'
    const totals={...source.checkTotals,rentNum:0,electricNum:0,waterNum:0,cleanNum:0,transportNum:0,overtimeHours:0,overtimeLabor:0}
    detail.restoration={checkId:'saved-check',check:{...structuredClone(detail.check),[key]:value},totals,sections:{}}
    assert.throws(()=>archivedCheckView(detail),/Unable to verify/,key)
  }
})

test('missing archive detail sources preserve known weekly hours when historical wage allocation is unavailable', () => {
  const detail=payroll();detail.reservation=null;detail.check.regular_hours=50;detail.check.regular_labor=0
  const totals=archivedCheckView(detail).bankProps.totals
  assert.equal(totals.mainHours,50);assert.equal(totals.mainLabor,0);assert.equal(totals.totalLabor,800)
  assert.equal(totals.taxMeta.historicalBreakdownUnavailable,true)
})
