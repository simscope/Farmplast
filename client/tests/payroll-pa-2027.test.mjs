import test from 'node:test'
import assert from 'node:assert/strict'
import { calculatePaystubDetails, paPayrollCheckFields } from '../src/utils/payrollTaxSnapshot.js'
import { getMuncyTaxSettings, selectPaOpeningYear } from '../src/utils/paTaxProfile.js'
import { getPayrollYtdTotals } from '../src/utils/payrollYtd.js'
import { payrollPrintPayload } from '../src/utils/payrollPrintReservations.js'
import { originalPrintFixture, stageV2, claim } from './fixtures/checkOriginalDb.mjs'
import { employee as id, reserve, confirm } from './fixtures/checkPrintDb.mjs'
import { verifiedResidence } from './fixtures/verifiedResidence.mjs'

const employee = {id,first_name:'Test',last_name:'PA',plant_location:'PA',employer_form:'W2',pay_type:'one_time',monthly_salary:1000}
const profile = {
  ...getMuncyTaxSettings(),...verifiedResidence,resident_psd:'410601',
  opening_year:2027,lst_prior_withheld:0,lst_prior_local_wages:0,
}
const period = {periodStart:'2026-12-28',periodEnd:'2027-01-03',paymentDate:'2027-01-04'}
const calc = (settings={},fields={},options={}) => calculatePaystubDetails({
  employee,...period,...options,taxProfile:{...fields,pa_tax_settings:{...profile,...settings}},
})
const tax = (pay,key)=>pay.employeeTaxes.find(item=>item.key===key).amount

test('2027 PA check uses the pay date across New Year, including the printed total and database receipt',async t=>{
  const prior={employee_id:id,period_start:'2026-12-21',period_end:'2026-12-27',paid_at:'2026-12-31T17:00:00Z',total_labor:200000}
  const next=getPayrollYtdTotals([prior],{...period,employeeId:id})
  assert.equal(next.priorYtdGross,0)
  const pay=calc({local_rate_preset:'muncy_2026'},{},next)
  assert.equal(pay.taxMeta.year,2027)
  assert.equal(pay.taxMeta.filingReady,true)
  assert.equal(pay.taxMeta.localRatePreset,'muncy_2027')
  assert.equal(tax(pay,'federalIncomeTax'),76.77)
  assert.equal(tax(pay,'socialSecurity'),62)
  assert.equal(tax(pay,'medicare'),14.5)
  assert.equal(tax(pay,'paStateIncomeTax'),30.70)
  assert.equal(tax(pay,'paUnemploymentInsurance'),0.70)
  assert.equal(tax(pay,'paLocalEarnedIncomeTax'),17.50)
  assert.equal(tax(pay,'paLocalServicesTax'),1)
  assert.equal(pay.netPay,796.83)
  const request=payrollPrintPayload({employee,fullName:'Test PA',checkTotals:paPayrollCheckFields(pay)},
    {startText:period.periodStart,endText:period.periodEnd},period.paymentDate)
  const {db}=await originalPrintFixture()
  t.after(()=>db.close())
  const draft=await reserve(db,crypto.randomUUID(),'payroll')
  await stageV2(db,draft.request_id,request)
  assert.equal((await claim(db,draft.request_id)).granted,true)
  const saved=await confirm(db,draft.request_id)
  assert.equal(saved.check.net_pay,796.83)
  assert.equal(saved.payments.length,1)
  assert.deepEqual(saved.payments[0].tax_snapshot,pay.taxSnapshot)
  const reopened=calc({resident_eit_rate:4},{federal_w4_step4c:12},{recordedPayment:saved.payments[0]})
  assert.equal(reopened.netPay,796.83)
  assert.deepEqual(reopened.taxSnapshot,pay.taxSnapshot)
})

test('2027 automated W-4 Worksheet 1A covers all filing statuses and Step 2(c)',()=>{
  for (const [status,normal,checked] of [
    ['single',76.77,132.40],['married',36.15,76.77],['headOfHousehold',55.46,96.79],
  ]) {
    const fields={federal_filing_status:status}
    assert.equal(tax(calc({},fields),'federalIncomeTax'),normal,status)
    assert.equal(tax(calc({federal_w4_step2_2027:true},fields),'federalIncomeTax'),checked,status)
  }
  const fields={federal_w4_step4a:5200,federal_w4_step4b:2600,federal_w4_step3:1040,federal_w4_step4c:5}
  assert.equal(tax(calc({},fields),'federalIncomeTax'),67.77)
  assert.equal(tax(calc({},{...fields,federal_w4_step3:99999}),'federalIncomeTax'),5)
  assert.equal(tax(calc({pay_frequency:'biweekly'},{},{employee:{...employee,monthly_salary:2000}}),'federalIncomeTax'),153.54)
})

test('2027 Social Security cap and Additional Medicare threshold are applied only to earnings above or below each limit',()=>{
  const at = priorYtdGross=>calc({},{},{priorYtdGross})
  assert.equal(tax(at(184500),'socialSecurity'),62)
  assert.equal(tax(at(192200),'socialSecurity'),6.2)
  assert.equal(tax(at(192300),'socialSecurity'),0)
  const high=at(199900)
  assert.equal(tax(at(199000),'medicare'),14.5)
  assert.equal(tax(high,'medicare'),22.60) // 14.50 plus 0.9% of the $900 above the threshold
  assert.equal(tax(high,'paUnemploymentInsurance'),0.7)
})

test('PA withholding rounds half cents up and warns about unrecognized presets',()=>{
  const pay=calc({local_rate_preset:'other'},{},{employee:{...employee,monthly_salary:650}})
  assert.equal(tax(pay,'paStateIncomeTax'),19.96)
  assert.equal(tax(pay,'paUnemploymentInsurance'),0.46)
  assert.ok(pay.taxMeta.warnings.some(message=>message.includes('supported PA local rate preset')))
})

test('opening balances, exemption periods and LST certificates stay in their original tax year',()=>{
  const old={...profile,opening_year:2026,lst_prior_withheld:52,lst_prior_exempt_periods:3,lst_prior_local_wages:18000,
    lst_exemption:'other_employer',lst_exemption_year:2026}
  const next=calc(old)
  assert.equal(next.taxMeta.isReady,true)
  assert.equal(tax(next,'paLocalServicesTax'),1)
  assert.equal(next.taxMeta.lst.outstandingExemptAmountBefore,0)
  assert.equal(next.taxMeta.lst.localWagesBefore,0)
  assert.equal(next.taxMeta.lst.exemptionApplied,false)
  const changed=selectPaOpeningYear(old,2027)
  assert.equal(changed.lst_prior_withheld,'')
  assert.equal(changed.lst_exemption,'none')
  const updated={...changed,lst_prior_withheld:0,lst_exemption:'low_income',lst_exemption_year:2027,
    lst_low_income_threshold:1,lst_nonexempt_annual:0}
  assert.equal(selectPaOpeningYear(updated,2026).lst_prior_withheld,52)
  assert.equal(calc(updated,{}, {paymentDate:'2026-12-31'}).taxMeta.lst.withheldBefore,52)
  assert.equal(calc(updated,{}, {paymentDate:'2026-12-31'}).taxMeta.lst.exemption,'other_employer')
  assert.equal(tax(calc(selectPaOpeningYear(updated,2026)),'paLocalServicesTax'),0.09)
  assert.equal(tax(calc({lst_exemption:'low_income',lst_exemption_year:2027}),'paLocalServicesTax'),0.09)
  assert.equal(calc({}, {},{paymentDate:'2028-01-01'}).taxSnapshot,null)
  assert.equal(calc({opening_year:2026},{},{paymentDate:'2026-12-31'}).netPay,795.56)
})
