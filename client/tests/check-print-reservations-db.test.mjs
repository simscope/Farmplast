import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import test from 'node:test'
import { PGlite } from '@electric-sql/pglite'

const migration = name => readFile(new URL(`../../supabase/migrations/${name}.sql`, import.meta.url), 'utf8')
const [sharedSql, voidSql, paSql, reservationsSql] = await Promise.all([
  migration('20261206023254_shared_manual_check_numbers'),
  migration('20261206025401_manual_check_voids'),
  migration('20261201013928_pa_payroll_tax_snapshots'),
  migration('20261206040554_check_print_reservations'),
])
const admin = '10000000-0000-4000-8000-000000000001'
const otherAdmin = '10000000-0000-4000-8000-000000000002'
const worker = '10000000-0000-4000-8000-000000000003'
const employee = '20000000-0000-4000-8000-000000000001'
const employee2 = '20000000-0000-4000-8000-000000000002'
const employee3 = '20000000-0000-4000-8000-000000000003'
const historyRequest = '30000000-0000-4000-8000-000000000001'

// Match the production column defaults and run the real PA migration/guards.
// Legacy RPCs remain in the fixture so a cached old app cannot bypass claims.
async function fixture() {
  const db = new PGlite()
  await db.exec(`
    create role anon; create role authenticated; create role service_role;
    create schema auth;
    create function auth.uid() returns uuid language sql stable as $$select nullif(current_setting('test.uid',true),'')::uuid$$;
    grant usage on schema public,auth to anon,authenticated,service_role;
    create table profiles(id uuid primary key,role text not null);
    insert into profiles values('${admin}','admin'),('${otherAdmin}','admin'),('${worker}','worker');
    create function employee_archive_admin() returns boolean language sql stable security definer set search_path=pg_catalog,pg_temp
      as $$select exists(select 1 from public.profiles where id=auth.uid() and role='admin')$$;
    create table employees(id uuid primary key,active boolean not null default true,last_payment_date date,last_payment_amount numeric,last_check_number integer);
    insert into employees(id) values('${employee}'),('${employee2}'),('${employee3}');
    create table employee_tax_profiles(employee_id uuid primary key);
    create sequence payroll_checks_check_number_seq start 11000;
    create table payroll_checks(
      id uuid primary key default gen_random_uuid(),check_number integer not null unique default nextval('payroll_checks_check_number_seq'),
      employee_id uuid not null references employees(id),pay_period_start date not null,pay_period_end date not null,
      regular_hours numeric default 0,overtime_hours numeric default 0,regular_labor numeric default 0,overtime_labor numeric default 0,
      gross_pay numeric default 0,employee_tax numeric default 0,rent numeric default 0,electric numeric default 0,water numeric default 0,
      clean numeric default 0,transport numeric default 0,net_pay numeric default 0,
      status text not null default 'printed' check(status in('draft','printed','void','reprint')),
      printed_at timestamptz not null default now(),created_at timestamptz not null default now(),voided_at timestamptz,printed_confirmed_at timestamptz);
    create table employee_payments(
      id uuid primary key default gen_random_uuid(),employee_id uuid not null references employees(id),period_start date not null,period_end date not null,
      total_labor numeric not null default 0,rent numeric not null default 0,electric numeric not null default 0,water numeric not null default 0,
      clean numeric not null default 0,transport numeric not null default 0,net_pay numeric not null default 0,
      paid_at timestamptz not null default now(),employee_tax numeric default 0,employer_tax numeric default 0,created_at timestamptz not null default now());
    create function next_payroll_check_number() returns integer language sql security definer as $$select nextval('public.payroll_checks_check_number_seq')::integer$$;
    create function create_payroll_check(p_employee_id uuid,p_start date,p_end date) returns payroll_checks language plpgsql security definer set search_path=public,pg_temp as $$
      declare saved public.payroll_checks%rowtype;
      begin
       insert into public.payroll_checks(check_number,employee_id,pay_period_start,pay_period_end,gross_pay,employee_tax,net_pay,status)
        values(public.next_payroll_check_number(),p_employee_id,p_start,p_end,100,10,90,'draft') returning * into saved;
       update public.employees set last_check_number=saved.check_number,last_payment_date=current_date,last_payment_amount=saved.net_pay where id=p_employee_id;
       return saved;
      end $$;
    create function mark_payroll_check_printed(p_check_id uuid) returns payroll_checks language plpgsql security definer set search_path=public,pg_temp as $$
      declare saved public.payroll_checks%rowtype;begin update public.payroll_checks set status='printed',printed_confirmed_at=now() where id=p_check_id returning * into saved;return saved;end $$;
    create function void_payroll_check(p_check_id uuid) returns payroll_checks language plpgsql security definer set search_path=public,pg_temp as $$
      declare saved public.payroll_checks%rowtype;begin update public.payroll_checks set status='void',voided_at=now() where id=p_check_id and status='draft' returning * into saved;return saved;end $$;
    create function guard_employee_payroll_employment() returns trigger language plpgsql security definer set search_path=public,pg_temp as $$
      declare e public.employees%rowtype;begin select * into strict e from public.employees where id=new.employee_id for share;
      if e.active is not true and new.status='draft' and new.voided_at is null then raise exception 'Finalize payroll before terminating employment';end if;return new;end $$;
    create trigger guard_employee_payroll_employment before insert or update on payroll_checks for each row execute function guard_employee_payroll_employment();
    alter table payroll_checks enable row level security;
    alter table employee_payments enable row level security;
    grant select,insert,update on payroll_checks,employee_payments to authenticated;
    grant select on employees to authenticated;
    create policy fixture_admin_checks on payroll_checks to authenticated using(employee_archive_admin()) with check(employee_archive_admin());
    create policy fixture_admin_payments on employee_payments to authenticated using(employee_archive_admin()) with check(employee_archive_admin());
    insert into payroll_checks(check_number,employee_id,pay_period_start,pay_period_end,status,voided_at)
      values(12768,'${employee}','2025-01-01','2025-01-07','printed',null),
      (12769,'${employee}','2025-01-08','2025-01-14','draft',null),(12770,'${employee}','2025-01-15','2025-01-21','void',now());
    insert into employee_payments(employee_id,period_start,period_end,total_labor,net_pay) values('${employee}','2025-01-01','2025-01-07',100,90);
  `)
  await db.exec(sharedSql)
  await db.exec(voidSql)
  await db.exec(paSql)
  await db.query('insert into manual_checks(request_id,check_number,payee,pay_date,amount_cents,created_by) values($1,12765,$2,$3,100,$4)', [historyRequest, 'Historical vendor', '2025-01-01', admin])
  const before = await snapshot(db)
  const definitions = await legacyDefinitions(db)
  await db.exec(reservationsSql)
  assert.deepEqual(await snapshot(db), before, 'Applying the migration must not change any existing financial row, employee metadata or sequence')
  assert.deepEqual(await legacyDefinitions(db), definitions, 'Legacy RPC definitions must stay unchanged')
  await asAdmin(db)
  return db
}

const asAdmin = (db, id = admin) => db.exec(`reset role;set role authenticated;set test.uid='${id}'`)
const row = promise => promise.then(result => result.rows[0])
const reserve = (db, id = crypto.randomUUID(), kind = 'manual') => row(db.query('select * from public.reserve_check_number($1,$2)', [id, kind]))
const stage = (db, id, payload) => row(db.query('select * from public.stage_check_print($1,$2)', [id, payload]))
const confirm = (db, id) => row(db.query('select public.confirm_check_printed($1) as receipt', [id])).then(result => result.receipt)
const cancel = (db, id) => row(db.query('select * from public.cancel_check_print($1)', [id]))
const reservation = (db, id) => row(db.query('select * from check_print_reservations where request_id=$1', [id]))
const seq = db => row(db.query('select last_value,is_called from payroll_checks_check_number_seq'))
const legacy = (db, id = employee, start = '2026-01-01', end = '2026-01-07') => row(db.query('select * from create_payroll_check($1,$2,$3)', [id, start, end]))
const manual = () => ({ payee: 'Synthetic vendor', pay_date: '2026-12-05', amount_cents: 123456, memo: 'Synthetic memo', display: { payee: 'Synthetic vendor' } })
function payroll(ids = [employee]) {
  return {
    employee_id: ids[0], pay_period_start: '2026-11-23', pay_period_end: '2026-11-29', pay_date: '2026-12-05',
    regular_hours: 40 * ids.length, overtime_hours: 0, regular_labor: 1000 * ids.length, overtime_labor: 0,
    gross_pay: 1000 * ids.length, employee_tax: 200 * ids.length, rent: 50 * ids.length, electric: 0, water: 0, clean: 0, transport: 0,
    net_pay: 750 * ids.length, tax_snapshot: null,
    payments: ids.map(employee_id => ({ employee_id, total_labor: 1000, employee_tax: 200, rent: 50, electric: 0, water: 0, clean: 0, transport: 0, net_pay: 750, tax_snapshot: null })),
    display: { payee: ids.length === 1 ? 'Synthetic employee' : 'Synthetic company', stub: { hours: 40 } },
  }
}
function paSnapshot() {
  return { version: 1, jurisdiction: 'PA', paymentDate: '2026-12-05', taxMeta: { isReady: true, year: 2026 },
    mainHours: 40, overtimeHours: 0, mainLabor: 1000, overtimeLabor: 0, grossPay: 1000, totalEmployeeTaxes: 200,
    employeeTaxes: [{ key: 'fixture_tax', label: 'Synthetic tax', amount: 200 }],
    deductions: { rent: 50, electric: 0, water: 0, clean: 0, transport: 0, total: 50 }, reimbursements: 0, netPay: 750 }
}
const financialSnapshot = async db => ({
  checks: (await db.query('select * from payroll_checks order by check_number')).rows,
  payments: (await db.query('select * from employee_payments order by id')).rows,
  manual: (await db.query('select * from manual_checks order by check_number')).rows,
  employees: (await db.query('select * from employees order by id')).rows,
})
const snapshot = async db => ({ ...await financialSnapshot(db), sequence: await seq(db) })
const legacyDefinitions = async db => (await db.query("select oid::regprocedure::text name,pg_get_functiondef(oid) def from pg_proc where pronamespace='public'::regnamespace and proname in ('create_payroll_check','mark_payroll_check_printed','void_payroll_check','issue_manual_check','void_manual_check','next_payroll_check_number') order by name")).rows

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
