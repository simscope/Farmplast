import assert from 'node:assert/strict'
import {readFile,readdir} from 'node:fs/promises'
import test from 'node:test'
import {originalPrintFixture,stageV2,claim,originalState} from './fixtures/checkOriginalDb.mjs'
import {asAdmin,otherAdmin,worker,employee,employee2,employee3,reserve,confirm,cancel,payroll} from './fixtures/checkPrintDb.mjs'

const migrations = new URL('../../supabase/migrations/',import.meta.url)
const files = await readdir(migrations)
const migration = suffix => readFile(new URL(files.find(name=>name.endsWith(suffix)),migrations),'utf8')

test('new-check preview uses the latest active original, by print time, including every company member', async t=>{
  const {db} = await originalPrintFixture()
  t.after(()=>db.close())
  await db.exec('reset role')
  await db.exec(await migration('_payroll_check_reissue.sql'))
  await db.exec(await migration('_last_payroll_checks_preview.sql'))
  await asAdmin(db)
  const history = async (...ids)=>(await db.query('select * from public.get_last_payroll_checks($1::uuid[])',[ids])).rows
  const prepare = async data=>{
    const draft=await reserve(db,crypto.randomUUID(),'payroll')
    const staged=await stageV2(db,draft.request_id,data)
    assert.equal((await claim(db,draft.request_id)).granted,true)
    return staged
  }

  // The legacy fixture also has a newer draft and a void check.
  const legacy=await history(employee,employee2,employee3)
  assert.equal(legacy.length,1)
  assert.equal(legacy[0].check_number,12768)
  assert.equal(legacy[0].time_source,'recorded')
  assert.deepEqual(await history(),[])
  const group = payroll([employee,employee2])
  group.display.row={grouped_company:true,grouped_items:group.payments.map(p=>({employee:{id:p.employee_id}})),
    paymentDate:group.pay_date,checkTotals:{netPay:group.net_pay}}
  const staged = await prepare(group)
  assert.deepEqual(await history(employee2),[],'Unconfirmed original is never history')
  await confirm(db,staged.request_id)
  const before=await originalState(db)
  await asAdmin(db,otherAdmin)
  const prior=await history(employee,employee2,employee3,employee)
  assert.equal(prior.length,2)
  assert.deepEqual(prior.map(row=>row.employee_id),[employee,employee2])
  for (const entry of prior) {
    assert.equal(entry.check_number,staged.check_number)
    assert.equal(entry.is_grouped,true)
    assert.equal(Number(entry.check_amount),1500)
    assert.equal(Number(entry.employee_amount),750)
    assert.equal(entry.time_source,'printed')
    assert.equal(entry.period_start.toISOString().slice(0,10),group.pay_period_start)
    assert.equal(entry.period_end.toISOString().slice(0,10),group.pay_period_end)
    assert.equal(entry.printed_at.getTime(),before.reservations.find(r=>r.request_id===staged.request_id).original_print_claimed_at.getTime())
  }
  assert.deepEqual(await history(employee2),[prior[1]])
  assert.deepEqual(await originalState(db),before,'Lookup must not change payroll or consume numbers')
  const earlier={...payroll([employee2]),pay_period_start:'2026-11-09',pay_period_end:'2026-11-15',pay_date:'2026-11-19'}
  const attempt=await prepare(earlier)
  await cancel(db,attempt.request_id)
  assert.deepEqual(await history(employee2),[prior[1]])
  const backdated=await prepare(earlier)
  await confirm(db,backdated.request_id)
  assert.equal((await history(employee2))[0].check_number,backdated.check_number,'Order by actual print, not pay date')
  const replacement=(await db.query("select * from public.reissue_payroll_check($1,$2,'Paper jam')",[staged.request_id,crypto.randomUUID()])).rows[0]
  await claim(db,replacement.request_id)
  assert.equal((await history(employee))[0].check_number,staged.check_number)
  await confirm(db,replacement.request_id)
  assert.deepEqual((await history(employee,employee2)).map(row=>row.check_number),[replacement.check_number,replacement.check_number])
  await asAdmin(db,worker)
  await assert.rejects(history(employee),/administrator/i)
  await db.exec('reset role;set role anon')
  await assert.rejects(history(employee),/permission denied/i)
})
