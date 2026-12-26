import assert from 'node:assert/strict'
import { readFile, readdir } from 'node:fs/promises'
import test from 'node:test'
import { standbyWriteGuardSql } from '../../backup/monthly-payroll.mjs'
import { originalPrintFixture, originalState, stageV2, claim } from './fixtures/checkOriginalDb.mjs'
import {
  admin, otherAdmin, worker, employee, employee2, employee3, asAdmin, row, reserve, confirm, cancel,
  reservation, manual, payroll, paSnapshot, financialSnapshot,
} from './fixtures/checkPrintDb.mjs'

const migrations = new URL('../../supabase/migrations/', import.meta.url)
const filenames = (await readdir(migrations)).filter(name => name.endsWith('_payroll_check_reissue.sql'))
assert.equal(filenames.length, 1)
const migration = await readFile(new URL(filenames[0], migrations), 'utf8')
const reissue = (db, source, id = crypto.randomUUID(), reason = 'Printer jam') =>
  row(db.query('select * from public.reissue_payroll_check($1,$2,$3)', [source, id, reason]))
const details = (db, id) => row(db.query('select public.get_printed_check_details($1) as value', [id])).then(r => r.value)
const archiveConfirm = (db, id) => row(db.query('select public.confirm_archived_check_printed($1) as value', [id])).then(r => r.value)

// The older fixture has only a stub. Include the original, complete display row
// so losing a name, hours, tax details or the pay stub will fail the comparison.
function payload(ids = [employee], pa = false) {
  const data = payroll(ids)
  if (pa) {
    data.tax_snapshot = paSnapshot()
    data.payments[0].tax_snapshot = paSnapshot()
  }
  const employeeRows = ids.map((id, index) => ({
    employee: { id, first_name:'Test', last_name:'Worker', employee_number:index + 1, employer_form:'W2' },
    fullName:`Test Worker ${index + 1}`, paymentDate:data.pay_date,
    checkTotals:{ mainHours:40, mainLabor:1000, totalLabor:1000, employeeTaxNum:200, rentNum:50, netPay:750,
      taxSnapshot:data.tax_snapshot, ytdNetPay:3750, rows:[{ date:data.pay_period_start, hours:8 }] },
  }))
  data.display = { row:ids.length === 1 ? employeeRows[0] : {
    fullName:'Synthetic company', grouped_company:true, grouped_items:employeeRows, paymentDate:data.pay_date,
    checkTotals:{ mainHours:data.regular_hours, mainLabor:data.regular_labor, totalLabor:data.gross_pay,
      employeeTaxNum:data.employee_tax, rentNum:data.rent, netPay:data.net_pay },
  } }
  return data
}

async function prepare(db, data = payload()) {
  const draft = await reserve(db, crypto.randomUUID(), 'payroll')
  const staged = await stageV2(db, draft.request_id, data)
  assert.equal((await claim(db, draft.request_id)).granted, true)
  return staged
}

async function fixture(t, seed) {
  const { db } = await originalPrintFixture()
  t.after(() => db.close())
  if (seed) await seed(db)
  await db.exec('reset role')
  await db.exec(migration)
  await asAdmin(db)
  return db
}

function checkReplacement(next, prior, originalCheckId = null) {
  assert.equal(next.kind, 'payroll')
  assert.equal(next.status, 'printing')
  assert.equal(next.reissue_source_request_id, prior.request_id)
  assert.equal(next.reissue_source_number, prior.check_number)
  assert.equal(next.reissue_check_id, originalCheckId)
  assert.equal(next.reissue_reason, 'Printer jam')
  assert.notEqual(next.check_number, prior.check_number)
  assert.equal(next.original_print_attempt, null)
  assert.equal(next.original_print_claimed_at, null)
  assert.equal(next.receipt, null)
  assert.deepEqual(next.payload, prior.payload)
}

test('a jam before saving transfers the entire grouped reservation and posts each payment only once', async t => {
  const db = await fixture(t)
  const old = await prepare(db, payload([employee, employee2]))
  const before = await originalState(db)
  const id = crypto.randomUUID()
  const next = await reissue(db, old.request_id, id, '  Printer jam  ')
  checkReplacement(next, old)
  assert.equal(next.request_id, id)
  assert.equal((await reservation(db, old.request_id)).status, 'canceled')
  assert.equal((await claim(db, old.request_id)).granted, false)
  await assert.rejects(confirm(db, old.request_id))
  await assert.rejects(archiveConfirm(db, old.request_id))
  assert.deepEqual(await reissue(db, old.request_id, id), next)
  await assert.rejects(reissue(db, old.request_id, id, 'Different reason'))
  await assert.rejects(reissue(db, old.request_id))
  const pending = await originalState(db)
  assert.deepEqual(pending.checks, before.checks)
  assert.deepEqual(pending.payments, before.payments)
  assert.deepEqual(pending.periods, before.periods)
  assert.deepEqual(pending.claims, before.claims.map(entry => ({ ...entry, request_id:id })))
  assert.equal(pending.registry.length, before.registry.length + 1)
  await assert.rejects(confirm(db, id), /permission|claim/i)
  await assert.rejects(stageV2(db, id, { ...next.payload, display:{ row:{ fullName:'Changed' } } }), /frozen/i)
  const nonce = crypto.randomUUID()
  assert.equal((await claim(db, id, nonce)).granted, true)
  assert.equal((await claim(db, id, nonce)).granted, false)
  assert.equal((await claim(db, id)).granted, false)
  const saved = await confirm(db, id)
  assert.equal(saved.check.check_number, next.check_number)
  assert.deepEqual(saved.payments.map(p => p.employee_id), [employee, employee2])
  assert.deepEqual(await archiveConfirm(db, id), saved)
  const after = await originalState(db)
  assert.equal(after.checks.length, before.checks.length + 1)
  assert.equal(after.payments.length, before.payments.length + 2)
  assert.equal(after.periods.length, before.periods.length + 2)
})

test('replacing a saved PA check keeps the original receipt, date, tax snapshot and payment, including archive retries', async t => {
  let source, receipt, before
  const db = await fixture(t, async db => {
    source = await prepare(db, payload([employee], true))
    receipt = await confirm(db, source.request_id)
    before = await originalState(db)
  })
  const prior = receipt.check
  const migrated = await originalState(db)
  for (const key of ['checks','payments','periods','claims','registry','employees','sequence']) {
    assert.deepEqual(migrated[key], before[key], 'Migration must preserve ' + key)
  }
  const next = await reissue(db, source.request_id)
  checkReplacement(next, source, prior.id)
  assert.deepEqual(await financialSnapshot(db), {
    checks:before.checks, payments:before.payments, employees:before.employees, manual:before.manual,
  })
  await assert.rejects(reissue(db, source.request_id))
  await assert.rejects(archiveConfirm(db, next.request_id))
  assert.equal((await claim(db, next.request_id)).granted, true)
  const replay = await reissue(db, source.request_id, next.request_id)
  assert.ok(replay.original_print_claimed_at)
  assert.equal((await claim(db, replay.request_id)).granted, false)
  await asAdmin(db, otherAdmin)
  await assert.rejects(confirm(db, next.request_id), /another user/i)
  const result = await archiveConfirm(db, next.request_id)
  assert.deepEqual(await archiveConfirm(db, next.request_id), result)
  assert.equal(result.kind, 'payroll')
  assert.notEqual(result.check.id, prior.id)
  assert.equal(result.check.check_number, next.check_number)
  assert.equal(result.check.status, 'printed')
  assert.equal(result.check.voided_at, null)
  for (const key of ['employee_id','pay_period_start','pay_period_end','regular_hours','overtime_hours','regular_labor',
    'overtime_labor','gross_pay','employee_tax','rent','electric','water','clean','transport','net_pay','printed_at','tax_snapshot']) {
    assert.deepEqual(result.check[key], prior[key], 'Changed original payroll field ' + key)
  }
  assert.deepEqual(result.payments, receipt.payments)
  const archived = await details(db, 'reservation:' + next.request_id)
  assert.equal(archived.row.status, 'printed')
  assert.equal(archived.reservation.confirmed_by, otherAdmin)
  assert.equal(archived.reservation.created_by, admin)
  assert.deepEqual(archived.reservation.payload, source.payload)
  assert.deepEqual(archived.payments, receipt.payments)
  const old = await details(db, 'payroll:' + prior.id)
  assert.equal(old.row.status, 'void')
  assert.ok(old.check.voided_at)
  assert.equal(old.check.check_number, prior.check_number)
  assert.deepEqual(old.reservation.receipt, receipt)
  await asAdmin(db)
  assert.deepEqual(await confirm(db, next.request_id), result)
  assert.deepEqual((await reissue(db, source.request_id, next.request_id)).receipt, result)
  await assert.rejects(reissue(db, source.request_id))
  const after = await originalState(db)
  assert.equal(after.checks.length, before.checks.length + 1)
  assert.deepEqual(after.payments, before.payments)
  assert.deepEqual(after.periods, before.periods)
  assert.equal(after.employees.find(e => e.id === employee).last_check_number, next.check_number)
})

test('a second jam or cancellation cannot reopen a paid period or create duplicate grouped payments', async t => {
  const db = await fixture(t)
  const source = await prepare(db, payload([employee, employee2]))
  const paid = await confirm(db, source.request_id)
  const before = await originalState(db)
  const jammed = await reissue(db, source.request_id)
  assert.equal((await claim(db, jammed.request_id)).granted, true)
  const retry = await reissue(db, jammed.request_id)
  checkReplacement(retry, jammed, paid.check.id)
  assert.equal((await reservation(db, jammed.request_id)).status, 'canceled')
  await assert.rejects(confirm(db, jammed.request_id))
  assert.equal((await cancel(db, retry.request_id)).status, 'canceled')
  const afterCancel = await originalState(db)
  for (const key of ['checks','payments','periods','claims','employees']) assert.deepEqual(afterCancel[key], before[key])
  const final = await reissue(db, source.request_id)
  checkReplacement(final, source, paid.check.id)
  assert.equal(new Set([source, jammed, retry, final].map(r => r.check_number)).size, 4)
  await db.query("select set_config('farmplast.check_print_request',$1,false)", [final.request_id])
  await assert.rejects(db.query('insert into payroll_checks(check_number,employee_id,pay_period_start,pay_period_end) values($1,$2,$3,$4)',
    [final.check_number, employee, source.payload.pay_period_start, source.payload.pay_period_end]))
  await assert.rejects(db.query('update check_print_reservations set reissue_check_id=null where request_id=$1', [final.request_id]))
  for (const id of [employee, employee2]) {
    const draft = await reserve(db, crypto.randomUUID(), 'payroll')
    await assert.rejects(stageV2(db, draft.request_id, payroll([id])), /saved payment/)
    await assert.rejects(db.query('insert into employee_payments(employee_id,period_start,period_end) values($1,$2,$3)',
      [id, source.payload.pay_period_start, source.payload.pay_period_end]))
  }
  assert.equal((await claim(db, final.request_id)).granted, true)
  const printed = await confirm(db, final.request_id)
  assert.deepEqual(printed.payments, paid.payments)
  const after = await originalState(db)
  assert.deepEqual(after.payments, before.payments)
  assert.deepEqual(after.periods, before.periods)
  assert.equal(after.checks.length, before.checks.length + 1)
  assert.equal(after.checks.filter(c => [paid.check.id, printed.check.id].includes(c.id) && !c.voided_at).length, 1)
})

test('invalid sources, actors, reason and conflicting request identities never change an existing attempt', async t => {
  const db = await fixture(t)
  const source = await prepare(db)
  const draft = await reserve(db, crypto.randomUUID(), 'payroll')
  const manualDraft = await reserve(db)
  await stageV2(db, manualDraft.request_id, manual())
  await claim(db, manualDraft.request_id)
  const noDisplay = await prepare(db, payroll([employee2]))
  const before = await originalState(db)
  for (const reason of [null, '', '    ', 'x'.repeat(161)]) {
    await assert.rejects(reissue(db, source.request_id, crypto.randomUUID(), reason))
  }
  for (const invalid of [null, crypto.randomUUID(), draft.request_id, manualDraft.request_id, noDisplay.request_id]) {
    await assert.rejects(reissue(db, invalid))
  }
  for (const id of [null, source.request_id, manualDraft.request_id]) await assert.rejects(reissue(db, source.request_id, id))
  await asAdmin(db, otherAdmin)
  await assert.rejects(reissue(db, source.request_id))
  await asAdmin(db, worker)
  await assert.rejects(reissue(db, source.request_id), /admin/i)
  for (const role of ['anon','service_role']) {
    await db.exec('reset role;set role ' + role)
    await assert.rejects(reissue(db, source.request_id), /permission denied/i)
  }
  const after = await originalState(db)
  assert.deepEqual(after.reservations, before.reservations)
  assert.deepEqual(after.registry, before.registry)
  assert.deepEqual(after.claims, before.claims)
  const valid = await reissue(db, source.request_id, crypto.randomUUID(), 'x'.repeat(160))
  const other = await prepare(db, payload([employee3]))
  await assert.rejects(reissue(db, other.request_id, valid.request_id))
  assert.equal((await reservation(db, other.request_id)).status, 'printing')
  assert.equal((await reservation(db, valid.request_id)).reissue_reason.length, 160)
})

test('a missing original company payment blocks both new attempts and claims against a stale reservation', async t => {
  const db = await fixture(t)
  const source = await prepare(db, payload([employee, employee2]))
  const paid = await confirm(db, source.request_id)
  const next = await reissue(db, source.request_id)
  await db.exec('reset role')
  await db.query('delete from employee_payments where id=$1', [paid.payments[1].id])
  await asAdmin(db)
  await assert.rejects(claim(db, next.request_id), /payment/i)
  assert.equal((await reservation(db, next.request_id)).original_print_attempt, null)
  await cancel(db, next.request_id)
  await assert.rejects(reissue(db, source.request_id), /payment/i)
  assert.equal((await details(db, 'payroll:' + paid.check.id)).row.status, 'printed')
})

test('failed finalization rolls back the void and can be retried without another original or stale employee metadata', async t => {
  const db = await fixture(t)
  const source = await prepare(db)
  const paid = await confirm(db, source.request_id)
  const newer = await prepare(db, { ...payload(), pay_period_start:'2026-11-30', pay_period_end:'2026-12-06', pay_date:'2026-12-12' })
  await confirm(db, newer.request_id)
  const next = await reissue(db, source.request_id)
  await claim(db, next.request_id)
  const before = await originalState(db)
  await db.exec(`reset role;
    create function fail_reissue_test() returns trigger language plpgsql as $$
    begin raise exception 'Synthetic failure after replacement insert'; end $$;
    create trigger fail_reissue_test after insert on public.payroll_checks for each row execute function fail_reissue_test();`)
  await asAdmin(db)
  await assert.rejects(confirm(db, next.request_id), /Synthetic failure/)
  assert.deepEqual(await originalState(db), before)
  await db.exec('reset role;drop trigger fail_reissue_test on public.payroll_checks')
  await asAdmin(db)
  assert.equal((await claim(db, next.request_id)).granted, false)
  const result = await confirm(db, next.request_id)
  assert.deepEqual(result.payments, paid.payments)
  assert.deepEqual((await originalState(db)).employees, before.employees)
  await db.exec('reset role')
  // Windows checkouts can store CRLF in fixture function bodies. The standby
  // installer expects the LF definitions from the deployed migrations.
  for (const signature of ['public.next_payroll_check_number()', 'farmplast_check_print_private.lock_printing()']) {
    const { definition } = await row(db.query('select pg_get_functiondef($1::regprocedure) as definition', [signature]))
    if (definition.includes('\r\n')) await db.exec(definition.replaceAll('\r\n', '\n'))
  }
  await db.exec(standbyWriteGuardSql('2026-12-26T00:00:00Z'))
  await asAdmin(db)
  const standby = await originalState(db)
  await assert.rejects(reissue(db, next.request_id), /Payroll reserve is read-only/)
  assert.deepEqual(await originalState(db), standby)
})
