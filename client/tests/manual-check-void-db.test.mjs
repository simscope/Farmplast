import assert from 'node:assert/strict'
import {readFile} from 'node:fs/promises'
import test from 'node:test'
import {PGlite} from '@electric-sql/pglite'

const sharedMigration=await readFile(new URL('../../supabase/migrations/20261206023254_shared_manual_check_numbers.sql',import.meta.url),'utf8')
const voidMigration=await readFile(new URL('../../supabase/migrations/20261206025401_manual_check_voids.sql',import.meta.url),'utf8')
const admin='10000000-0000-4000-8000-000000000001'
const secondAdmin='10000000-0000-4000-8000-000000000002'
const worker='10000000-0000-4000-8000-000000000003'
const request='20000000-0000-4000-8000-000000000001'

async function fixture(){
 const db=new PGlite()
 await db.exec(`create role anon;create role authenticated;create role service_role;
  create schema auth;
  create function auth.uid() returns uuid language sql stable as $$select nullif(current_setting('test.uid',true),'')::uuid$$;
  grant usage on schema public,auth to anon,authenticated,service_role;
  create table public.profiles(id uuid primary key,role text not null);
  insert into public.profiles values('${admin}','admin'),('${secondAdmin}','admin'),('${worker}','worker');
  create function employee_archive_admin() returns boolean language sql stable security definer set search_path=pg_catalog,pg_temp as $$select exists(select 1 from public.profiles where id=auth.uid() and role='admin')$$;
  create sequence payroll_checks_check_number_seq start 11000;
  create table payroll_checks(id uuid primary key default gen_random_uuid(),check_number integer not null unique default nextval('payroll_checks_check_number_seq'),note text);
  create function next_payroll_check_number() returns integer language sql security definer as $$select greatest(10999,coalesce(max(check_number),10999))+1 from public.payroll_checks$$;
  create function create_payroll_check(p_note text) returns payroll_checks language plpgsql security definer as $$declare saved public.payroll_checks%rowtype;begin insert into public.payroll_checks(check_number,note) values(public.next_payroll_check_number(),p_note) returning * into saved;return saved;end$$;
  insert into payroll_checks(check_number,note) values(12769,'existing-a'),(12770,'existing-b');
 `)
 await db.exec(sharedMigration)
 const definitions=(await db.query("select oid::regprocedure::text name,pg_get_functiondef(oid) def from pg_proc where pronamespace='public'::regnamespace and proname in ('create_payroll_check','issue_manual_check','next_payroll_check_number','protect_issued_manual_check') order by name")).rows
 const financialRows=(await db.query('select * from payroll_checks order by check_number')).rows
 const sequenceBefore=(await db.query('select last_value,is_called from payroll_checks_check_number_seq')).rows
 await db.exec(voidMigration)
 assert.deepEqual((await db.query("select oid::regprocedure::text name,pg_get_functiondef(oid) def from pg_proc where pronamespace='public'::regnamespace and proname in ('create_payroll_check','issue_manual_check','next_payroll_check_number','protect_issued_manual_check') order by name")).rows,definitions)
 assert.deepEqual((await db.query('select * from payroll_checks order by check_number')).rows,financialRows)
 assert.deepEqual((await db.query('select last_value,is_called from payroll_checks_check_number_seq')).rows,sequenceBefore)
 await db.exec(`set role authenticated;set test.uid='${admin}'`)
 return db
}

const issue=(db,id=request)=>db.query('select * from public.issue_manual_check($1,$2,$3,$4,$5)',[id,'Synthetic vendor','2026-12-05',123456,'Original memo']).then(result=>result.rows[0])
const voidCheck=(db,id,reason='Created in error')=>db.query('select * from public.void_manual_check($1,$2)',[id,reason]).then(result=>result.rows[0])
const sequence=async db=>(await db.query('select last_value,is_called from payroll_checks_check_number_seq')).rows[0]

test('void is an append-only event preserving original financial details and the shared number sequence',async()=>{
 const db=await fixture()
 try{
  const check=await issue(db)
  assert.equal(check.check_number,12771)
  await db.exec('reset role')
  const before=await sequence(db)
  await db.exec(`set role authenticated;set test.uid='${admin}'`)
  const event=await voidCheck(db,check.id,'  Created in error  ')
  assert.equal(event.manual_check_id,check.id)
  assert.equal(event.reason,'Created in error')
  assert.equal(event.voided_by,admin)
  assert.ok(event.voided_at)
  assert.deepEqual((await db.query('select * from manual_checks where id=$1',[check.id])).rows[0],check)
  assert.deepEqual(await issue(db),check,'An old issuance retry retains its original check and number')
  await db.exec('reset role')
  assert.deepEqual(await sequence(db),before,'Void and issuance retry must never allocate or reset a number')
  await db.exec(`set role authenticated;set test.uid='${admin}'`)
  const employee=(await db.query("select * from create_payroll_check('after void')")).rows[0]
  const next=await issue(db,crypto.randomUUID())
  assert.deepEqual([employee.check_number,next.check_number],[12772,12773])
  assert.equal((await db.query('select count(*)::int n from manual_checks')).rows[0].n,2)
  assert.equal((await db.query('select count(*)::int n from manual_check_voids')).rows[0].n,1)
  await db.exec('reset role')
  await assert.rejects(db.query('insert into manual_checks(request_id,check_number,payee,pay_date,amount_cents,created_by) values($1,$2,$3,$4,$5,$6)',[crypto.randomUUID(),check.check_number,'Reused number','2026-12-05',1,admin]),/duplicate key/)
 }finally{await db.close()}
})

test('void retries and repeated requests retain the first timestamp, administrator and reason',async()=>{
 const db=await fixture()
 try{
  const check=await issue(db)
  const first=await voidCheck(db,check.id)
  const repeated=await Promise.all(Array.from({length:6},()=>voidCheck(db,check.id)))
  repeated.forEach(reply=>assert.deepEqual(reply,first))
  await db.exec(`set test.uid='${secondAdmin}'`)
  assert.deepEqual(await voidCheck(db,check.id,'Another administrator retry'),first)
  assert.deepEqual(await voidCheck(db,check.id,null),first)
  assert.equal((await db.query('select count(*)::int n from manual_check_voids')).rows[0].n,1)
  await db.exec('reset role')
  assert.equal(Number((await sequence(db)).last_value),check.check_number)
 }finally{await db.close()}
})

test('void requires a signed-in administrator and RLS hides audit records from other users',async()=>{
 const db=await fixture()
 try{
  const check=await issue(db)
  await voidCheck(db,check.id)
  assert.equal((await db.query('select count(*)::int n from manual_check_voids')).rows[0].n,1)
  await db.exec(`set test.uid='${worker}'`)
  assert.equal((await db.query('select count(*)::int n from manual_check_voids')).rows[0].n,0)
  await assert.rejects(voidCheck(db,check.id),/Administrator access/)
  await db.exec("set test.uid=''")
  await assert.rejects(voidCheck(db,check.id),/Administrator access/)
  await db.exec('reset role;set role anon')
  await assert.rejects(db.query('select * from manual_check_voids'),/permission denied/)
  await assert.rejects(voidCheck(db,check.id),/permission denied/)
  await db.exec('reset role;set role service_role')
  await assert.rejects(voidCheck(db,check.id),/permission denied/)
  await db.exec('reset role')
  const acl=(await db.query("select has_function_privilege('authenticated','public.void_manual_check(uuid,text)','EXECUTE') as authenticated,has_function_privilege('anon','public.void_manual_check(uuid,text)','EXECUTE') as anon,has_table_privilege('authenticated','public.manual_check_voids','INSERT') as direct_write,relrowsecurity as rls from pg_class where oid='public.manual_check_voids'::regclass")).rows[0]
  assert.deepEqual(acl,{authenticated:true,anon:false,direct_write:false,rls:true})
 }finally{await db.close()}
})

test('direct writes and all audit mutations stay forbidden; original check remains immutable',async()=>{
 const db=await fixture()
 try{
  const check=await issue(db)
  await assert.rejects(db.query('insert into manual_check_voids(manual_check_id) values($1)',[check.id]),/permission denied/)
  const event=await voidCheck(db,check.id)
  await assert.rejects(db.query('update manual_check_voids set reason=$1 where manual_check_id=$2',['changed',check.id]),/permission denied/)
  await assert.rejects(db.query('delete from manual_check_voids where manual_check_id=$1',[check.id]),/permission denied/)
  await assert.rejects(db.query('select public.protect_manual_check_void()'),/permission denied/)
  await db.exec('reset role')
  await assert.rejects(db.query('update manual_check_voids set reason=$1 where manual_check_id=$2',['changed',check.id]),/cannot be changed/)
  await assert.rejects(db.query('delete from manual_check_voids where manual_check_id=$1',[check.id]),/cannot be changed/)
  await assert.rejects(db.query('update manual_checks set memo=$1 where id=$2',['changed',check.id]),/cannot be changed/)
  await assert.rejects(db.query('delete from manual_checks where id=$1',[check.id]),/cannot be changed/)
  assert.deepEqual((await db.query('select * from manual_check_voids where manual_check_id=$1',[check.id])).rows[0],event)
  assert.deepEqual((await db.query('select * from manual_checks where id=$1',[check.id])).rows[0],check)
 }finally{await db.close()}
})

test('invalid void requests create no events or numbers and optional reasons remain canonical',async()=>{
 const db=await fixture()
 try{
  const check=await issue(db)
  await assert.rejects(voidCheck(db,null),/Select a saved manual check/)
  await assert.rejects(voidCheck(db,check.id,'x'.repeat(141)),/at most 140/)
  await assert.rejects(voidCheck(db,crypto.randomUUID()),/not found/)
  assert.equal((await db.query('select count(*)::int n from manual_check_voids')).rows[0].n,0)
  const event=(await db.query('select * from public.void_manual_check($1)',[check.id])).rows[0]
  assert.equal(event.reason,'')
  await db.exec('reset role')
  await assert.rejects(db.query('insert into manual_check_voids(manual_check_id) values($1)',[crypto.randomUUID()]),/foreign key/)
  assert.equal(Number((await sequence(db)).last_value),check.check_number)
 }finally{await db.close()}
})
