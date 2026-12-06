import assert from 'node:assert/strict'
import {readFile} from 'node:fs/promises'
import test from 'node:test'
import {fixture,admin,worker,employee,employee2,asAdmin,row,legacy,paSnapshot,snapshot} from './fixtures/checkPrintDb.mjs'

const [archiveSql,filterSql,reconstructionSql]=await Promise.all([
  readFile(new URL('../../supabase/migrations/20261206050024_printed_checks_archive.sql',import.meta.url),'utf8'),
  readFile(new URL('../../supabase/migrations/20261206052540_printed_checks_default_filter.sql',import.meta.url),'utf8'),
  readFile(new URL('../../supabase/migrations/20261206175347_archived_check_reconstruction.sql',import.meta.url),'utf8'),
])
const context=(db,id)=>row(db.query('select get_archived_check_reconstruction($1) as result',[id])).then(reply=>reply.result)
const allRecords=async db=>({...await snapshot(db),
  logs:(await db.query('select * from employee_work_logs order by id')).rows,
  periods:(await db.query('select * from employee_employment_periods order by id')).rows,
  taxProfiles:(await db.query('select * from employee_tax_profiles order by employee_id')).rows,
  reservations:(await db.query('select * from check_print_reservations order by request_id')).rows,
  voids:(await db.query('select * from manual_check_voids order by manual_check_id')).rows,
})

async function reconstructionFixture() {
  const db=await fixture()
  await db.exec(`reset role;
    create table employee_companies(id uuid primary key,company_name text);
    alter table employees add first_name text,add last_name text,add employee_number integer,add pay_type text,
      add employer_form text,add company_id uuid,add company_name text;
    update employees set first_name='Current identity',last_name='Only',employee_number=101,pay_type='hourly',employer_form='Other',company_name='Current company';
    create table employee_employment_periods(id bigint generated always as identity primary key,employee_id uuid,employee_number integer,
      hire_date date,termination_date date,position text,company_id uuid,plant_location text,hourly_rate numeric,legacy_inactive boolean default false,
      recorded_at timestamptz default now(),work_started_at timestamptz,transferred_from_period_id bigint);
    create table employee_work_logs(id uuid primary key default gen_random_uuid(),employee_id uuid,work_date date,time_in time,time_out time,
      lunch_hours numeric default 0,downtime_hours numeric default 0,reg_hours numeric default 0,labor_amount numeric default 0,
      source text,manually_edited boolean default false,approved boolean default false,manual_time_in boolean default false,manual_time_out boolean default false,
      auto_closed boolean default false,missed_punch boolean default false,auto_closed_reason text,punch_error text,
      created_at timestamptz default now(),updated_at timestamptz default now(),is_deleted boolean default false);`)
  await db.exec(archiveSql)
  await db.exec(filterSql)
  const before=await allRecords(db)
  await db.exec(reconstructionSql)
  assert.deepEqual(await allRecords(db),before,'Installing the read RPC must leave all financial/source/audit rows and number sequence untouched')
  await asAdmin(db)
  return db
}

test('reconstruction reads exact employee/period sources, retains changed/deleted/future evidence, and never infers current company members',async()=>{
  const db=await reconstructionFixture()
  try {
    const target=await legacy(db,employee,'2026-11-23','2026-11-29')
    const duplicate=await legacy(db,employee,'2026-11-23','2026-11-29')
    const unrelated=await legacy(db,employee2,'2026-11-23','2026-11-29')
    await db.exec('reset role')
    await db.query("update payroll_checks set status='printed',created_at='2026-12-04T21:00:00Z',printed_at='2026-12-05T17:00:00Z' where id=$1",[target.id])
    await db.exec(`insert into employee_work_logs(employee_id,work_date,time_in,time_out,lunch_hours,downtime_hours,reg_hours,labor_amount,source,created_at,updated_at,is_deleted)
      values('${employee}','2026-11-23','19:00','07:00',1,1,10,170,'zkt','2026-11-24T01:00Z','2026-11-24T13:00Z',false),
      ('${employee}','2026-11-24','19:00','07:00',1,1,10,170,'manual','2026-11-25T01:00Z','2026-11-25T13:00Z',true),
      ('${employee}','2026-11-25','19:00','07:00',1,1,10,170,'manual','2026-11-26T01:00Z','2026-12-06T13:00Z',false),
      ('${employee}','2026-11-22','19:00','07:00',1,1,10,170,'zkt','2026-11-23T01:00Z','2026-11-23T13:00Z',false),
      ('${employee2}','2026-11-23','19:00','07:00',1,1,10,170,'zkt','2026-11-24T01:00Z','2026-11-24T13:00Z',false);
      insert into employee_payments(employee_id,period_start,period_end,total_labor,employee_tax,net_pay,paid_at,created_at) values
      ('${employee}','2026-05-25','2026-05-31',100,10,90,'2026-06-05T16:00Z','2026-06-04T16:00Z'),
      ('${employee}','2026-11-23','2026-11-29',100,10,90,'2026-12-05T17:00Z','2026-12-04T21:00Z'),
      ('${employee}','2026-12-21','2026-12-27',100,10,90,'2027-01-01T04:59:59Z','2026-12-30T16:00Z'),
      ('${employee}','2026-12-28','2027-01-03',100,10,90,'2027-01-01T05:00:00Z','2026-12-31T16:00Z'),
      ('${employee2}','2026-11-23','2026-11-29',100,10,90,'2026-12-05T17:00Z','2026-12-04T21:00Z');
      insert into employee_employment_periods(employee_id,employee_number,hire_date,hourly_rate,plant_location,recorded_at)
      values('${employee}',101,'2026-01-01',17,'NJ','2026-01-01T17:00Z');`)
    const before=await allRecords(db)
    await asAdmin(db)
    const value=await context(db,target.id)
    assert.equal(value.check_id,target.id)
    assert.equal(value.employee_id,employee)
    assert.equal(Date.parse(value.as_of),Date.parse('2026-12-04T21:00:00Z'))
    assert.equal(value.pay_date,'2026-12-05')
    assert.equal(value.original_snapshot,false)
    assert.equal(value.source,'current_saved_program_records')
    assert.equal(value.work_logs.length,3)
    assert.equal(value.work_logs.filter(log=>log.is_deleted).length,1)
    assert.ok(value.work_logs.some(log=>Date.parse(log.updated_at)>Date.parse(value.as_of)),'Later changes must remain visible as uncertainty evidence')
    assert.equal(value.payments.length,4,'Include the complete New York payment year, including dates after the check and older work paid this year')
    assert.ok(value.payments.some(payment=>Date.parse(payment.created_at)>Date.parse(value.as_of)))
    assert.ok(value.payments.every(payment=>payment.employee_id===employee))
    assert.ok(value.checks.some(check=>check.id===duplicate.id&&check.status==='draft'))
    assert.equal(value.checks.some(check=>check.id===unrelated.id),false)
    assert.ok(value.checks.every(check=>check.employee_id===employee))
    assert.equal(value.historical_employee.hourly_rate,17)
    assert.deepEqual(Object.keys(value.employee).sort(),['employee_number','first_name','id','last_name'])
    assert.equal(Object.hasOwn(value,'tax_profile'),false)
    assert.equal(Object.hasOwn(value.employee,'company_name'),false)
    await db.exec('reset role')
    assert.deepEqual(await allRecords(db),before,'The read cannot revise any financial/source/audit rows, dates or sequence')
    await db.exec(`insert into employee_employment_periods(employee_id,employee_number,hire_date,hourly_rate,plant_location,recorded_at)
      values('${employee}',101,'2026-11-01',99,'NJ','2026-12-06T17:00Z');`)
    await asAdmin(db)
    const ambiguous=await context(db,target.id)
    assert.equal(ambiguous.employment_periods.length,2)
    assert.equal(ambiguous.historical_employee,null,'Overlapping or later-recorded assignments cannot be represented as a unique original employee profile')
  } finally {await db.close()}
})

test('PA snapshot and archive dates are exposed separately with both payment years for financial validation by the restorer',async()=>{
  const db=await reconstructionFixture()
  try {
    await db.exec('reset role')
    const saved=await row(db.query(`insert into payroll_checks(check_number,employee_id,pay_period_start,pay_period_end,regular_hours,overtime_hours,regular_labor,overtime_labor,
      gross_pay,employee_tax,rent,net_pay,status,tax_snapshot,created_at,printed_at) values(14000,$1,'2026-11-23','2026-11-29',40,0,1000,0,1000,200,50,750,'printed',$2,'2026-12-04T21:00Z','2026-12-04T21:00Z') returning *`,[employee,paSnapshot()]))
    await db.exec(`insert into employee_payments(employee_id,period_start,period_end,total_labor,employee_tax,rent,net_pay,paid_at) values
      ('${employee}','2026-11-23','2026-11-29',1000,200,50,750,'2027-01-02T17:00Z'),
      ('${employee}','2026-11-16','2026-11-22',1000,200,50,750,'2026-11-27T17:00Z');`)
    const before=await allRecords(db)
    await asAdmin(db)
    const value=await context(db,saved.id)
    assert.equal(value.pay_date,'2027-01-02')
    assert.equal(value.archive_pay_date,'2027-01-02')
    assert.equal(value.snapshot_pay_date,'2026-12-05')
    assert.equal(value.pay_date_source,'archive')
    assert.equal(value.payments.length,3)
    assert.ok(value.payments.some(payment=>payment.period_start==='2026-11-16'))
    assert.equal(value.payments.some(payment=>payment.period_start==='2026-11-23'),true,'Both candidate years must remain visible instead of truncating evidence before validation')
    assert.deepEqual(value.check.tax_snapshot,paSnapshot())
    await db.exec('reset role')
    assert.deepEqual(await allRecords(db),before)
  } finally {await db.close()}
})

test('reconstruction RPC requires a real signed-in administrator and never exposes current tax profiles or private writers',async()=>{
  const db=await reconstructionFixture()
  try {
    const check=await legacy(db)
    await asAdmin(db,worker)
    await assert.rejects(context(db,check.id),/Administrator access/)
    await db.exec("set test.uid=''")
    await assert.rejects(context(db,check.id),/Administrator access/)
    for(const role of ['anon','service_role']) {
      await db.exec(`reset role;set role ${role}`)
      await assert.rejects(context(db,check.id),/permission denied/)
    }
    await asAdmin(db,admin)
    await assert.rejects(context(db,null),/Select a saved payroll check/)
    await assert.rejects(context(db,crypto.randomUUID()),/not found/)
    const manualId=(await db.query('select id from manual_checks limit 1')).rows[0].id
    await assert.rejects(context(db,manualId),/not found/)
    await db.exec('reset role')
    const metadata=await row(db.query("select provolatile,prosecdef,proconfig,has_function_privilege('anon',oid,'EXECUTE') anon,has_function_privilege('authenticated',oid,'EXECUTE') authenticated from pg_proc where oid='public.get_archived_check_reconstruction(uuid)'::regprocedure"))
    assert.equal(metadata.provolatile,'s')
    assert.equal(metadata.prosecdef,true)
    assert.deepEqual(metadata.proconfig,['search_path=pg_catalog, pg_temp'])
    assert.equal(metadata.anon,false)
    assert.equal(metadata.authenticated,true)
  } finally {await db.close()}
})
