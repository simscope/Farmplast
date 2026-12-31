import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import test from 'node:test'
import { originalPrintFixture, stageV2, claim } from './fixtures/checkOriginalDb.mjs'
import { asAdmin, employee, employee2, reserve, confirm, reservation, payroll, paSnapshot, financialSnapshot, row } from './fixtures/checkPrintDb.mjs'

const reissueSql = await readFile(new URL('../../supabase/migrations/20261226005134_payroll_check_reissue.sql', import.meta.url), 'utf8')

function adjustedPayload(id, adjustment) {
  const data = payroll([id])
  const netPay = (75000 + 325 + Math.round(adjustment * 100)) / 100
  const snapshot = { ...paSnapshot(), reimbursements:3.25, netAdjustment:adjustment, netPay }
  data.tax_snapshot = structuredClone(snapshot)
  data.payments[0].tax_snapshot = structuredClone(snapshot)
  data.net_pay = data.payments[0].net_pay = netPay
  data.display = { row:{ employee:{ id }, paymentDate:data.pay_date,
    checkTotals:{ netPay, taxSnapshot:snapshot, netAdjustment:adjustment } } }
  return data
}

test('PA signed adjustments survive staging, posting and reissue without changing taxes or paying twice',async t=>{
  const {db} = await originalPrintFixture()
  t.after(()=>db.close())
  await db.exec('reset role')
  await db.exec(reissueSql)
  await asAdmin(db)
  for (const [id, amount] of [[employee, 24.07], [employee2, -42.18]]) {
    const draft = await reserve(db, crypto.randomUUID(), 'payroll')
    const data = adjustedPayload(id, amount)
    const before = await financialSnapshot(db)
    const staged = await stageV2(db, draft.request_id, data)
    assert.equal(staged.status, 'printing')
    assert.deepEqual(staged.payload.tax_snapshot, data.tax_snapshot)
    assert.deepEqual(await financialSnapshot(db), before)
    assert.ok((await claim(db,draft.request_id)).granted)
    const saved = await confirm(db,draft.request_id)
    assert.deepEqual(await confirm(db,draft.request_id), saved)
    for (const record of [saved.check, saved.payments[0]]) {
      assert.equal(record.net_pay, data.net_pay)
      assert.equal(record.employee_tax, 200)
      assert.deepEqual(record.tax_snapshot, data.tax_snapshot)
    }
    const posted = await financialSnapshot(db)
    assert.equal(posted.payments.length, before.payments.length+1)
    assert.equal(Number(posted.employees.find(e=>e.id===id).last_payment_amount), data.net_pay)
    await assert.rejects(db.query("update employee_payments set tax_snapshot=tax_snapshot-'netAdjustment' where id=$1",[saved.payments[0].id]), /period belongs to a reserved or confirmed print/i)
    await assert.rejects(db.query("update payroll_checks set tax_snapshot=tax_snapshot-'netAdjustment' where id=$1",[saved.check.id]), /period belongs to a reserved or confirmed print/i)
    const next = await row(db.query('select * from public.reissue_payroll_check($1,$2,$3)', [draft.request_id,crypto.randomUUID(),'Paper jam']))
    assert.notEqual(next.check_number, draft.check_number)
    assert.deepEqual(next.payload, staged.payload)
    assert.ok((await claim(db,next.request_id)).granted)
    const reissued = await confirm(db,next.request_id)
    assert.equal(reissued.check.net_pay, data.net_pay)
    assert.deepEqual(reissued.check.tax_snapshot, data.tax_snapshot)
    assert.deepEqual(reissued.payments, saved.payments)
    assert.deepEqual((await financialSnapshot(db)).payments, posted.payments)
  }
})

test('PA adjustment is optional but must be signed cent precision and reconcile on both rows',async t=>{
  const {db} = await originalPrintFixture()
  t.after(()=>db.close())
  const {request_id} = await reserve(db,crypto.randomUUID(),'payroll')
  const before = await financialSnapshot(db)
  for (const onPayment of [false,true]) {
    for (const [value, error] of [
      ['23.11',/netAdjustment must be a number/], [null,/netAdjustment must be a number/],
      [0,/nonzero amount/], [23.111,/rounded to cents/], [23.12,/PA net pay does not equal/],
    ]) {
      const data = adjustedPayload(employee, 23.11)
      const snapshot = onPayment ? data.payments[0].tax_snapshot : data.tax_snapshot
      snapshot.netAdjustment = value
      await assert.rejects(stageV2(db,request_id,data),error)
    }
  }
  const broken = adjustedPayload(employee, 1)
  broken.payments[0].tax_snapshot.employeeTaxes[0].amount = 199
  await assert.rejects(stageV2(db,request_id,broken), /PA employee tax lines/)
  assert.equal((await reservation(db,request_id)).status, 'reserved')
  assert.deepEqual(await financialSnapshot(db), before)
  const old = payroll()
  old.tax_snapshot = old.payments[0].tax_snapshot = paSnapshot()
  const staged = await stageV2(db, request_id, old)
  assert.deepEqual(staged.payload.tax_snapshot, paSnapshot())
})
