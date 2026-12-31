import test from 'node:test'
import assert from 'node:assert/strict'
import { payrollPrintPayload, payrollAmountTotals, preparePayrollReservations, cancelUnprintedPayrollReservations } from '../src/utils/payrollPrintReservations.js'

const week={startText:'2026-12-21',endText:'2026-12-27'}
const row=(id='a')=>({employee:{id},fullName:`Worker ${id}`,paymentDate:'2027-01-02',checkTotals:{mainHours:40,overtimeHours:2,mainLabor:600,overtimeLabor:45,totalLabor:645,employeeTaxNum:100,rentNum:20,netPay:525,ytdNetPay:525,rows:[]}})
const store=()=>{const values=new Map();return {getItem:key=>values.get(key)||null,setItem:(key,value)=>values.set(key,value),removeItem:key=>values.delete(key)}}
function database(pending=[],loseSecondReserve=false) {
  const rows=structuredClone(pending),calls=[]
  return {rows,calls,
    from(table) {
      assert.equal(table,'check_print_reservations')
      const query={select(){return this},in(){return this},order(){return this},range(){return this},eq(){return this},then(resolve){return Promise.resolve({data:structuredClone(rows.filter(item=>['reserved','printing'].includes(item.status))),error:null}).then(resolve)}}
      return query
    },
    async rpc(name,args) {
      calls.push({name,args})
      let saved=rows.find(item=>item.request_id===args.p_request_id)
      if(name==='reserve_check_number') {
        saved ||= {request_id:args.p_request_id,kind:args.p_kind,check_number:99001+rows.length,status:'reserved',payload:null,receipt:null}
        if(!rows.includes(saved)) rows.push(saved)
        if(loseSecondReserve&&calls.length===2) return {data:null,error:Error('Lost reserve response')}
      } else if(name==='cancel_check_print') saved.status='canceled'
      else throw Error(`Unexpected ${name}`)
      return {data:structuredClone(saved),error:null}
    },
  }
}

test('check date controls the payroll year and a custom NJ amount is identical on check, payment and frozen recovery display',()=>{
  const source=row()
  const payload=payrollPrintPayload(source,week,'2027-01-02',531.27)
  assert.equal(payload.pay_date,'2027-01-02')
  assert.equal(payload.net_pay,531.27)
  assert.equal(payload.payments[0].net_pay,531.27)
  assert.equal(payload.display.row.checkTotals.netPay,531.27)
  assert.equal(payload.display.row.checkTotals.ytdNetPay,531.27)
  source.checkTotals.netPay=999
  assert.equal(payload.display.row.checkTotals.netPay,531.27)
  assert.equal(payload.pay_period_start,'2026-12-21')
})

test('company payload retains the sum of component payments and rejects undistributed amount overrides',()=>{
  const children=[row('a'),row('b')]
  const group={employee:{id:'company'},fullName:'Company',grouped_company:true,grouped_items:children,paymentDate:'2027-01-02',checkTotals:{mainHours:80,overtimeHours:4,mainLabor:1200,overtimeLabor:90,totalLabor:1290,employeeTaxNum:200,rentNum:40,netPay:1050}}
  const payload=payrollPrintPayload(group,week)
  assert.equal(payload.employee_id,'a')
  for(const [parent,component] of [['gross_pay','total_labor'],['employee_tax','employee_tax'],['rent','rent'],['net_pay','net_pay']]) assert.equal(payload[parent],payload.payments.reduce((sum,item)=>sum+item[component],0))
  assert.throws(()=>payrollPrintPayload(group,week,group.paymentDate,1051),/combined employee payments/)
})

test('PA overrides freeze the same signed adjustment on both records, the preview and YTD without changing taxes',()=>{
  const source=row()
  source.checkTotals.taxMeta={jurisdiction:'PA',isReady:true}
  source.checkTotals.taxSnapshot={version:1,jurisdiction:'PA',netPay:525,grossPay:645,totalEmployeeTaxes:100,reimbursements:0}
  source.checkTotals.ytdNetPay=1525.35
  const before=structuredClone(source)
  for (const [amount,adjustment,ytd] of [['526.07',1.07,1526.42],['499.98',-25.02,1500.33]]) {
    const edited=payrollPrintPayload(source,week,source.paymentDate,amount)
    assert.equal(edited.net_pay,Number(amount))
    assert.equal(edited.payments[0].net_pay,Number(amount))
    assert.deepEqual(edited.tax_snapshot,{...before.checkTotals.taxSnapshot,netPay:Number(amount),netAdjustment:adjustment})
    assert.deepEqual(edited.payments[0].tax_snapshot,edited.tax_snapshot)
    const displayed=edited.display.row.checkTotals
    assert.deepEqual(displayed.taxSnapshot,edited.tax_snapshot)
    assert.equal(displayed.netPay,Number(amount))
    assert.equal(displayed.ytdNetPay,ytd)
    assert.deepEqual(payrollAmountTotals(displayed,525),before.checkTotals)
  }
  assert.deepEqual(source,before)
  for(const bad of [NaN,-1,12.345,Infinity]) assert.throws(()=>payrollPrintPayload(source,week,source.paymentDate,bad),/valid check amount/)
  for(const locked of [{recordedCheck:{}},{printRequest:{payload:{}}}]) {
    assert.throws(()=>payrollPrintPayload({...source,...locked},week,source.paymentDate,527),/cannot change/)
  }
  const payload=payrollPrintPayload(source,week)
  assert.deepEqual(payload.tax_snapshot,before.checkTotals.taxSnapshot)
  source.checkTotals.taxSnapshot.netPay=999
  assert.equal(payload.tax_snapshot.netPay,525)
  assert.equal(payload.payments[0].tax_snapshot.netPay,525)
  assert.throws(()=>payrollPrintPayload(source,week,source.paymentDate,526),/match calculated net pay/)
})

test('server pending recovery preserves a durable Printed choice even when the new window has no session journal',async t=>{
  const descriptor=Object.getOwnPropertyDescriptor(globalThis,'localStorage')
  const local=store();Object.defineProperty(globalThis,'localStorage',{value:local,configurable:true})
  t.after(()=>{if(descriptor) Object.defineProperty(globalThis,'localStorage',descriptor);else delete globalThis.localStorage})
  const reservation={request_id:'pending-print-choice',kind:'payroll',check_number:99001,status:'printing',payload:payrollPrintPayload(row(),week),receipt:null}
  local.setItem(`farmplast.check-print-outcome.v1.${reservation.request_id}`,'printed')
  const prepared=await preparePayrollReservations(database([reservation]),week,[row()],{storage:store()})
  assert.equal(prepared.rows[0].printRequest.outcome,'printed')
  assert.equal(prepared.rows[0].print_check_number,99001)
})

test('separate preview session journals reserve separate numbers before staging',async()=>{
  const client=database()
  const first=await preparePayrollReservations(client,week,[row()],{storage:store()})
  const second=await preparePayrollReservations(client,week,[row()],{storage:store()})
  assert.notEqual(first.rows[0].printRequest.requestId,second.rows[0].printRequest.requestId)
  assert.notEqual(first.rows[0].print_check_number,second.rows[0].print_check_number)
  assert.equal(second.otherPending.length,1)
})

test('partial reservation failure retains both known and unknown requests so controlled close can release every unprinted number',async()=>{
  const client=database([],true)
  let failure
  try {await preparePayrollReservations(client,week,[row('a'),row('b')],{storage:store()})} catch(error) {failure=error}
  assert.match(failure.message,/Lost reserve response/)
  assert.equal(failure.preparedRows.length,2)
  assert.ok(failure.preparedRows.every(item=>item.printRequest?.requestId))
  await cancelUnprintedPayrollReservations(client,failure.preparedRows,failure.journal,week)
  assert.deepEqual(client.rows.map(item=>item.status),['canceled','canceled'])
  assert.equal(client.calls.filter(item=>item.name==='reserve_check_number').length,3,'Unknown second response must retry its original UUID before release')
})
