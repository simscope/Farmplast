import test from 'node:test'
import assert from 'node:assert/strict'
import { restoreArchivedPayroll, loadArchivedPayrollRestoration } from '../src/utils/restoreArchivedPayroll.js'

const employeeId = 'employee-12746'
const check = {id:'check-12746',employee_id:employeeId,check_number:12746,pay_period_start:'2026-11-23',pay_period_end:'2026-11-29',created_at:'2026-12-05T15:00:00Z',printed_at:'2026-12-05T15:02:00Z',status:'printed',regular_hours:40,overtime_hours:10,regular_labor:680,overtime_labor:255,gross_pay:935,employee_tax:175,net_pay:760,rent:0,electric:0,water:0,clean:0,transport:0,tax_snapshot:null}
const payment = {id:'payment-own',employee_id:employeeId,period_start:check.pay_period_start,period_end:check.pay_period_end,created_at:'2026-12-05T15:01:00Z',paid_at:'2026-12-05T17:00:00Z',total_labor:935,employee_tax:175,net_pay:760,rent:0,electric:0,water:0,clean:0,transport:0}
function context() {
  return {check:structuredClone(check),check_id:check.id,employee_id:employeeId,period_start:check.pay_period_start,period_end:check.pay_period_end,pay_date:'2026-12-05',as_of:check.created_at,
    work_logs:Array.from({length:5},(_,index)=>({id:`day-${index}`,employee_id:employeeId,work_date:`2026-11-${23+index}`,time_in:'07:00:00',time_out:'19:00:00',lunch_hours:1,downtime_hours:1,reg_hours:index ? 9.99 : 9.98,created_at:'2026-11-30T12:00:00Z',updated_at:'2026-11-30T12:00:00Z',is_deleted:false})),payments:[structuredClone(payment)],checks:[structuredClone(check)]}
}
function assertBankPreserved(result, original) {
  const names={regular_hours:'mainHours',overtime_hours:'overtimeHours',regular_labor:'mainLabor',overtime_labor:'overtimeLabor',gross_pay:'totalLabor',employee_tax:'employeeTaxNum',net_pay:'netPay',rent:'rentNum',electric:'electricNum',water:'waterNum',clean:'cleanNum',transport:'transportNum'}
  for(const [saved,shown] of Object.entries(names)) assert.equal(result.totals[shown],original[saved],saved)
  assert.deepEqual(result.check,original)
}
function priorFor(own, {date='2026-11-28',created='2026-11-28T12:00:00Z',id='prior'}={}) {
  const p={...own,id,period_start:'2026-11-16',period_end:'2026-11-22',paid_at:`${date}T17:00:00Z`,created_at:created,total_labor:800,employee_tax:150,net_pay:650}
  const c={...check,id:`check-${id}`,check_number:12740,pay_period_start:p.period_start,pay_period_end:p.period_end,gross_pay:800,employee_tax:150,net_pay:650,created_at:created,printed_at:`${date}T17:00:00Z`}
  return {p,c}
}

test('12746 restores 50 hours from stored quarter-hour clocks and preserves all original bank/earnings totals',()=>{
  const input=context();input.employee={hourly_rate:9999,default_lunch_hours:0,downtime_enabled:false}
  const before=structuredClone(input),result=restoreArchivedPayroll(input)
  assertBankPreserved(result,input.check)
  assert.equal(result.sections.time.source,'reconstructed');assert.equal(result.sections.time.method,'stored-clock-quarter-hours')
  assert.deepEqual(result.rows.map(row=>row.reg_hours),[10,10,10,10,10,null,null])
  assert.equal(result.rows[0].lunch_hours,1);assert.equal(result.rows[0].downtime_hours,1)
  assert.deepEqual(input,before,'Pure restoration must not rewrite source records')
  assert.equal(result.sections.taxes.source,'recorded-total');assert.deepEqual(result.totals.employeeTaxes,[{key:'recordedEmployeeTaxes',label:'Employee tax as paid',amount:175}])
})

test('stored day hours take priority when they already reconcile with the saved weekly split',()=>{
  const input=context();input.work_logs.forEach(row=>{row.reg_hours=10;row.time_out='18:00:00'})
  const result=restoreArchivedPayroll(input)
  assert.equal(result.sections.time.method,'stored-hours');assert.equal(result.rows[0].reg_hours,10)
})

test('edited, deleted, duplicate and mismatched rows retain seven dated rows with unknown hours instead of invented totals',()=>{
  for(const issue of ['edited','deleted','duplicate','mismatch','wrong-weekly-split']) {
    const input=context()
    if(issue==='edited') input.work_logs[0].updated_at='2026-12-06T12:00:00Z'
    if(issue==='deleted') input.work_logs[0].is_deleted=true
    if(issue==='duplicate') input.work_logs.push({...input.work_logs[0],id:'duplicate'})
    if(issue==='mismatch') input.work_logs[0].time_out='18:00:00'
    if(issue==='wrong-weekly-split') {input.check.regular_hours=30;input.check.overtime_hours=20}
    const result=restoreArchivedPayroll(input)
    assert.equal(result.sections.time.source,'unavailable',issue);assert.equal(result.rows.length,7)
    assert.ok(result.rows.every(row=>row.reg_hours===null),issue)
    assertBankPreserved(result,input.check)
  }
})

test('missing stored lunch/downtime cannot be replaced by current employee defaults',()=>{
  const input=context();input.work_logs[0].lunch_hours=null;input.employee={default_lunch_hours:1}
  assert.equal(restoreArchivedPayroll(input).sections.time.source,'unavailable')
})

test('matching original PA snapshot restores exact work rows and tax lines without a current tax calculation',()=>{
  const input=context()
  input.check.tax_snapshot={version:1,jurisdiction:'PA',paymentDate:'2026-12-04',grossPay:935,totalEmployeeTaxes:175,netPay:760,reimbursements:0,mainHours:40,overtimeHours:10,mainLabor:680,overtimeLabor:255,deductions:{rent:0,electric:0,water:0,clean:0,transport:0,total:0},employeeTaxes:[{key:'a',label:'Original Federal',amount:100},{key:'b',label:'Original FICA',amount:75}],workRows:input.work_logs.map(row=>({...row,reg_hours:10}))}
  input.work_logs.forEach(row=>{row.updated_at='2027-01-01T00:00:00Z'})
  const result=restoreArchivedPayroll(input)
  assert.equal(result.sections.time.source,'snapshot');assert.equal(result.sections.taxes.source,'snapshot');assert.equal(result.paymentDate,'2026-12-04')
  assert.deepEqual(result.totals.employeeTaxes,input.check.tax_snapshot.employeeTaxes)
  assertBankPreserved(result,input.check)
})

function adjustedPaContext(netAdjustment, netPay) {
  const input=context()
  const snapshot={
    version:1,jurisdiction:'PA',paymentDate:input.pay_date,grossPay:935,totalEmployeeTaxes:175,
    netPay,netAdjustment,reimbursements:0.30,mainHours:40,overtimeHours:10,mainLabor:680,overtimeLabor:255,
    deductions:{rent:0,electric:0,water:0,clean:0,transport:0,total:0},
    employeeTaxes:[{key:'original',label:'Original tax',amount:175}],
    workRows:input.work_logs.map(row=>({...row,reg_hours:10})),
  }
  for (const row of [input.check,input.checks[0],input.payments[0]]) {
    row.tax_snapshot=structuredClone(snapshot)
    row.net_pay=netPay
  }
  return input
}

test('PA archive preserves signed net adjustments separately from reimbursements, taxes and gross pay',()=>{
  for (const [adjustment, net] of [[0.29,760.59],[-23.17,737.13]]) {
    const input=adjustedPaContext(adjustment,net)
    const result=restoreArchivedPayroll(input)
    assertBankPreserved(result,input.check)
    assert.equal(result.sections.taxes.source,'snapshot')
    assert.equal(result.sections.time.source,'snapshot')
    assert.equal(result.totals.taxSnapshot.netAdjustment,adjustment)
    assert.equal(result.totals.taxSnapshot.reimbursements,0.30)
    assert.deepEqual(result.totals.employeeTaxes,input.check.tax_snapshot.employeeTaxes)
    assert.equal(result.totals.ytdNetPay,net)
    assert.notEqual(result.totals.taxSnapshot,input.check.tax_snapshot)
  }
})

test('PA archive rejects malformed, fractional-cent and unbalanced adjustments without changing the saved amount',()=>{
  for (const adjustment of [0,0.291,0.28,0.30,'0.29',null,true,{},Number.NaN]) {
    const input=adjustedPaContext(adjustment,adjustment===0 ? 760.30 : 760.59)
    const result=restoreArchivedPayroll(input)
    assertBankPreserved(result,input.check)
    assert.equal(result.sections.taxes.source,'recorded-total')
    assert.equal(result.totals.taxSnapshot,undefined)
  }
})

test('corrupt PA tax amounts do not create a balancing tax line or change saved withholding',()=>{
  const input=context()
  input.check.tax_snapshot={version:1,jurisdiction:'PA',paymentDate:'2026-12-04',grossPay:935,totalEmployeeTaxes:175,netPay:760,reimbursements:0,mainHours:40,overtimeHours:10,mainLabor:680,overtimeLabor:255,deductions:{rent:0,electric:0,water:0,clean:0,transport:0,total:0},employeeTaxes:[{label:'Bad line',amount:174}],workRows:[]}
  const result=restoreArchivedPayroll(input)
  assert.equal(result.sections.taxes.source,'recorded-total');assert.equal(result.totals.employeeTaxes.length,1);assert.equal(result.totals.employeeTaxNum,175)
  assert.equal(result.paymentDate,'2026-12-05');assert.equal(result.totals.taxMeta.jurisdiction,'PA','Rejecting itemization must not change the saved PA money format')
})

test('YTD uses exact own payment once, New York payment year, ignores future pay dates, and marks reconstruction',()=>{
  const input=context(),prior=priorFor(payment)
  input.payments.push(prior.p);input.checks.push(prior.c)
  const future=priorFor(payment,{date:'2026-12-08',created:'2026-12-01T12:00:00Z',id:'future'})
  future.p.period_start='2026-12-01';future.c.pay_period_start='2026-12-01'
  input.payments.push(future.p);input.checks.push(future.c)
  const result=restoreArchivedPayroll(input)
  assert.equal(result.sections.ytd.source,'ledger-reconstruction');assert.equal(result.totals.ytdGrossPay,1735);assert.equal(result.totals.ytdEmployeeTaxes,325);assert.equal(result.totals.ytdNetPay,1410)
  assert.ok(result.warnings.some(message=>message.includes('recorded after')))
})

test('earlier-dated payments created or changed after the check make YTD unavailable instead of silently dropping a contribution',()=>{
  for(const issue of ['created-later','changed-later']) {
    const input=context(),prior=priorFor(payment)
    if(issue==='created-later') prior.p.created_at='2026-12-06T12:00:00Z'
    else prior.p.updated_at='2026-12-06T12:00:00Z'
    input.payments.push(prior.p);input.checks.push(prior.c)
    const result=restoreArchivedPayroll(input)
    assert.equal(result.sections.ytd.source,'unavailable',issue)
    assert.equal(result.totals.ytdNetPay,undefined,issue)
    assert.match(result.sections.ytd.reason,/incomplete year-to-date/)
  }
})

test('earlier issued checks missing from the selected ledger or moved to another pay year cannot yield a partial YTD',()=>{
  for(const issue of ['missing-payment','moved-year']) {
    const input=context(),prior=priorFor(payment)
    input.checks.push(prior.c)
    if(issue==='moved-year') {prior.p.paid_at='2027-01-02T17:00:00Z';input.payments.push(prior.p)}
    const result=restoreArchivedPayroll(input)
    assert.equal(result.sections.ytd.source,'unavailable',issue)
    assert.equal(result.totals.ytdEmployeeTaxes,undefined,issue)
    assert.match(result.sections.ytd.reason,/chronology is incomplete/)
  }
})

test('financially rejected PA snapshot dates cannot replace the archive payment date or select the wrong YTD year',()=>{
  const input=context()
  input.archive_pay_date='2026-12-05';input.pay_date='2027-01-02';input.snapshot_pay_date='2027-01-02'
  input.check.tax_snapshot={version:1,jurisdiction:'PA',paymentDate:'2027-01-02',grossPay:999,totalEmployeeTaxes:175,netPay:760}
  const otherYear=priorFor(payment,{date:'2027-01-01',created:'2026-12-01T12:00:00Z',id:'other-year'})
  input.payments.push(otherYear.p);input.checks.push(otherYear.c)
  const result=restoreArchivedPayroll(input)
  assert.equal(result.payDate,'2026-12-05')
  assert.equal(result.sections.taxes.source,'recorded-total')
  assert.equal(result.totals.ytdGrossPay,935)
  assert.equal(result.totals.ytdNetPay,760)
})

test('YTD resets by payment year even when the work period is in December',()=>{
  const input=context();input.pay_date='2027-01-02';input.payments[0].paid_at='2027-01-02T17:00:00Z'
  const prior=priorFor(payment);input.payments.push(prior.p);input.checks.push(prior.c)
  const result=restoreArchivedPayroll(input)
  assert.equal(result.totals.ytdGrossPay,935);assert.equal(result.totals.ytdEmployeeTaxes,175);assert.equal(result.totals.ytdNetPay,760)
})

test('YTD date boundary uses New York dates instead of UTC dates',()=>{
  const input=context();input.pay_date='2026-12-31';input.payments[0].paid_at='2027-01-01T02:00:00Z'
  const result=restoreArchivedPayroll(input)
  assert.equal(result.sections.ytd.source,'ledger-reconstruction');assert.equal(result.totals.ytdNetPay,760)
})

test('YTD remains unknown for overwritten own money, duplicate payments and reissued/conflicting printed periods',()=>{
  for(const issue of ['own-money','duplicate-payment','reissue','voided-prior']) {
    const input=context(),prior=priorFor(payment)
    input.payments.push(prior.p);input.checks.push(prior.c)
    if(issue==='own-money') input.payments[0].net_pay=761
    if(issue==='duplicate-payment') input.payments.push({...prior.p,id:'duplicate'})
    if(issue==='reissue') input.checks.push({...input.checks[0],id:'later-check',check_number:12747,created_at:'2026-12-06T00:00:00Z'})
    if(issue==='voided-prior') {input.checks[1].status='void';input.checks[1].voided_at='2026-12-05T20:00:00Z'}
    const result=restoreArchivedPayroll(input)
    assert.equal(result.sections.ytd.source,'unavailable',issue);assert.equal(result.totals.ytdNetPay,undefined,issue);assert.equal(result.totals.ytdEmployeeTaxes,undefined,issue)
  }
})

test('unissued legacy drafts and voids do not invalidate a real payment, but a confirmed voided check does',()=>{
  const input=context()
  for(const status of ['draft','void']) input.checks.push({...check,id:`unissued-${status}`,check_number:12700,status,printed_at:'2026-12-01T12:00:00Z',printed_confirmed_at:null,voided_at:status==='void' ? '2026-12-02T12:00:00Z' : null})
  const valid=restoreArchivedPayroll(input)
  assert.equal(valid.sections.ytd.source,'ledger-reconstruction');assert.equal(valid.totals.ytdNetPay,760)
  input.checks.find(item=>item.status==='void').printed_confirmed_at='2026-12-01T13:00:00Z'
  const ambiguous=restoreArchivedPayroll(input)
  assert.equal(ambiguous.sections.ytd.source,'unavailable');assert.equal(ambiguous.totals.ytdNetPay,undefined)
})

test('archival employee number comes only from a persisted assignment covering the entire check period before creation',()=>{
  const input=context()
  input.employee={employee_number:999,pay_type:'current-only'}
  assert.equal(restoreArchivedPayroll(input).historicalEmployee,null)
  input.historical_employee={employee_id:employeeId,employee_number:14,recorded_at:'2026-01-01T17:00:00Z',hire_date:'2026-01-01',termination_date:null,legacy_inactive:false}
  const result=restoreArchivedPayroll(input)
  assert.deepEqual(result.historicalEmployee,input.historical_employee)
  assert.notEqual(result.historicalEmployee,input.historical_employee)
  for(const change of [{recorded_at:'2026-12-06T17:00:00Z'},{employee_id:'other-employee'},{hire_date:'2026-11-24'},{termination_date:'2026-11-28'},{employee_number:null}]) {
    assert.equal(restoreArchivedPayroll({...input,historical_employee:{...input.historical_employee,...change}}).historicalEmployee,null)
  }
})

test('read wrapper only fetches the requested historical context and rejects a different check',async()=>{
  const calls=[],input=context()
  const client={async rpc(name,args){calls.push({name,args});return {data:input,error:null}}}
  const result=await loadArchivedPayrollRestoration(client,check.id)
  assert.equal(result.checkId,check.id);assert.deepEqual(calls,[{name:'get_archived_check_reconstruction',args:{p_check_id:check.id}}])
  await assert.rejects(loadArchivedPayrollRestoration(client,'another'),/different check/)
})
