import assert from 'node:assert/strict'
import {readFile} from 'node:fs/promises'
import {fixture as originalFixture,asAdmin,reserve,stage as oldStage,cancel,manual,payroll,employee3,snapshot} from './checkPrintDb.mjs'

const migration=name=>readFile(new URL(`../../../supabase/migrations/${name}.sql`,import.meta.url),'utf8')
const [archiveSql,filterSql,reconstructionSql,guardSql,legacyCloudSql]=await Promise.all([
 migration('20261206050024_printed_checks_archive'),migration('20261206052540_printed_checks_default_filter'),
 migration('20261206175347_archived_check_reconstruction'),migration('20261211212048_check_original_print_duplicate_guards'),
 readFile(new URL('./checkPrintLegacyCloud.sql',import.meta.url),'utf8'),
])

async function originalPrintFixture({pending=false}={}){
 const db=await originalFixture()
 await db.exec(`reset role;
  create table employee_companies(id uuid primary key,company_name text);
  alter table employees add first_name text,add last_name text,add employee_number integer,add pay_type text,
   add employer_form text,add company_id uuid,add company_name text;
  update employees set first_name='Synthetic',last_name='Guard',employee_number=101,pay_type='hourly',employer_form='W2';
  create table employee_employment_periods(id bigint generated always as identity primary key,employee_id uuid,employee_number integer,
   hire_date date,termination_date date,position text,company_id uuid,plant_location text,hourly_rate numeric,legacy_inactive boolean default false,
   recorded_at timestamptz default now(),work_started_at timestamptz,transferred_from_period_id bigint);
  create table employee_work_logs(id uuid primary key default gen_random_uuid(),employee_id uuid,work_date date,time_in time,time_out time,
   lunch_hours numeric default 0,downtime_hours numeric default 0,reg_hours numeric default 0,labor_amount numeric default 0,
   source text,manually_edited boolean default false,approved boolean default false,manual_time_in boolean default false,manual_time_out boolean default false,
   auto_closed boolean default false,missed_punch boolean default false,auto_closed_reason text,punch_error text,
   created_at timestamptz default now(),updated_at timestamptz default now(),is_deleted boolean default false);`)
 await db.exec(legacyCloudSql)
 await db.exec(archiveSql)
 await db.exec(filterSql)
 await db.exec(reconstructionSql)
 await asAdmin(db)
 const historic={}
 if(pending){
  historic.manual=await reserve(db)
  await oldStage(db,historic.manual.request_id,manual())
  historic.payroll=await reserve(db,crypto.randomUUID(),'payroll')
  await oldStage(db,historic.payroll.request_id,payroll([employee3]))
  historic.canceledReused=await reserve(db)
  await cancel(db,historic.canceledReused.request_id)
  historic.reserved=await reserve(db)
  assert.equal(historic.reserved.check_number,historic.canceledReused.check_number)
  historic.canceled=await reserve(db)
  await cancel(db,historic.canceled.request_id)
 }
 await db.exec('reset role')
 const before=await snapshot(db)
 const reservations=(await db.query('select to_jsonb(r) row from check_print_reservations r order by request_id')).rows
 const legacyDefinitions=(await db.query("select oid::regprocedure::text signature,pg_get_functiondef(oid) definition from pg_proc where pronamespace='public'::regnamespace and proname in ('create_payroll_check','mark_payroll_check_printed','void_payroll_check','issue_manual_check','next_payroll_check_number') order by signature")).rows
 await db.exec(guardSql)
 assert.deepEqual(await snapshot(db),before,'Cutover cannot alter a historical check, payment, manual check, employee or sequence')
 assert.deepEqual((await db.query("select to_jsonb(r)-'print_contract_version'-'original_print_attempt'-'original_print_claimed_at' row from check_print_reservations r order by request_id")).rows,reservations,'Only new print metadata may be backfilled')
 assert.deepEqual((await db.query("select oid::regprocedure::text signature,pg_get_functiondef(oid) definition from pg_proc where pronamespace='public'::regnamespace and proname in ('create_payroll_check','mark_payroll_check_printed','void_payroll_check','issue_manual_check','next_payroll_check_number') order by signature")).rows,legacyDefinitions,'Legacy function bodies and allocator remain exact; only unsafe API grants change')
 await asAdmin(db)
 return {db,historic}
}

const first=promise=>promise.then(r=>r.rows[0])
const stageV2=(db,id,payload)=>first(db.query('select * from stage_check_print_v2($1,$2)',[id,payload]))
const claim=(db,id,attempt=crypto.randomUUID())=>first(db.query('select claim_check_original_print($1,$2) value',[id,attempt])).then(r=>r.value)
const batch=(db,requests)=>first(db.query('select claim_check_original_print_batch($1) value',[requests])).then(r=>r.value)
const originalState=async db=>{
 await db.exec('reset role')
 const state={...await snapshot(db),
  reservations:(await db.query('select * from check_print_reservations order by request_id')).rows,
  registry:(await db.query('select * from farmplast_check_print_private.number_registry order by check_number')).rows,
  periods:(await db.query('select * from farmplast_check_print_private.paid_period_registry order by employee_id,period_start,period_end')).rows,
  claims:(await db.query('select * from farmplast_check_print_private.payroll_claims order by employee_id,period_start,period_end')).rows,
  free:(await db.query('select * from farmplast_check_print_private.free_numbers order by check_number')).rows,
 }
 await asAdmin(db)
 return state
}
export {originalPrintFixture,stageV2,claim,batch,originalState,guardSql}
