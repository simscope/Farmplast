import assert from 'node:assert/strict'
import test from 'node:test'
import { admin,otherAdmin,worker,employee,employee2,employee3,historyRequest,fixture,asAdmin,row,reserve,stage,confirm,cancel,reservation,seq,legacy,manual,payroll,paSnapshot,financialSnapshot,snapshot,legacyDefinitions } from './fixtures/checkPrintDb.mjs'

test('opening reserves only a number; cancellation reuses only that number and canceled requests cannot revive', async () => {
  const db = await fixture()
  try {
    const before = await financialSnapshot(db)
    const opened = await reserve(db)
    assert.equal(opened.check_number, 12771)
    assert.equal(opened.status, 'reserved')
    assert.equal(opened.payload, null)
    assert.deepEqual(await reserve(db, opened.request_id), opened, 'Lost reserve reply returns the same reservation')
    assert.deepEqual(await financialSnapshot(db), before)
    await db.exec('reset role')
    const afterReserve = await seq(db)
    await asAdmin(db)
    const canceled = await cancel(db, opened.request_id)
    assert.equal(canceled.status, 'canceled')
    assert.deepEqual(await cancel(db, opened.request_id), canceled)
    assert.deepEqual(await reserve(db, opened.request_id), canceled, 'A canceled UUID never acquires another number')
    await assert.rejects(stage(db, opened.request_id, manual()), /canceled/)
    await assert.rejects(confirm(db, opened.request_id), /canceled/)
    const next = await reserve(db, crypto.randomUUID(), 'payroll')
    assert.equal(next.check_number, opened.check_number, 'The free pool works across check kinds')
    assert.deepEqual(await financialSnapshot(db), before)
    await db.exec('reset role')
    assert.deepEqual(await seq(db), afterReserve, 'Reusing a canceled number does not move or rewind the sequence')
    assert.equal((await row(db.query('select count(*)::int n from farmplast_check_print_private.free_numbers'))).n, 0)
  } finally { await db.close() }
})

test('manual staging freezes the print and confirmation posts exactly once; VOID never releases an issued number', async () => {
  const db = await fixture()
  try {
    const opened = await reserve(db)
    const before = await financialSnapshot(db)
    const printing = await stage(db, opened.request_id, { ...manual(), payee: '  Synthetic vendor  ', memo: ' Synthetic memo ' })
    assert.equal(printing.status, 'printing')
    assert.equal(printing.payload.payee, 'Synthetic vendor')
    assert.deepEqual(await stage(db, opened.request_id, manual()), printing)
    assert.deepEqual(await financialSnapshot(db), before, 'Staging creates no issued manual check')
    await assert.rejects(stage(db, opened.request_id, { ...manual(), amount_cents: 123457 }), /frozen/)
    const receipt = await confirm(db, opened.request_id)
    assert.equal(receipt.kind, 'manual')
    assert.equal(receipt.check.check_number, opened.check_number)
    assert.equal(receipt.check.request_id, opened.request_id)
    assert.equal(receipt.check.amount_cents, 123456)
    assert.deepEqual(receipt.payments, [])
    const repeated = await Promise.all(Array.from({ length: 5 }, () => confirm(db, opened.request_id)))
    repeated.forEach(reply => assert.deepEqual(reply, receipt))
    assert.deepEqual((await stage(db, opened.request_id, manual())).receipt, receipt)
    assert.equal((await reservation(db, opened.request_id)).status, 'confirmed')
    await assert.rejects(cancel(db, opened.request_id), /confirmed check/)
    await db.query('select * from void_manual_check($1,$2)', [receipt.check.id, 'Created in error'])
    const next = await reserve(db)
    assert.equal(next.check_number, opened.check_number + 1)
    assert.equal((await row(db.query('select count(*)::int n from manual_checks'))).n, 2)
    assert.deepEqual((await confirm(db, opened.request_id)), receipt, 'The original receipt remains stable after VOID')
  } finally { await db.close() }
})

test('canceling the native print result releases a staged number and payroll claims without posting money', async () => {
  const db = await fixture()
  try {
    const opened = await reserve(db, crypto.randomUUID(), 'payroll')
    await db.exec('reset role')
    const before = await snapshot(db)
    await asAdmin(db)
    await stage(db, opened.request_id, payroll())
    await db.exec('reset role')
    assert.equal((await row(db.query('select count(*)::int n from farmplast_check_print_private.payroll_claims'))).n, 1)
    assert.deepEqual(await snapshot(db), before, 'The validation subtransaction leaves no check/payment/metadata/sequence changes')
    await asAdmin(db)
    await cancel(db, opened.request_id)
    const next = await reserve(db, crypto.randomUUID(), 'payroll')
    assert.equal(next.check_number, opened.check_number)
    assert.equal((await stage(db, next.request_id, payroll())).status, 'printing')
    await db.exec('reset role')
    assert.deepEqual(await snapshot(db), before)
    assert.equal((await row(db.query('select count(*)::int n from farmplast_check_print_private.payroll_claims'))).n, 1)
  } finally { await db.close() }
})

test('company payroll confirms one frozen number and all component payments atomically with the New York pay date', async () => {
  const db = await fixture()
  try {
    const opened = await reserve(db, crypto.randomUUID(), 'payroll')
    const before = await financialSnapshot(db)
    const payload = payroll([employee, employee2])
    const printing = await stage(db, opened.request_id, payload)
    assert.deepEqual(await financialSnapshot(db), before)
    assert.deepEqual(await stage(db, opened.request_id, payload), printing)
    const receipt = await confirm(db, opened.request_id)
    assert.equal(receipt.kind, 'payroll')
    assert.equal(receipt.check.check_number, opened.check_number)
    assert.equal(receipt.check.status, 'printed')
    assert.ok(receipt.check.printed_confirmed_at)
    assert.equal(Number(receipt.check.net_pay), 1500)
    assert.equal(receipt.payments.length, 2)
    assert.deepEqual(await confirm(db, opened.request_id), receipt)
    assert.equal((await row(db.query('select count(*)::int n from payroll_checks'))).n, before.checks.length + 1)
    assert.equal((await row(db.query('select count(*)::int n from employee_payments'))).n, before.payments.length + 2)
    const employees = (await db.query('select id,last_payment_date::text,last_payment_amount,last_check_number from employees where id=any($1) order by id', [[employee, employee2]])).rows
    employees.forEach(saved => {
      assert.equal(saved.last_payment_date, '2026-12-05')
      assert.equal(Number(saved.last_payment_amount), 750)
      assert.equal(saved.last_check_number, opened.check_number)
    })
    const dates = (await db.query("select (paid_at at time zone 'America/New_York')::date::text as paid_day from employee_payments where id=any($1)", [receipt.payments.map(p => p.id)])).rows
    assert.deepEqual(dates.map(p => p.paid_day), ['2026-12-05', '2026-12-05'])
    await db.exec('reset role')
    assert.equal(Number((await seq(db)).last_value), opened.check_number, 'Stage/confirm must use the explicit reserved number')
    assert.equal((await row(db.query('select count(*)::int n from farmplast_check_print_private.payroll_claims'))).n, 2, 'Confirmed claims remain as stale-preview tombstones')
  } finally { await db.close() }
})

test('overlapping print windows and cached legacy drafts cannot post the same employee period', async () => {
  const db = await fixture()
  try {
    const stale = await legacy(db, employee, '2026-11-23', '2026-11-29')
    const staleSecond = await legacy(db, employee2, '2026-11-23', '2026-11-29')
    const first = await reserve(db, crypto.randomUUID(), 'payroll')
    const second = await reserve(db, crypto.randomUUID(), 'payroll')
    await stage(db, first.request_id, payroll([employee, employee2]))
    await assert.rejects(stage(db, second.request_id, payroll([employee2])), /Another print session/)
    assert.equal((await reservation(db, second.request_id)).status, 'reserved')
    await assert.rejects(db.query('select * from mark_payroll_check_printed($1)', [stale.id]), /reserved or confirmed/)
    await assert.rejects(legacy(db, employee2, '2026-11-23', '2026-11-29'), /reserved or confirmed/)
    await assert.rejects(db.query('insert into employee_payments(employee_id,period_start,period_end) values($1,$2,$3)', [employee2, '2026-11-23', '2026-11-29']), /reserved or confirmed/)
    await cancel(db, first.request_id)
    await stage(db, second.request_id, payroll([employee2]))
    await confirm(db, second.request_id)
    await assert.rejects(db.query('select * from mark_payroll_check_printed($1)', [staleSecond.id]), /reserved or confirmed/)
    await assert.rejects(legacy(db, employee2, '2026-11-23', '2026-11-29'), /reserved or confirmed/)
    const third = await reserve(db, crypto.randomUUID(), 'payroll')
    await assert.rejects(stage(db, third.request_id, payroll([employee2])), /already has a saved payment/)
    assert.equal((await legacy(db, employee3)).status, 'draft', 'Unrelated legacy entry points keep working')
    const oldPrinted = await row(db.query('select * from mark_payroll_check_printed($1)', [stale.id]))
    assert.equal(oldPrinted.status, 'printed', 'Canceling a reservation releases only its own claims')
  } finally { await db.close() }
})

test('real PA validation runs before printing, rolls back test rows, and saved PA amounts retain immutable history', async () => {
  const db = await fixture()
  try {
    const opened = await reserve(db, crypto.randomUUID(), 'payroll')
    await db.exec('reset role')
    const before = await snapshot(db)
    await asAdmin(db)
    const payload = payroll()
    payload.tax_snapshot = paSnapshot()
    payload.payments[0].tax_snapshot = paSnapshot()
    const invalid = structuredClone(payload)
    invalid.payments[0].tax_snapshot.paymentDate = '2026-12-04'
    await assert.rejects(stage(db, opened.request_id, invalid), /does not match the payment date/)
    assert.equal((await reservation(db, opened.request_id)).status, 'reserved')
    await db.exec('reset role')
    assert.equal((await row(db.query('select count(*)::int n from farmplast_check_print_private.payroll_claims'))).n, 0)
    assert.deepEqual(await snapshot(db), before)
    await asAdmin(db)
    assert.equal((await stage(db, opened.request_id, payload)).status, 'printing')
    await db.exec('reset role')
    assert.deepEqual(await snapshot(db), before)
    await asAdmin(db)
    const receipt = await confirm(db, opened.request_id)
    assert.deepEqual(receipt.check.tax_snapshot, payload.tax_snapshot)
    assert.deepEqual(receipt.payments[0].tax_snapshot, payload.payments[0].tax_snapshot)
    // The new claim guard also rejects direct financial writes. Inspect the
    // original PA guard separately after removing only our fixture tombstone.
    await db.exec('reset role')
    await db.query('delete from farmplast_check_print_private.payroll_claims where request_id=$1', [opened.request_id])
    await assert.rejects(db.query('update payroll_checks set net_pay=1 where id=$1', [receipt.check.id]), /immutable/)
    await assert.rejects(db.query('update employee_payments set tax_snapshot=null where id=$1', [receipt.payments[0].id]), /immutable/)
    assert.deepEqual(await confirm(db, opened.request_id), receipt)
  } finally { await db.close() }
})

test('failed finalization holds its frozen number and rolls back every financial write until explicit resolution', async () => {
  const db = await fixture()
  try {
    const opened = await reserve(db, crypto.randomUUID(), 'payroll')
    await stage(db, opened.request_id, payroll([employee, employee2]))
    await db.exec('reset role')
    await db.query('update employees set active=false where id=$1', [employee2])
    const before = await snapshot(db)
    await asAdmin(db)
    await assert.rejects(confirm(db, opened.request_id), /not available/)
    assert.equal((await reservation(db, opened.request_id)).status, 'printing')
    await db.exec('reset role')
    assert.deepEqual(await snapshot(db), before)
    assert.equal((await row(db.query('select count(*)::int n from farmplast_check_print_private.free_numbers'))).n, 0)
    await db.query('update employees set active=true where id=$1', [employee2])
    await asAdmin(db)
    // A failure after the check and first component write must roll back too.
    await db.exec('reset role')
    await db.exec(`create function fixture_reject_second_payment() returns trigger language plpgsql as $$begin if new.employee_id='${employee2}' then raise exception 'Synthetic payment write failure';end if;return new;end$$;
      create trigger fixture_reject_second_payment before insert on employee_payments for each row execute function fixture_reject_second_payment()`)
    const beforeFailure = await snapshot(db)
    await asAdmin(db)
    await assert.rejects(confirm(db, opened.request_id), /Synthetic payment write failure/)
    assert.equal((await reservation(db, opened.request_id)).status, 'printing')
    await db.exec('reset role')
    assert.deepEqual(await snapshot(db), beforeFailure)
    await db.exec('drop trigger fixture_reject_second_payment on employee_payments;drop function fixture_reject_second_payment()')
    await asAdmin(db)
    assert.equal((await confirm(db, opened.request_id)).payments.length, 2)
  } finally { await db.close() }
})

test('admin ownership/RLS, private schema and direct-write guards prevent impersonation or GUC bypass', async () => {
  const db = await fixture()
  try {
    const opened = await reserve(db)
    await assert.rejects(db.query('update check_print_reservations set status=$1 where request_id=$2', ['confirmed', opened.request_id]), /permission denied/)
    await assert.rejects(db.query('insert into check_print_reservations(request_id,kind,check_number) values($1,$2,$3)', [crypto.randomUUID(), 'manual', 1]), /permission denied/)
    await assert.rejects(db.query('select farmplast_check_print_private.require_admin()'), /permission denied/)
    await assert.rejects(db.query('select * from farmplast_check_print_private.free_numbers'), /permission denied/)
    await db.query("select set_config('farmplast.check_print_request',$1,false)", [opened.request_id])
    await assert.rejects(db.query('insert into payroll_checks(check_number,employee_id,pay_period_start,pay_period_end,status) values($1,$2,$3,$4,$5)', [opened.check_number, employee, '2026-01-01', '2026-01-07', 'draft']), /reserved or already confirmed/)
    await asAdmin(db, otherAdmin)
    assert.equal((await db.query('select * from check_print_reservations')).rows.length, 0)
    await assert.rejects(reserve(db, opened.request_id), /another print session/)
    await assert.rejects(stage(db, opened.request_id, manual()), /another user/)
    await assert.rejects(confirm(db, opened.request_id), /another user/)
    await assert.rejects(cancel(db, opened.request_id), /another user/)
    const own = await reserve(db)
    assert.equal((await db.query('select * from check_print_reservations')).rows.length, 1)
    assert.equal((await reservation(db, own.request_id)).created_by, otherAdmin)
    await asAdmin(db, worker)
    assert.equal((await db.query('select * from check_print_reservations')).rows.length, 0)
    await assert.rejects(reserve(db), /Administrator access/)
    await assert.rejects(cancel(db, own.request_id), /Administrator access/)
    await db.exec("set test.uid=''")
    await assert.rejects(reserve(db), /Administrator access/)
    for (const role of ['anon', 'service_role']) {
      await db.exec(`reset role;set role ${role}`)
      await assert.rejects(reserve(db), /permission denied/)
      await assert.rejects(db.query('select * from check_print_reservations'), /permission denied/)
    }
    await db.exec('reset role')
    const acl = await row(db.query("select has_table_privilege('authenticated','public.check_print_reservations','INSERT') writes,has_function_privilege('authenticated','public.confirm_check_printed(uuid)','EXECUTE') confirm,has_schema_privilege('authenticated','farmplast_check_print_private','USAGE') private,relrowsecurity rls from pg_class where oid='public.check_print_reservations'::regclass"))
    assert.deepEqual(acl, { writes: false, confirm: true, private: false, rls: true })
    await assert.rejects(db.query('delete from check_print_reservations where request_id=$1', [opened.request_id]), /history cannot be deleted/)
  } finally { await db.close() }
})

test('legacy allocator shares a monotonic sequence and cannot reuse canceled UUIDs or held cross-kind numbers', async () => {
  const db = await fixture()
  try {
    const held = await reserve(db)
    await cancel(db, held.request_id)
    const reopened = await reserve(db, crypto.randomUUID(), 'payroll')
    assert.equal(reopened.check_number, held.check_number)
    const legacyCheck = await legacy(db)
    assert.ok(legacyCheck.check_number > reopened.check_number)
    await assert.rejects(db.query('select * from issue_manual_check($1,$2,$3,$4,$5)', [held.request_id, 'Legacy vendor', '2026-12-05', 100, '']), /reserved check printing session/)
    await db.exec('reset role')
    await assert.rejects(db.query('insert into manual_checks(request_id,check_number,payee,pay_date,amount_cents,created_by) values($1,$2,$3,$4,$5,$6)', [crypto.randomUUID(), reopened.check_number, 'Vendor', '2026-12-05', 100, admin]), /reserved or already confirmed/)
    await assert.rejects(db.query('update payroll_checks set check_number=$1 where id=$2', [reopened.check_number, legacyCheck.id]), /reserved or already confirmed/)
    await assert.rejects(db.query('insert into manual_checks(request_id,check_number,payee,pay_date,amount_cents,created_by) values($1,$2,$3,$4,$5,$6)', [crypto.randomUUID(), legacyCheck.check_number, 'Vendor', '2026-12-05', 100, admin]), /already been issued/)
    assert.equal((await row(db.query('select count(*)::int n from payroll_checks where check_number in (12768,12769,12770)'))).n, 3)
  } finally { await db.close() }
})

test('payload validation rejects malformed or mismatched payroll before staging and accepts the full manual cents range', async () => {
  const db = await fixture()
  try {
    const opened = await reserve(db, crypto.randomUUID(), 'payroll')
    const invalid = [
      { ...payroll(), payments: [] },
      { ...payroll(), net_pay: 751 },
      { ...payroll(), payments: [...payroll().payments, ...payroll().payments] },
      { ...payroll(), pay_date: '2026-02-31' },
      { ...payroll(), regular_hours: -1 },
      { ...payroll(), gross_pay: '1000' },
      { ...payroll(), display: [] },
    ]
    for (const payload of invalid) await assert.rejects(stage(db, opened.request_id, payload))
    assert.equal((await reservation(db, opened.request_id)).status, 'reserved')
    await assert.rejects(confirm(db, opened.request_id), /Only a staged print/)
    await assert.rejects(reserve(db, historyRequest), /already belongs to an issued/)
    const check = await reserve(db)
    const maximum = { ...manual(), amount_cents: 99999999999 }
    assert.equal((await stage(db, check.request_id, maximum)).payload.amount_cents, maximum.amount_cents)
    assert.equal((await confirm(db, check.request_id)).check.amount_cents, maximum.amount_cents)
  } finally { await db.close() }
})
