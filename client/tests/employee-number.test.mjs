import test from 'node:test'
import assert from 'node:assert/strict'
import {employeeNumberForSave,applyEmployeeNumberSuggestion} from '../src/utils/employeeNumber.js'

test('manual creation and edits preserve the selected number; blank and invalid input cannot silently allocate',()=>{
  assert.equal(employeeNumberForSave({employee_number:'12',employee_number_edited:true}),12)
  assert.throws(()=>employeeNumberForSave({employee_number:''}),/positive employee number/)
  assert.equal(employeeNumberForSave({id:'existing',employee_number:'12'},true),12)
  for(const employee_number of ['',0,-1,'1.5','invalid',2147483648,Number.MAX_SAFE_INTEGER+1]){
    assert.throws(()=>employeeNumberForSave({employee_number},false),/positive employee number/)
  }
})

test('automatic creation allocates at save time, while edits and transfers keep their explicit number',()=>{
  assert.equal(employeeNumberForSave({employee_number:'110',plant_location:'PA'}),null)
  assert.equal(employeeNumberForSave({employee_number:'110',plant_location:'PA',employee_number_edited:false}),null)
  assert.equal(employeeNumberForSave({employee_number:'110',plant_location:'PA',employee_number_edited:true}),110)
  assert.equal(employeeNumberForSave({id:'existing',employee_number:'110',plant_location:'PA'}),110)
  assert.equal(employeeNumberForSave({id:'existing',transferRequest:true,employee_number:'111',plant_location:'PA'}),111)
  assert.throws(()=>employeeNumberForSave({employee_number:'100',plant_location:'NJ'}),/between 1 and 99/)
  assert.throws(()=>employeeNumberForSave({employee_number:'99',plant_location:'PA'}),/between 100 and 199/)
})

test('initial suggestion autofills number and ZKT ID, while late replies and retries preserve manual input',()=>{
  assert.deepEqual(applyEmployeeNumberSuggestion({employee_number:'',zkt_user_id:''},3),{employee_number:'3',zkt_user_id:'3'})
  for(const employee_number of ['19','']) {
    const manual={employee_number,zkt_user_id:employee_number,employee_number_edited:true}
    assert.equal(applyEmployeeNumberSuggestion(manual,3),manual)
    if(employee_number)assert.equal(employeeNumberForSave(manual),19)
  }
  const existing={id:'existing',employee_number:'8'}
  assert.equal(applyEmployeeNumberSuggestion(existing,3),existing)
})
