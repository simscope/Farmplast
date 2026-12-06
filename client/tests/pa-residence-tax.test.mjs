import test from 'node:test'
import assert from 'node:assert/strict'
import { calculatePaystubDetails } from '../src/lib/payrollTaxMath.js'
import { createPaTaxSnapshot } from '../src/utils/paTaxProfile.js'
import { verifiedResidence } from './fixtures/verifiedResidence.mjs'
import { njResidentWithholding } from '../src/lib/njResidentWithholding.js'

const employee={plant_location:'PA',employer_form:'W2',pay_type:'one_time',monthly_salary:1100}
const settings={...verifiedResidence,resident:true,resident_psd:'410601',resident_eit_rate:1.75,work_psd:'410601',work_eit_rate:.5,lst_annual:52,lst_prior_withheld:0,opening_year:2026,pay_frequency:'weekly'}
const nj={...settings,residence_state:'NJ',resident:false,resident_psd:'880000',resident_eit_rate:0,nj_reciprocity_on_file:true,nj_reciprocity_date:'2026-11-01'}
const calc=(pa=settings,profile={})=>calculatePaystubDetails({employee,paymentDate:'2026-12-05',taxProfile:{nj_withholding_rate:'A',pa_tax_settings:pa,...profile}})
const amount=(result,key)=>result.employeeTaxes.find(t=>t.key===key)?.amount

test('same PA wages use PA residence EIT or NJ reciprocity according to the verified home state',()=>{
 const pa=calc(),residentNj=calc(nj)
 assert.equal(pa.taxMeta.isReady,true)
 assert.equal(amount(pa,'paStateIncomeTax'),33.77)
 assert.equal(amount(pa,'paLocalEarnedIncomeTax'),19.25)
 assert.equal(residentNj.taxMeta.isReady,true)
 assert.equal(amount(residentNj,'njStateIncomeTax'),35.48)
 assert.equal(amount(residentNj,'paStateIncomeTax'),undefined)
 assert.equal(amount(residentNj,'paLocalEarnedIncomeTax'),5.5)
 assert.equal(amount(residentNj,'paUnemploymentInsurance'),.77)
 assert.equal(amount(residentNj,'paLocalServicesTax'),1)
 assert.equal(amount(residentNj,'njSuiWorkforce'),undefined)
 assert.equal(amount(residentNj,'njDisabilityInsurance'),undefined)
 assert.equal(amount(residentNj,'njFamilyLeaveInsurance'),undefined)
 assert.equal(amount(pa,'federalIncomeTax'),amount(residentNj,'federalIncomeTax'))
 assert.equal(residentNj.taxMeta.stateIncomeJurisdiction,'NJ')
})

test('NJ without a current certificate can be paid with PA withholding and an explicit reciprocity warning',()=>{
 for(const changes of [{nj_reciprocity_on_file:false},{nj_reciprocity_date:''},{nj_reciprocity_date:'2026-12-06'}]){
  const result=calc({...nj,...changes})
  assert.equal(result.taxMeta.isReady,true)
  assert.equal(amount(result,'paStateIncomeTax'),33.77)
  assert.equal(amount(result,'njStateIncomeTax'),undefined)
  assert.ok(result.taxMeta.warnings.some(message=>/REV-419EX/.test(message)))
  const snapshot=createPaTaxSnapshot(result,'2026-12-05')
  assert.equal(snapshot.taxMeta.stateIncomeJurisdiction,'PA')
  assert.deepEqual(snapshot.taxMeta.warnings,result.taxMeta.warnings)
 }
 for(const change of [{resident_psd:'410601'},{resident_eit_rate:1.75}]){
  const result=calc({...nj,...change})
  assert.equal(result.taxMeta.isReady,true)
  assert.ok(result.taxMeta.warnings.some(message=>/880000/.test(message)))
 }
})

test('unknown, moved, future-effective and unverified homes warn without blocking PA checks',()=>{
 for(const change of [{address_version:''},{location_verified:false},{residence_state:''},{address_effective_date:'2026-12-06'},{resident_psd:''}]){
  const result=calc({...settings,...change})
  assert.equal(result.taxMeta.isReady,true)
  assert.equal(result.taxMeta.filingReady,false)
  assert.ok(result.taxMeta.warnings.length>0)
  assert.deepEqual(createPaTaxSnapshot(result,'2026-12-05').taxMeta.warnings,result.taxMeta.warnings)
 }
 const result=calc(settings,{residence_address:{street:'PRIVATE SYNTHETIC STREET',city:'PRIVATE CITY',state:'PA',zip:'17756'}})
 const snapshot=JSON.stringify(createPaTaxSnapshot(result,'2026-12-05'))
 assert.ok(!snapshot.includes('PRIVATE'))
 assert.ok(snapshot.includes(verifiedResidence.address_version))
})

test('official NJ A/B bases are applied for each supported payroll frequency, with allowances and extra withholding',()=>{
 for(const [period,grossPay,expectedA,expectedB] of [['weekly',1100,35.48,21.04],['biweekly',2200,71.38,42.48],['semimonthly',2200,65.51,40.66],['monthly',4400,131.09,81.29]]){
  assert.equal(njResidentWithholding({grossPay,period,rate:'A'}),expectedA)
  assert.equal(njResidentWithholding({grossPay,period,rate:'B'}),expectedB)
 }
 assert.equal(njResidentWithholding({grossPay:1100,allowances:1,additional:5}),39.31)
 assert.equal(njResidentWithholding({grossPay:1100,exempt:true,additional:20}),0)
 for(const profile of [{nj_allowances:-1},{nj_withholding_rate:'C'}]){
  const result=calc(nj,profile)
  assert.equal(result.taxMeta.isReady,true)
  assert.ok(result.taxMeta.warnings.length>0)
  assert.equal(amount(result,'njStateIncomeTax'),35.48)
 }
})
