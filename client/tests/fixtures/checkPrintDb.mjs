import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { PGlite } from '@electric-sql/pglite'

const migration = name => readFile(new URL(`../../../supabase/migrations/${name}.sql`, import.meta.url), 'utf8')
const [sharedSql, voidSql, paSql, reservationsSql, paAdjustmentSql] = await Promise.all([
  migration('20261206023254_shared_manual_check_numbers'),
  migration('20261206025401_manual_check_voids'),
  migration('20261201013928_pa_payroll_tax_snapshots'),
  migration('20261206040554_check_print_reservations'),
  migration('20261231180605_pa_payroll_net_adjustment'),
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
  await db.exec(paAdjustmentSql)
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


export { admin,otherAdmin,worker,employee,employee2,employee3,historyRequest,fixture,asAdmin,row,reserve,stage,confirm,cancel,reservation,seq,legacy,manual,payroll,paSnapshot,financialSnapshot,snapshot,legacyDefinitions }
