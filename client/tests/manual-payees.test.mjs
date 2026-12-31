import test from 'node:test'
import assert from 'node:assert/strict'
import { manualPayees, loadManualPayeeNames } from '../src/utils/manualPayees.js'

test('blank check names include active workers and earlier payees without duplicates or unusable names',()=>{
  const workers = [
    { first_name:'Test', last_name:'Worker', active:true },
    { first_name:'Vendor', last_name:'Rep', employer_form:'Other', company_name:'Test Supply' },
    { first_name:'Inactive', last_name:'Worker', active:false },
    { first_name:' ', last_name:'' },
  ]
  const saved = ['  TEST    Worker ', 'Test Supply', 'test supply', 'Another & Co.', 'x'.repeat(101)]
  assert.deepEqual(manualPayees(workers,saved),['Another & Co.', 'Test Supply', 'TEST Worker', 'Vendor Rep'])
  assert.deepEqual(manualPayees([],[]),[])
})

test('the payee list reads past the first page, omits voids and only requests names and void status',async()=>{
  const signal = new AbortController().signal
  const pages = []
  const records = [
    {payee:'A',void_record:null}, {payee:'B',void_record:[]},
    {payee:'Voided',void_record:[{voided_at:'2026-12-07'}]}, {payee:'A'},
    {payee:'C'}, {payee:'Also void',void_record:{}},
  ]
  const client = {
    from(table){ assert.equal(table,'manual_checks'); return this },
    select(fields,options){
      assert.equal(fields,'payee,void_record:manual_check_voids(voided_at)')
      assert.equal(options.count,'exact')
      return this
    },
    order(field){ assert.equal(field,'check_number');return this },
    range(start,end){ assert.ok(start<=end); pages.push(start);return this },
    async abortSignal(value){
      assert.equal(value,signal)
      const start=pages.at(-1)
      return {data:records.slice(start,start+2),count:records.length}
    },
  }
  assert.deepEqual(await loadManualPayeeNames(client,signal),['A','B','C'])
  assert.deepEqual(pages,[0,2,4])
  client.abortSignal = async()=>({error:Error('Cannot load recipients')})
  await assert.rejects(loadManualPayeeNames(client,signal),/Cannot load recipients/)
})
