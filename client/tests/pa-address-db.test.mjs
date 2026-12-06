import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import test from 'node:test'
import { PGlite } from '@electric-sql/pglite'

const migration = await readFile(new URL('../../supabase/migrations/20261206010805_employee_home_address_tax_verification.sql', import.meta.url), 'utf8')
const employee = '10000000-0000-4000-8000-000000000001'
const home = { street:'Synthetic fixture street', unit:'', city:'Muncy', state:'PA', zip:'17756' }
const query = (db, sql, parameters=[]) => db.query(sql, parameters)
const scalar = async (db, sql) => (await query(db,sql)).rows[0]

async function fixture() {
 const db = new PGlite()
 await db.exec(`
  create role anon; create role authenticated; create role service_role;
  create table employees(id uuid primary key);
  create table employee_tax_profiles(employee_id uuid primary key references employees, pa_tax_settings jsonb);
  create table employee_payments(id uuid primary key default gen_random_uuid(),employee_id uuid,period_start date,period_end date,tax_snapshot jsonb);
  create table payroll_checks(id uuid primary key default gen_random_uuid(),employee_id uuid,pay_period_start date,pay_period_end date,status text default 'draft',printed_confirmed_at timestamptz,voided_at timestamptz,tax_snapshot jsonb);
  create function employee_archive_admin() returns boolean language sql stable as $$select current_setting('test.admin',true)='yes'$$;
  grant usage on schema public to authenticated,anon;
  grant select,insert,update on employees,employee_tax_profiles,employee_payments,payroll_checks to authenticated;
  insert into employees values('${employee}');
  insert into employee_tax_profiles values('${employee}','{"resident":true,"residence_state":"PA"}');
 `)
 await db.exec(migration)
 await db.exec("set role authenticated; set test.admin='yes'")
 return db
}
async function saveAddress(db, address=home) {
 return (await query(db,`insert into employee_tax_addresses(employee_id,address) values($1,$2)
  on conflict(employee_id) do update set address=excluded.address returning version`,[employee,address])).rows[0].version
}
function settings(version, overrides={}) {
 return {location_verified:true,address_version:version,residence_state:'PA',resident:true,
  address_effective_date:'2026-01-01',location_verified_at:'2026-12-05T14:00:00Z',
  resident_psd:'410601',work_psd:'410601',resident_eit_rate:1.75,work_eit_rate:0.5,lst_annual:52,...overrides}
}
async function verify(db, value) {
 await query(db,'update employee_tax_profiles set pa_tax_settings=$1 where employee_id=$2',[value,employee])
}
function snapshot(p) {
 return {jurisdiction:'PA',paymentDate:'2026-12-05',taxMeta:{
  addressVersion:p.address_version,residenceState:p.residence_state,addressEffectiveDate:p.address_effective_date,
  locationVerifiedAt:p.location_verified_at,residentPsd:p.resident_psd,workPsd:p.work_psd,
  residentEitRate:p.resident_eit_rate,workEitRate:p.work_eit_rate,lst:{annual:p.lst_annual},
  stateIncomeJurisdiction:p.residence_state === 'NJ' ? 'NJ' : 'PA',
  njReciprocityCertificateDate:p.nj_reciprocity_date ?? null,
 }}
}
const addCheck = (db,s) => query(db,`insert into payroll_checks(employee_id,pay_period_start,pay_period_end,tax_snapshot)
 values($1,'2026-11-23','2026-11-29',$2) returning id`,[employee,s])

test('private addresses are admin-only; drafts save without making payroll ready',async()=>{
 const db=await fixture()
 try {
  await saveAddress(db)
  assert.equal((await scalar(db,"select pa_tax_settings->>'location_verified' as ready from employee_tax_profiles")).ready,'false')
  await db.exec("set test.admin='no'")
  assert.equal((await scalar(db,'select count(*)::int as count from employee_tax_addresses')).count,0)
  await assert.rejects(saveAddress(db),/row-level security/)
  await assert.rejects(verify(db,settings('10000000-0000-4000-8000-000000000099')),/current saved home address/)
  await db.exec('reset role; set role anon')
  await assert.rejects(query(db,'select * from employee_tax_addresses'),/permission denied/)
 } finally {await db.close()}
})

test('an address change creates a version, invalidates approval and rejects stale confirmation',async()=>{
 const db=await fixture()
 try {
  const version=await saveAddress(db)
  await verify(db,settings(version))
  assert.equal(await saveAddress(db),version)
  assert.equal((await scalar(db,"select pa_tax_settings->>'location_verified' as ready from employee_tax_profiles")).ready,'true')
  const moved=await saveAddress(db,{...home,street:'Another synthetic street'})
  assert.notEqual(moved,version)
  assert.equal((await scalar(db,"select pa_tax_settings->>'location_verified' as ready from employee_tax_profiles")).ready,'false')
  await assert.rejects(verify(db,settings(version)),/current saved home address/)
  await assert.rejects(verify(db,settings(moved,{residence_state:'NJ'})),/current saved home address/)
  await verify(db,settings(moved))
  await query(db,'delete from employee_tax_addresses where employee_id=$1',[employee])
  assert.equal((await scalar(db,"select pa_tax_settings->>'location_verified' as ready from employee_tax_profiles")).ready,'false')
 } finally {await db.close()}
})

test('stale payroll previews fail at the database; finalized history remains usable',async()=>{
 const db=await fixture()
 try {
  const p=settings(await saveAddress(db)); await verify(db,p)
  const s=snapshot(p)
  const check=(await addCheck(db,s)).rows[0].id
  await query(db,"update payroll_checks set status='printed' where id=$1",[check])
  await saveAddress(db,{...home,city:'Changed synthetic city'})
  await assert.rejects(addCheck(db,s),/reload payroll/)
  // An issued check can still be recorded as paid with its saved calculation.
  await query(db,"update payroll_checks set status='paid' where id=$1",[check])
  await query(db,"insert into employee_payments(employee_id,period_start,period_end,tax_snapshot) values($1,'2026-11-23','2026-11-29',$2)",[employee,s])
  assert.deepEqual((await query(db,'select tax_snapshot from payroll_checks where id=$1',[check])).rows[0].tax_snapshot,s)
 } finally {await db.close()}
})

test('local rate edits and missing NJ certificates invalidate a new payroll snapshot',async()=>{
 const db=await fixture()
 try {
  const p=settings(await saveAddress(db)); await verify(db,p)
  await verify(db,{...p,resident_eit_rate:2})
  await assert.rejects(addCheck(db,snapshot(p)),/reload payroll/)
  const nj=settings(await saveAddress(db,{...home,state:'NJ',city:'Synthetic NJ city',zip:'07001'}),{
   residence_state:'NJ',resident:false,resident_psd:'880000',resident_eit_rate:0,
  })
  await verify(db,nj)
  await assert.rejects(addCheck(db,snapshot(nj)),/NJ reciprocity certificate/)
  nj.nj_reciprocity_on_file=true; nj.nj_reciprocity_date='2026-12-01'; await verify(db,nj)
  await addCheck(db,snapshot(nj))
 } finally {await db.close()}
})
