import test from 'node:test'
import assert from 'node:assert/strict'
import { PostgrestClient } from '@supabase/postgrest-js'
import { hydrateSavedPayrollRows, revalidateRecordedPayrollRow, validateRecordedPayrollRow } from '../src/utils/savedPayrollChecks.js'

const week = { startText:'2026-11-23', endText:'2026-11-29' }
const employee = { id:'employee-nj', last_check_number:99999, plant_location:'NJ' }
const totals = { mainHours:40, overtimeHours:10, mainLabor:640, overtimeLabor:240, totalLabor:880,
  employeeTaxNum:160, rentNum:0, electricNum:0, waterNum:0, cleanNum:0, transportNum:0, netPay:720,
  employeeTaxes:[{ key:'federalIncomeTax', amount:83.64 }], rows:[{ work_date:'2026-11-23', time_in:'07:00' }] }
const row = overrides => ({ employee:{ ...employee }, paymentDate:'2026-12-05', checkTotals:structuredClone(totals), ...overrides })
const check = overrides => ({ id:'check-12761', employee_id:employee.id, check_number:12761,
  pay_period_start:week.startText, pay_period_end:week.endText, status:'printed', voided_at:null,
  regular_hours:40, overtime_hours:10, regular_labor:640, overtime_labor:240, gross_pay:880,
  employee_tax:160, rent:0, electric:0, water:0, clean:0, transport:0, net_pay:720,
  created_at:'2026-12-05T17:00:00Z', printed_at:'2026-12-05T18:00:00Z', tax_snapshot:null, ...overrides })
const payment = overrides => ({ id:'payment-1', employee_id:employee.id, period_start:week.startText, period_end:week.endText,
  total_labor:880, employee_tax:160, net_pay:720, rent:0, electric:0, water:0, clean:0, transport:0,
  paid_at:'2026-12-04T17:00:00Z', created_at:'2026-12-05T17:00:00Z', ...overrides })

function database(rows, { fail=false, filter=false } = {}) {
  const calls = []
  const client = new PostgrestClient('https://synthetic.invalid/rest/v1', { fetch:async(url, options) => {
    const parsed = new URL(url)
    calls.push({ url:parsed, method:options.method })
    assert.equal(options.method,'GET','Saved check recovery must never write or issue checks')
    if (fail) return new Response(JSON.stringify({ message:'Saved check lookup unavailable', code:'08006' }), { status:503, headers:{ 'content-type':'application/json' } })
    let result = rows
    if (filter) {
      const id = parsed.searchParams.get('id')
      if (id) result = result.filter(value => id === `eq.${value.id}`)
    }
    const offset = Number(parsed.searchParams.get('offset') || 0), limit = Number(parsed.searchParams.get('limit') || 1000)
    result = result.slice(offset, offset + limit)
    const single = new Headers(options.headers).get('accept')?.includes('vnd.pgrst.object')
    return new Response(JSON.stringify(single ? result[0] || null : result), { status:200, headers:{ 'content-type':'application/json' } })
  } })
  return { client, calls }
}

test('NJ saved check restores original number, amounts, hours and pay date despite changed wages', async () => {
  const current = row({ checkTotals:{ ...totals, mainHours:45, mainLabor:900, totalLabor:1140, employeeTaxNum:200, netPay:940 } })
  const original = structuredClone(current)
  const db = database([check()])
  const prior = [payment(), payment({ id:'prior', period_start:'2026-11-16', period_end:'2026-11-22', employee_tax:100, net_pay:600, paid_at:'2026-11-28T17:00:00Z' }),
    payment({ id:'other-year', period_start:'2025-11-23', period_end:'2025-11-29', employee_tax:2000, net_pay:10000, paid_at:'2025-12-05T17:00:00Z' })]
  const [saved] = await hydrateSavedPayrollRows(db.client, week, [current], prior)
  assert.equal(saved.print_check_number,12761)
  assert.equal(saved.recordedCheck.id,'check-12761')
  assert.equal(saved.paymentDate,'2026-12-04')
  assert.equal(saved.recordedPaymentDate,'2026-12-04')
  assert.equal(saved.checkTotals.mainHours,40)
  assert.equal(saved.checkTotals.overtimeHours,10)
  assert.equal(saved.checkTotals.totalLabor,880)
  assert.equal(saved.checkTotals.employeeTaxNum,160)
  assert.equal(saved.checkTotals.netPay,720)
  assert.equal(saved.checkTotals.ytdEmployeeTaxes,260)
  assert.equal(saved.checkTotals.ytdNetPay,1320)
  assert.deepEqual(saved.checkTotals.employeeTaxes,[{ key:'recordedEmployeeTaxes', label:'Employee taxes as originally paid', amount:160 }])
  assert.equal(saved.checkTotals.taxMeta.historicalBreakdownUnavailable,true)
  assert.equal(saved.checkTotals.taxMeta.historicalTimeRecordsUnavailable,true)
  assert.deepEqual(saved.checkTotals.rows,[])
  assert.deepEqual(current,original,'Hydration cannot mutate the live payroll calculation')
  assert.equal(validateRecordedPayrollRow(saved,week).check_number,12761)
  const query = db.calls[0].url.searchParams
  assert.equal(query.get('pay_period_start'),`eq.${week.startText}`)
  assert.equal(query.get('pay_period_end'),`eq.${week.endText}`)
  assert.equal(query.get('status'),'in.(printed,paid)')
  assert.equal(query.get('voided_at'),'is.null')
  assert.equal(query.get('employee_id'),'in.(employee-nj)')
})

test('unchanged original amounts retain the matching tax and time breakdown without changing the saved date', async () => {
  const current = row()
  const [saved] = await hydrateSavedPayrollRows(database([check()]).client,week,[current],[payment()])
  assert.deepEqual(saved.checkTotals.employeeTaxes,totals.employeeTaxes)
  assert.deepEqual(saved.checkTotals.rows,totals.rows)
  assert.notEqual(saved.checkTotals.taxMeta.historicalTimeRecordsUnavailable,true)
  assert.equal(saved.paymentDate,'2026-12-04')
  assert.equal(saved.netPay,720)
})

test('last employee number, other periods, draft checks and void checks cannot supply a saved number', async () => {
  const current = row()
  const db = database([check({ pay_period_start:'2026-11-16', pay_period_end:'2026-11-22' }),check({ status:'draft' }),check({ voided_at:'2026-12-06T01:00:00Z' }),check({ employee_id:'different-employee' })])
  const [unchanged] = await hydrateSavedPayrollRows(db.client,week,[current])
  assert.equal(unchanged,current)
  assert.equal(unchanged.print_check_number,undefined)
  assert.equal(unchanged.recordedCheck,undefined)
  assert.equal(unchanged.employee.last_check_number,99999)
})

test('latest valid printed or paid check for the exact period wins and mismatched payments cannot change its date', async () => {
  const newest = check({ id:'newest', check_number:12762, status:'paid', created_at:'2026-12-06T17:00:00Z', printed_at:'2026-12-06T18:00:00Z' })
  const db = database([check(),check({ id:'void-newer',check_number:12763,voided_at:'2026-12-07T17:00:00Z',created_at:'2026-12-07T17:00:00Z' }),newest])
  const [saved] = await hydrateSavedPayrollRows(db.client,week,[row()],[payment({ net_pay:999,paid_at:'2026-12-07T17:00:00Z' })])
  assert.equal(saved.recordedCheck.id,'newest')
  assert.equal(saved.print_check_number,12762)
  assert.equal(saved.paymentDate,'2026-12-06')
})

test('saved-check reads paginate beyond the API cap and propagate lookup failures without returning a new draft', async () => {
  const rows = Array.from({ length:1003 },(_,index) => check({ id:`old-${index}`,check_number:11000 + index,created_at:'2026-12-01T17:00:00Z' }))
  rows[1002] = check({ id:'latest-on-third-page',check_number:12761,created_at:'2026-12-05T17:00:00Z' })
  const db = database(rows)
  const [saved] = await hydrateSavedPayrollRows(db.client,week,[row()])
  assert.equal(saved.recordedCheck.id,'latest-on-third-page')
  assert.deepEqual(db.calls.map(call => call.url.searchParams.get('offset')),['0','500','1000'])
  assert.ok(db.calls.every(call => call.url.searchParams.get('limit') === '500'))
  await assert.rejects(hydrateSavedPayrollRows(database([], { fail:true }).client,week,[row()]),error => error.code === '08006')
})

test('recorded PA recovery requires its original totals and tax snapshot instead of choosing another issued check', async () => {
  const snapshot = { version:1,jurisdiction:'PA',netPay:720,employeeTaxes:[{key:'paIncomeTax',amount:27.02}] }
  const paRow = row({ employee:{ id:employee.id,plant_location:'PA' },checkTotals:{ ...totals,taxSnapshot:snapshot,taxMeta:{jurisdiction:'PA',recorded:true,paymentDate:'2026-12-04',isReady:true} } })
  const originalCheck = check({ tax_snapshot:snapshot })
  const [saved] = await hydrateSavedPayrollRows(database([check({ id:'other-snapshot',check_number:12762,tax_snapshot:{...snapshot,netPay:721} }),originalCheck]).client,week,[paRow],[payment()])
  assert.equal(saved.print_check_number,12761)
  assert.deepEqual(saved.checkTotals.taxSnapshot,snapshot)
  assert.deepEqual(saved.checkTotals.employeeTaxes,totals.employeeTaxes)
  assert.equal(saved.paymentDate,'2026-12-04')
  await assert.rejects(hydrateSavedPayrollRows(database([check({ tax_snapshot:{...snapshot,netPay:721} })]).client,week,[paRow]),/saved check does not match/)
  await assert.rejects(hydrateSavedPayrollRows(database([]).client,week,[paRow]),/saved check does not match/)
})

test('grouped company recovery requires the entire combined payroll and preserves one common component pay date', async () => {
  const a = row({ checkTotals:{ ...totals, mainHours:20,overtimeHours:5,mainLabor:320,overtimeLabor:120,totalLabor:440,employeeTaxNum:80,netPay:360 } })
  const b = row({ employee:{id:'employee-second'},checkTotals:structuredClone(a.checkTotals) })
  const group = row({ employee:{id:'company-demo'},grouped_company:true,grouped_items:[a,b] })
  const records = [payment({total_labor:440,employee_tax:80,net_pay:360}),payment({employee_id:'employee-second',total_labor:440,employee_tax:80,net_pay:360})]
  const db = database([check()])
  const [saved] = await hydrateSavedPayrollRows(db.client,week,[group],records)
  assert.equal(saved.print_check_number,12761)
  assert.equal(saved.paymentDate,'2026-12-04')
  assert.ok(saved.grouped_items.every(source => source.paymentDate === '2026-12-04'))
  assert.equal(validateRecordedPayrollRow(saved,week).employee_id,employee.id)
  assert.equal(db.calls[0].url.searchParams.get('employee_id'),'in.(employee-nj)')
  await assert.rejects(hydrateSavedPayrollRows(database([check({ net_pay:360,gross_pay:440,employee_tax:80,regular_hours:20,overtime_hours:5,regular_labor:320,overtime_labor:120 })]).client,week,[group],records),/saved check does not match/)
  const [fallback] = await hydrateSavedPayrollRows(database([check()]).client,week,[group],[records[0],{...records[1],paid_at:'2026-12-03T17:00:00Z'}])
  assert.equal(fallback.paymentDate,'2026-12-05','Inconsistent component dates cannot become the company check date')
})

test('legacy PA recorded aggregates recover a check with its saved earnings split without inventing a tax breakdown', async () => {
  const legacy = row({ employee:{ id:employee.id,plant_location:'PA' }, checkTotals:{ ...totals,
    mainHours:0,overtimeHours:0,mainLabor:880,overtimeLabor:0,taxSnapshot:null,
    employeeTaxes:[{ key:'recordedEmployeeTaxes',label:'Employee taxes as originally paid',amount:160 }],
    taxMeta:{ jurisdiction:'PA',recorded:true,isReady:true,paymentDate:'2026-12-04',historicalBreakdownUnavailable:true,historicalTimeRecordsUnavailable:true },
  } })
  const [saved] = await hydrateSavedPayrollRows(database([check()]).client,week,[legacy],[payment()])
  assert.equal(saved.print_check_number,12761)
  assert.equal(saved.paymentDate,'2026-12-04')
  assert.equal(saved.checkTotals.netPay,720)
  assert.equal(saved.checkTotals.mainHours,40)
  assert.equal(saved.checkTotals.overtimeHours,10)
  assert.equal(saved.checkTotals.mainLabor,640)
  assert.equal(saved.checkTotals.overtimeLabor,240)
  assert.equal(saved.checkTotals.taxSnapshot,null)
  assert.deepEqual(saved.checkTotals.employeeTaxes,legacy.checkTotals.employeeTaxes)
  assert.equal(saved.checkTotals.taxMeta.historicalBreakdownUnavailable,true)
  assert.equal(saved.checkTotals.taxMeta.historicalTimeRecordsUnavailable,true)
  assert.equal(validateRecordedPayrollRow(saved,week).check_number,12761)
  await assert.rejects(hydrateSavedPayrollRows(database([check({net_pay:721})]).client,week,[legacy],[payment()]),/saved check does not match/)
})

test('recorded row validation rejects edited amounts, period, date, number and source while fresh revalidation catches a void', async () => {
  const [saved] = await hydrateSavedPayrollRows(database([check()]).client,week,[row()],[payment()])
  const db = database([check()], { filter:true })
  assert.equal((await revalidateRecordedPayrollRow(db.client,week,saved)).check_number,12761)
  assert.equal(db.calls[0].url.searchParams.get('id'),'eq.check-12761')
  for (const change of [
    value => { value.checkTotals.netPay = 999 },
    value => { value.paymentDate = '2026-12-07' },
    value => { value.print_check_number = 12762 },
    value => { value.employee.id = 'another-employee' },
  ]) {
    const edited = structuredClone(saved); change(edited)
    assert.throws(() => validateRecordedPayrollRow(edited,week),/saved check does not match/)
  }
  assert.throws(() => validateRecordedPayrollRow(saved,{startText:'2026-11-16',endText:'2026-11-22'}),/saved check does not match/)
  await assert.rejects(revalidateRecordedPayrollRow(database([check({ voided_at:'2026-12-06T01:00:00Z' })]).client,week,saved),/saved check does not match/)
  await assert.rejects(revalidateRecordedPayrollRow(database([check({ check_number:12762 })]).client,week,saved),/saved check does not match/)
  await assert.rejects(revalidateRecordedPayrollRow(database([]).client,week,saved),/saved check does not match/)
})
