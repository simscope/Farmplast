import assert from 'node:assert/strict'
import {readFile} from 'node:fs/promises'
import test from 'node:test'
import {PGlite} from '@electric-sql/pglite'

const migration=await readFile(new URL('../../supabase/migrations/20261206023254_shared_manual_check_numbers.sql',import.meta.url),'utf8')
const admin='10000000-0000-4000-8000-000000000001'
const other='10000000-0000-4000-8000-000000000002'
const request='20000000-0000-4000-8000-000000000001'
async function fixture({sequenceLast=11000,called=true}={}){
 const db=new PGlite()
 await db.exec(`create role anon;create role authenticated;create role service_role;
  create schema auth;
  create function auth.uid() returns uuid language sql stable as $$select nullif(current_setting('test.uid',true),'')::uuid$$;
  grant usage on schema public,auth to anon,authenticated,service_role;
  create function employee_archive_admin() returns boolean language sql stable security definer set search_path=pg_catalog,pg_temp as $$select auth.uid()='${admin}'::uuid$$;
  create sequence payroll_checks_check_number_seq start 11000;
  create table payroll_checks(id uuid primary key default gen_random_uuid(),check_number integer not null unique default nextval('payroll_checks_check_number_seq'),note text);
  create function next_payroll_check_number() returns integer language sql security definer as $$select greatest(10999,coalesce(max(check_number),10999))+1 from public.payroll_checks$$;
  create function create_payroll_check(p_note text) returns payroll_checks language plpgsql security definer as $$declare saved public.payroll_checks%rowtype;begin insert into public.payroll_checks(check_number,note) values(public.next_payroll_check_number(),p_note) returning * into saved;return saved;end$$;
  grant execute on function create_payroll_check(text),next_payroll_check_number() to authenticated;
  insert into payroll_checks(check_number,note) values(12769,'existing-a'),(12770,'existing-b');
  select setval('payroll_checks_check_number_seq',${sequenceLast},${called});
 `)
 const before=(await db.query("select pg_get_functiondef('public.create_payroll_check(text)'::regprocedure) as def")).rows[0].def
 const rows=(await db.query('select * from payroll_checks order by check_number')).rows
 await db.exec(migration)
 assert.equal((await db.query("select pg_get_functiondef('public.create_payroll_check(text)'::regprocedure) as def")).rows[0].def,before)
 assert.deepEqual((await db.query('select * from payroll_checks order by check_number')).rows,rows)
 await db.exec(`set role authenticated;set test.uid='${admin}'`)
 return db
}
const issue=(db,id=request,changes={})=>db.query('select * from public.issue_manual_check($1,$2,$3,$4,$5)',[
 id,changes.payee??'Synthetic Payee',changes.date??'2026-12-05',changes.amount??123456,changes.memo??'Synthetic memo',
]).then(result=>result.rows[0])
const sequence=async db=>(await db.query('select last_value,is_called from payroll_checks_check_number_seq')).rows[0]

test('stale sequence aligns upward and manual/unchanged employee RPC interleave from one queue',async()=>{
 const db=await fixture()
 try{
  await db.exec('reset role')
  assert.equal(Number((await sequence(db)).last_value),12770)
  await db.exec(`set role authenticated;set test.uid='${admin}'`)
  const manual=await issue(db)
  const payroll=(await db.query("select * from create_payroll_check('new employee check')")).rows[0]
  const manual2=await issue(db,crypto.randomUUID(),{payee:'Another synthetic vendor'})
  assert.deepEqual([manual.check_number,payroll.check_number,manual2.check_number],[12771,12772,12773])
  assert.equal(Number(manual.amount_cents),123456)
  assert.equal(manual.created_by,admin)
  assert.equal((await db.query('select count(*)::int n from manual_checks')).rows[0].n,2)
 }finally{await db.close()}
})

test('a higher sequence never moves backwards, including an unused next value',async()=>{
 for(const called of [false,true]){
  const db=await fixture({sequenceLast:14000,called})
  try{assert.equal((await issue(db)).check_number,called?14001:14000)}finally{await db.close()}
 }
})

test('lost-response retries and concurrent repeated requests preserve one immutable number',async()=>{
 const db=await fixture()
 try{
  const first=await issue(db)
  const replies=await Promise.all(Array.from({length:6},()=>issue(db)))
  for(const result of replies)assert.deepEqual(result,first)
  await assert.rejects(issue(db,request,{amount:123457}),/already issued/)
  assert.deepEqual(await issue(db),first)
  const next=await issue(db,crypto.randomUUID())
  assert.equal(next.check_number,first.check_number+1,'Retries and changed payloads must not consume numbers')
  assert.equal((await db.query('select count(*)::int n from manual_checks')).rows[0].n,2)
  await db.exec('reset role')
  await assert.rejects(db.query('update manual_checks set memo=$1 where id=$2',['changed',first.id]),/cannot be changed/)
  await assert.rejects(db.query('delete from manual_checks where id=$1',[first.id]),/cannot be changed/)
 }finally{await db.close()}
})

test('only signed-in administrators issue or read manual checks; direct writes/helper calls stay denied',async()=>{
 const db=await fixture()
 try{
  const saved=await issue(db)
  await assert.rejects(db.query('select public.next_payroll_check_number()'),/permission denied/)
  await assert.rejects(db.query('insert into manual_checks(request_id,payee,pay_date,amount_cents) values($1,$2,$3,$4)',[crypto.randomUUID(),'Direct','2026-12-05',100]),/permission denied/)
  await assert.rejects(db.query('update manual_checks set memo=$1 where id=$2',['changed',saved.id]),/permission denied/)
  await assert.rejects(db.query('delete from manual_checks where id=$1',[saved.id]),/permission denied/)
  await db.exec(`set test.uid='${other}'`)
  assert.equal((await db.query('select count(*)::int n from manual_checks')).rows[0].n,0)
  await assert.rejects(issue(db,crypto.randomUUID()),/Administrator access/)
  await db.exec("set test.uid=''")
  await assert.rejects(issue(db,crypto.randomUUID()),/Administrator access/)
  await db.exec('reset role;set role anon')
  await assert.rejects(db.query('select * from manual_checks'),/permission denied/)
  await assert.rejects(issue(db,crypto.randomUUID()),/permission denied/)
 }finally{await db.close()}
})

test('validation occurs before numbering; canonical whitespace retries return saved values',async()=>{
 const db=await fixture()
 try{
  for(const changes of [{payee:''},{payee:' '.repeat(5)},{payee:'x'.repeat(101)},{date:'2026-02-30'},{date:'infinity'},{amount:0},{amount:-1},{amount:100000000000},{memo:'x'.repeat(141)}]){
   await assert.rejects(issue(db,crypto.randomUUID(),changes))
  }
  const first=await issue(db,request,{payee:'  Synthetic Payee  ',memo:'  Synthetic memo  '})
  assert.equal(first.check_number,12771)
  assert.equal(first.payee,'Synthetic Payee')
  assert.deepEqual(await issue(db),first)
  await db.exec('reset role')
  assert.equal(Number((await sequence(db)).last_value),12771)
 }finally{await db.close()}
})
