import test from 'node:test'
import assert from 'node:assert/strict'
import { calculatePaystubDetails } from '../src/lib/payrollTaxMath.js'
import { createPaTaxSnapshot, getMuncyTaxSettings, MUNCY_2026_PSD_CODES } from '../src/utils/paTaxProfile.js'
import { verifiedResidence } from './fixtures/verifiedResidence.mjs'

const employee = { plant_location:'PA', employer_form:'W2', pay_type:'one_time', monthly_salary:1000 }
const period = { paymentDate:'2026-12-01', periodStart:'2026-11-23', periodEnd:'2026-11-29' }
const ready = (changes = {}) => ({ ...getMuncyTaxSettings({lst_prior_withheld:0,...changes}), ...verifiedResidence, resident_psd:changes.resident_psd ?? '410601' })
const calculate = (settings = ready(), changes = {}) => calculatePaystubDetails({ employee,...period,taxProfile:{pa_tax_settings:settings},...changes })
const lst = result => result.employeeTaxes.find(t=>t.key==='paLocalServicesTax').amount

test('Muncy preset never certifies an unknown address, but its configured rates remain payable',()=>{
 const settings=getMuncyTaxSettings({location_verified:true})
 assert.equal(settings.resident_psd,'')
 assert.equal(settings.location_verified,false)
 assert.equal(settings.lst_prior_withheld,'')
 const result=calculate(settings)
 assert.equal(result.taxMeta.isReady,true)
 assert.equal(result.taxMeta.filingReady,false)
 assert.ok(result.taxMeta.warnings.length>0)
 assert.equal(result.netPay,795.56)
 assert.equal(createPaTaxSnapshot(result,period.paymentDate).taxMeta.filingReady,false)
})

test('a verified Muncy address and PSD produce the official $1,000 example with no pending filing fields',()=>{
 const result=calculate()
 assert.equal(result.taxMeta.isReady,true)
 assert.equal(result.taxMeta.filingReady,true)
 assert.equal(result.taxMeta.residentPsd,'410601')
 assert.equal(result.netPay,795.56)
 assert.equal(lst(result),1)
 const snapshot=createPaTaxSnapshot(result,period.paymentDate)
 assert.equal(snapshot.taxMeta.addressVersion,verifiedResidence.address_version)
 assert.equal(snapshot.taxMeta.residenceState,'PA')
})

test('all three Muncy municipalities share the same tax rate, and a pending home PSD is a filing warning',()=>{
 assert.deepEqual(MUNCY_2026_PSD_CODES,['410601','410602','410603'])
 for(const resident_psd of MUNCY_2026_PSD_CODES){assert.equal(calculate(ready({resident_psd})).taxMeta.isReady,true);assert.equal(calculate(ready({resident_psd})).netPay,795.56)}
 const pending=calculate({...ready(),resident_psd:''})
 assert.equal(pending.taxMeta.isReady,true)
 assert.equal(pending.taxMeta.filingReady,false)
 assert.equal(pending.netPay,795.56)
 assert.ok(pending.taxMeta.warnings.some(e=>/Residence PSD/.test(e)))
})

test('applying the preset preserves LST balances and exemptions while requiring rate verification again',()=>{
 const balances={lst_prior_withheld:51.5,lst_prior_local_wages:11000,lst_exemption:'low_income',lst_exemption_year:2026,lst_nonexempt_annual:5,lst_prior_exempt_periods:2}
 const settings=getMuncyTaxSettings({...balances,...verifiedResidence})
 for(const [key,value] of Object.entries(balances))assert.equal(settings[key],value)
 assert.equal(settings.location_verified,false)
 assert.equal(lst(calculate(ready({lst_prior_withheld:51.5}))),0.5)
 const result=calculate(ready({lst_prior_withheld:51.5}))
 const next=calculate(ready({lst_prior_withheld:''}),{paymentDate:'2026-12-08',priorPayments:[{tax_snapshot:createPaTaxSnapshot(result,period.paymentDate)}]})
 assert.equal(next.taxMeta.isReady,true)
 assert.equal(lst(next),0)
})

test('unsupported years remain errors while unverified changes and preset mismatches remain visible warnings',()=>{
 for(const change of [{resident_psd:'410301'},{resident_psd:'510101'},{work_psd:'410602'},{resident_eit_rate:2},{location_verified:false},{address_version:''},{address_effective_date:'2026-12-02'},{lst_prior_withheld:''},{opening_year:2025}]){
  const result=calculate({...ready(),...change})
  assert.equal(result.taxMeta.isReady,true,JSON.stringify(change))
  assert.ok(result.taxMeta.warnings.length>0,JSON.stringify(change))
  assert.equal(result.taxMeta.filingReady,false,JSON.stringify(change))
 }
 assert.equal(calculate(ready(),{paymentDate:'2027-01-01'}).taxMeta.isReady,false)
 assert.equal(calculate({...ready(),local_rate_preset:'',resident_psd:'410301',resident_eit_rate:2}).taxMeta.isReady,true)
})
