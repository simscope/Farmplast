import assert from 'node:assert/strict'
import { verifiedResidence } from './fixtures/verifiedResidence.mjs'
import { readFile } from 'node:fs/promises'
import test from 'node:test'
import { PGlite } from '@electric-sql/pglite'
import { calculatePaystubDetails } from '../src/lib/payrollTaxMath.js'
import { createPaTaxSnapshot } from '../src/utils/paTaxProfile.js'

const migration = await readFile(new URL('../../supabase/migrations/20261201013928_pa_payroll_tax_snapshots.sql', import.meta.url), 'utf8')
const addressMigration = await readFile(new URL('../../supabase/migrations/20261206012824_employee_home_address_tax_verification.sql', import.meta.url), 'utf8')
const warningMigration = await readFile(new URL('../../supabase/migrations/20261206014325_pa_payroll_address_warnings.sql', import.meta.url), 'utf8')
const employeeId = '10000000-0000-4000-8000-000000000001'

test('address warnings allow authenticated payroll while immutable history and private address RLS stay enforced', async () => {
  const db = await fixture()
  try {
    await db.exec(`create table employees(id uuid primary key);
      insert into employees values('${employeeId}');
      create function employee_archive_admin() returns boolean language sql stable as $$select false$$;`)
    await db.exec(addressMigration)
    const advisory = snapshot({taxMeta:{isReady:true,year:2026,warnings:['Home address is not entered.']}})
    await assert.rejects(check(db,advisory),/reload payroll/)
    await db.exec(warningMigration)
    await db.exec("set role authenticated; set test.payroll_allowed='on'")
    const issued = await check(db,advisory,{status:'printed'})
    const paid = await payment(db,advisory,{employee_id:employeeId})
    assert.deepEqual(issued.tax_snapshot,advisory)
    assert.deepEqual(paid.tax_snapshot,advisory)
    assert.equal((await db.query('select count(*)::int n from employee_tax_addresses')).rows[0].n,0)
    await assert.rejects(db.query('insert into employee_tax_addresses(employee_id,address) values($1,$2)',[employeeId,{street:'Synthetic private home',unit:'',city:'Muncy',state:'PA',zip:'17756'}]),/row-level security/)
    await rejected(db.query('update payroll_checks set net_pay=800 where id=$1',[issued.id]),/immutable/)
    await rejected(db.query('update employee_payments set tax_snapshot=null where id=$1',[paid.id]),/immutable/)
    await rejected(check(db,snapshot({totalEmployeeTaxes:199})),/match/)
    await assert.rejects(payment(db,advisory,{employee_id:employeeId}),/duplicate key/)
    const names=(await db.query("select tgname from pg_trigger where not tgisinternal and tgrelid in ('employee_payments'::regclass,'payroll_checks'::regclass)")).rows.map(row=>row.tgname)
    assert.equal(names.includes('guard_pa_address_snapshot'),false)
    assert.equal(names.filter(name=>name==='guard_pa_payroll_tax_snapshot').length,2)
  } finally { await db.close() }
})

function snapshot(changes = {}) {
  return {
    version: 1,
    jurisdiction: 'PA',
    paymentDate: '2026-11-30',
    taxMeta: { isReady: true, year: 2026 },
    mainHours: 40,
    overtimeHours: 0,
    regularRate: 25,
    overtimeRate: 37.5,
    mainLabor: 1000,
    overtimeLabor: 0,
    grossPay: 1000,
    totalEmployeeTaxes: 200,
    employeeTaxes: [{ key: 'fixture_tax', label: 'Fixture tax', amount: 200 }],
    deductions: { rent: 50, electric: 0, water: 0, clean: 0, transport: 0, total: 50 },
    reimbursements: 0,
    netPay: 750,
    ...changes,
  }
}

// The columns/defaults match the live tables. Policies are deliberately
// restrictive fixtures so the migration cannot pass by bypassing RLS.
async function fixture() {
  const db = new PGlite()
  await db.exec(`
    create role anon; create role authenticated; create role service_role;
    create table employee_tax_profiles (
      employee_id uuid primary key,
      federal_filing_status text not null default 'single',
      federal_w4_step3 numeric not null default 0,
      federal_w4_step4a numeric not null default 0,
      federal_w4_step4b numeric not null default 0,
      federal_w4_step4c numeric not null default 0,
      nj_withholding_rate text not null default 'A',
      nj_allowances integer not null default 0,
      nj_additional_withholding numeric not null default 0,
      nj_exempt boolean not null default false,
      created_at timestamptz not null default now(),
      updated_at timestamptz not null default now()
    );
    create table employee_payments (
      id uuid primary key default gen_random_uuid(),
      employee_id uuid not null,
      period_start date not null,
      period_end date not null,
      total_labor numeric not null default 0,
      rent numeric not null default 0,
      electric numeric not null default 0,
      water numeric not null default 0,
      clean numeric not null default 0,
      transport numeric not null default 0,
      net_pay numeric not null default 0,
      paid_at timestamptz not null default now(),
      employee_tax numeric default 0,
      employer_tax numeric default 0,
      created_at timestamptz not null default now()
    );
    create sequence payroll_checks_check_number_seq start 11000;
    create table payroll_checks (
      id uuid primary key default gen_random_uuid(),
      check_number integer not null default nextval('payroll_checks_check_number_seq'),
      employee_id uuid not null,
      pay_period_start date not null,
      pay_period_end date not null,
      regular_hours numeric default 0,
      overtime_hours numeric default 0,
      regular_labor numeric default 0,
      overtime_labor numeric default 0,
      gross_pay numeric default 0,
      employee_tax numeric default 0,
      rent numeric default 0,
      electric numeric default 0,
      water numeric default 0,
      clean numeric default 0,
      transport numeric default 0,
      net_pay numeric default 0,
      status text not null default 'printed',
      printed_at timestamptz not null default now(),
      created_at timestamptz not null default now(),
      voided_at timestamptz,
      printed_confirmed_at timestamptz
    );
    alter table employee_tax_profiles enable row level security;
    alter table employee_payments enable row level security;
    alter table payroll_checks enable row level security;
    create policy fixture_profile on employee_tax_profiles to authenticated
      using (current_setting('test.payroll_allowed', true) = 'on')
      with check (current_setting('test.payroll_allowed', true) = 'on');
    create policy fixture_payment on employee_payments to authenticated
      using (current_setting('test.payroll_allowed', true) = 'on')
      with check (current_setting('test.payroll_allowed', true) = 'on');
    create policy fixture_check on payroll_checks to authenticated
      using (current_setting('test.payroll_allowed', true) = 'on')
      with check (current_setting('test.payroll_allowed', true) = 'on');
    grant usage on schema public to authenticated;
    grant select, insert, update, delete on employee_tax_profiles, employee_payments, payroll_checks to authenticated;
    grant usage on sequence payroll_checks_check_number_seq to authenticated;
  `)
  const policies = (await db.query('select * from pg_policies order by tablename,policyname')).rows
  await db.exec(migration)
  assert.deepEqual((await db.query('select * from pg_policies order by tablename,policyname')).rows, policies)
  assert.equal((await db.query("select count(*)::int n from pg_tables where schemaname = 'public'")).rows[0].n, 3)
  return db
}

async function insert(db, table, row) {
  const keys = Object.keys(row)
  const values = Object.values(row).map(value => value !== null && typeof value === 'object' ? JSON.stringify(value) : value)
  return (await db.query(`insert into ${table} (${keys.join(',')}) values (${keys.map((_, i) => `$${i + 1}`).join(',')}) returning *`, values)).rows[0]
}

function payment(db, taxSnapshot = snapshot(), changes = {}) {
  return insert(db, 'employee_payments', {
    employee_id: globalThis.crypto.randomUUID(), period_start: '2026-11-23', period_end: '2026-11-29',
    total_labor: 1000, employee_tax: 200, rent: 50, net_pay: 750,
    paid_at: '2026-11-30T17:00:00Z', tax_snapshot: taxSnapshot, ...changes,
  })
}

function check(db, taxSnapshot = snapshot(), changes = {}) {
  return insert(db, 'payroll_checks', {
    employee_id: employeeId, pay_period_start: '2026-11-23', pay_period_end: '2026-11-29',
    regular_hours: 40, overtime_hours: 0, regular_labor: 1000, overtime_labor: 0,
    gross_pay: 1000, employee_tax: 200, rent: 50, net_pay: 750, status: 'draft',
    tax_snapshot: taxSnapshot, ...changes,
  })
}

const rejected = (promise, pattern) => assert.rejects(promise, error => {
  assert.equal(error.code, '23514')
  if (pattern) assert.match(error.message, pattern)
  return true
})

test('PA snapshot migration validates amounts and protects finalized history without changing NJ, legacy or RLS', async t => {
  const db = await fixture()
  try {
    await t.test('partial PA settings save independently of payroll readiness', async () => {
      await db.query('insert into employee_tax_profiles(employee_id, pa_tax_settings) values($1,$2)', [employeeId, '{}'])
      await db.query('update employee_tax_profiles set pa_tax_settings=$1 where employee_id=$2', ['{"residentState":"PA"}', employeeId])
      await rejected(db.query('update employee_tax_profiles set pa_tax_settings=$1 where employee_id=$2', ['[]', employeeId]))
      assert.deepEqual((await db.query('select pa_tax_settings from employee_tax_profiles where employee_id=$1', [employeeId])).rows[0].pa_tax_settings, { residentState: 'PA' })
    })

    await t.test('valid snapshots persist exact financial evidence and optional reimbursements', async () => {
      assert.deepEqual((await payment(db)).tax_snapshot, snapshot())
      assert.deepEqual((await check(db)).tax_snapshot, snapshot())
      const reimbursed = snapshot({ reimbursements: 20.25, netPay: 770.25 })
      assert.deepEqual((await payment(db, reimbursed, { net_pay: 770.25 })).tax_snapshot, reimbursed)
      const withoutReimbursement = snapshot()
      delete withoutReimbursement.reimbursements
      await payment(db, withoutReimbursement)
    })

    await t.test('the actual PA calculator and snapshot helper satisfy both live-table contracts', async () => {
      const details = calculatePaystubDetails({
        employee: { plant_location: 'PA', employer_form: 'W2', pay_type: 'one_time', monthly_salary: 1000 },
        // Synthetic test-only PSDs/rates, not settings for a real employee.
        taxProfile: { pa_tax_settings: {
          ...verifiedResidence,
          resident: true, resident_psd: '410301', resident_eit_rate: 1.75,
          work_psd: '410801', work_eit_rate: 1.25, lst_annual: 52, lst_prior_withheld: 0,
          opening_year: 2026, pay_frequency: 'weekly',
        } },
        paymentDate: '2026-11-30', periodStart: '2026-11-23', periodEnd: '2026-11-29',
      })
      assert.equal(details.taxMeta.isReady, true)
      assert.equal(details.totalEmployeeTaxes, 204.44)
      assert.equal(details.netPay, 795.56)
      const generated = createPaTaxSnapshot(details, '2026-11-30')
      const amounts = { employee_tax: details.totalEmployeeTaxes, net_pay: details.netPay, rent: 0 }
      assert.deepEqual((await payment(db, generated, { total_labor: details.grossPay, ...amounts })).tax_snapshot, generated)
      assert.deepEqual((await check(db, generated, {
        ...amounts, gross_pay: details.grossPay, regular_hours: details.mainHours,
        overtime_hours: details.overtimeHours, regular_labor: details.mainLabor, overtime_labor: details.overtimeLabor,
      })).tax_snapshot, generated)
    })

    await t.test('one new PA payment per employee/period is enforced without restricting legacy/NJ duplicates', async () => {
      const identity = { employee_id: employeeId }
      await payment(db, snapshot(), identity)
      await assert.rejects(payment(db, snapshot(), identity), error => error.code === '23505' && error.constraint === 'employee_payments_pa_period_unique')
      for (const oldSnapshot of [null, { jurisdiction: 'NJ', existingFormat: true }]) {
        await payment(db, oldSnapshot, identity)
        await payment(db, oldSnapshot, identity)
      }
    })

    await t.test('wrong totals, deduction components, lines and readiness fail', async () => {
      await rejected(payment(db, snapshot(), { total_labor: 1001 }), /totals do not match/)
      await rejected(payment(db, snapshot(), { employee_tax: 199 }), /totals do not match/)
      await rejected(payment(db, snapshot(), { net_pay: 751 }), /totals do not match/)
      await rejected(payment(db, snapshot(), { rent: 51 }), /deduction rent does not match/)
      await rejected(payment(db, snapshot({ netPay: 749 }), { net_pay: 749 }), /net pay does not equal/)
      await rejected(payment(db, snapshot({ employeeTaxes: [{ key: 'fixture_tax', label: 'Fixture', amount: 199 }] })), /tax lines do not match/)
      await rejected(payment(db, snapshot({ employeeTaxes: [{ key: 'tax', label: 'Fixture', amount: 100 }, { key: 'tax', label: 'Other', amount: 100 }] })), /keys must be unique/)
      await rejected(payment(db, snapshot({ totalEmployeeTaxes: '200' })), /must be a number/)
      await rejected(payment(db, snapshot({ taxMeta: { isReady: false } })), /ready PA tax snapshot/)
      await rejected(payment(db, snapshot({ version: 2 })), /version 1/)
      await rejected(payment(db, snapshot({ grossPay: 1000.001 })), /rounded to cents/)
      await rejected(check(db, snapshot(), { regular_hours: 39 }), /mainHours does not match/)
      await rejected(check(db, snapshot(), { overtime_labor: 10 }), /overtimeLabor does not match/)
    })

    await t.test('payment date follows New York, while checks can have a future payment date', async () => {
      await payment(db, snapshot(), { paid_at: '2026-12-01T02:30:00Z' })
      await rejected(payment(db, snapshot(), { paid_at: '2026-12-01T05:30:00Z' }), /does not match the payment date/)
      await rejected(payment(db, snapshot({ paymentDate: '2026-02-30' })), /paymentDate is invalid/)
      await rejected(payment(db, snapshot({ paymentDate: '2026-1-1' })), /YYYY-MM-DD/)
      await check(db, snapshot({ paymentDate: '2026-12-04' }), { printed_at: '2026-11-30T17:00:00Z' })
    })

    await t.test('posted payment snapshot, identity, amounts and date cannot be replaced or removed', async () => {
      const row = await payment(db)
      await rejected(db.query('update employee_payments set tax_snapshot=null where id=$1', [row.id]), /immutable/)
      await rejected(db.query('update employee_payments set tax_snapshot=$1 where id=$2', ['{"jurisdiction":"NJ"}', row.id]), /immutable/)
      await rejected(db.query('update employee_payments set net_pay=751 where id=$1', [row.id]), /immutable/)
      await rejected(db.query('update employee_payments set period_start=period_start-1 where id=$1', [row.id]), /immutable/)
      await rejected(db.query('update employee_payments set employee_id=gen_random_uuid() where id=$1', [row.id]), /immutable/)
      await rejected(db.query("update employee_payments set paid_at=paid_at+interval '1 minute' where id=$1", [row.id]), /immutable/)
      await db.query('update employee_payments set tax_snapshot=tax_snapshot where id=$1', [row.id])
      assert.deepEqual((await db.query('select tax_snapshot from employee_payments where id=$1', [row.id])).rows[0].tax_snapshot, snapshot())
    })

    await t.test('drafts remain editable, finalized checks keep amounts while status and void metadata can change', async () => {
      const row = await check(db)
      const revised = snapshot({ totalEmployeeTaxes: 201, employeeTaxes: [{ key: 'fixture_tax', label: 'Fixture tax', amount: 201 }], netPay: 749 })
      await db.query('update payroll_checks set employee_tax=201,net_pay=749,tax_snapshot=$1 where id=$2', [JSON.stringify(revised), row.id])
      await db.query("update payroll_checks set status='printed',printed_confirmed_at=now() where id=$1", [row.id])
      await rejected(db.query('update payroll_checks set tax_snapshot=null where id=$1', [row.id]), /immutable/)
      await rejected(db.query('update payroll_checks set net_pay=750 where id=$1', [row.id]), /immutable/)
      await rejected(db.query('update payroll_checks set pay_period_end=pay_period_end+1 where id=$1', [row.id]), /immutable/)
      await rejected(db.query("update payroll_checks set status='draft',printed_confirmed_at=null,voided_at=null where id=$1", [row.id]), /editable draft/)
      await db.query("update payroll_checks set status='paid' where id=$1", [row.id])
      await db.query("update payroll_checks set status='void',voided_at=now() where id=$1", [row.id])
      await rejected(db.query('update payroll_checks set gross_pay=1001 where id=$1', [row.id]), /immutable/)
      assert.deepEqual((await db.query('select tax_snapshot from payroll_checks where id=$1', [row.id])).rows[0].tax_snapshot, revised)
      const printedWithoutConfirmation = await check(db, snapshot(), { status: 'printed' })
      await rejected(db.query("update payroll_checks set status='draft' where id=$1", [printedWithoutConfirmation.id]), /editable draft/)
    })

    await t.test('legacy/null and NJ rows keep their previous update/delete behavior', async () => {
      for (const oldSnapshot of [null, { jurisdiction: 'NJ', existingFormat: true }]) {
        const paid = await payment(db, oldSnapshot)
        await db.query('update employee_payments set net_pay=123 where id=$1', [paid.id])
        const printed = await check(db, oldSnapshot, { status: 'printed' })
        await db.query("update payroll_checks set net_pay=123,status='draft' where id=$1", [printed.id])
      }
      const paid = await payment(db)
      await db.query('delete from employee_payments where id=$1', [paid.id])
      assert.equal((await db.query('select count(*)::int n from employee_payments where id=$1', [paid.id])).rows[0].n, 0)
      await rejected(payment(db, []), /tax_snapshot_object/)
    })

    await t.test('trigger stays invoker-only and existing RLS still gates authenticated writes', async () => {
      const fn = (await db.query("select prosecdef,proconfig from pg_proc where oid='public.guard_pa_payroll_tax_snapshot()'::regprocedure")).rows[0]
      assert.equal(fn.prosecdef, false)
      assert.deepEqual(fn.proconfig, ['search_path=pg_catalog, pg_temp'])
      assert.equal((await db.query("select has_function_privilege('authenticated','public.guard_pa_payroll_tax_snapshot()','execute') allowed")).rows[0].allowed, false)
      await db.exec("set role authenticated;set test.payroll_allowed='on'")
      await payment(db)
      await check(db)
      await rejected(payment(db, snapshot({ netPay: 1 }), { net_pay: 1 }), /net pay does not equal/)
      await db.exec("set test.payroll_allowed='off'")
      await assert.rejects(payment(db), error => error.code === '42501')
      await db.exec('reset role')
    })
  } finally {
    await db.close()
  }
})
