import assert from 'node:assert/strict'
import {readFile} from 'node:fs/promises'
import test from 'node:test'
import {fixture,admin,employee,asAdmin,row,reserve,stage,confirm,cancel,legacy,manual,payroll,snapshot,seq} from './fixtures/checkPrintDb.mjs'
import {standbyWriteGuardSql,sequenceStatesSql,PAYROLL_BACKUP_SCHEMAS} from '../../backup/monthly-payroll.mjs'

const archiveSql=await readFile(new URL('../../supabase/migrations/20261206050024_printed_checks_archive.sql',import.meta.url),'utf8')
const definitions=db=>db.query("select oid::regprocedure::text signature,pg_get_functiondef(oid) definition,proowner,proacl,proconfig from pg_proc where oid in ('public.next_payroll_check_number()'::regprocedure,'farmplast_check_print_private.lock_printing()'::regprocedure) order by signature").then(reply=>reply.rows)
const allRecords=async db=>({...await snapshot(db),
 reservations:(await db.query('select * from check_print_reservations order by request_id')).rows,
 pool:(await db.query('select * from farmplast_check_print_private.free_numbers order by check_number')).rows,
 claims:(await db.query('select * from farmplast_check_print_private.payroll_claims order by employee_id,period_start,period_end')).rows,
 voids:(await db.query('select * from manual_check_voids order by manual_check_id')).rows,
})
async function preparedFixture(){
 const db=await fixture()
 await db.exec(`reset role;create table employee_companies(id uuid primary key,company_name text);
  alter table employees add first_name text,add last_name text,add employee_number integer,add pay_type text,add employer_form text,add company_id uuid,add company_name text;
  update employees set first_name='Synthetic',last_name='Standby',employee_number=101,pay_type='hourly',employer_form='W2';grant update on employees to authenticated;`)
 await db.exec(archiveSql)
 await asAdmin(db)
 const payrollRequest=await reserve(db,crypto.randomUUID(),'payroll')
 await stage(db,payrollRequest.request_id,payroll())
 const manualRequest=await reserve(db)
 await stage(db,manualRequest.request_id,manual())
 const freeRequest=await reserve(db)
 await cancel(db,freeRequest.request_id)
 await db.exec('reset role')
 return {db,payrollRequest,manualRequest,freeRequest}
}

test('local standby fences allow archive reads but reject every app issuance path before allocating a number or changing public/private history',async()=>{
 const {db,payrollRequest,manualRequest}=await preparedFixture()
 try{
  const before=await allRecords(db),original=await definitions(db)
  const sequenceStates=(await db.query(sequenceStatesSql(PAYROLL_BACKUP_SCHEMAS))).rows[0]
  await db.exec(standbyWriteGuardSql('2026-12-06T20:00:00Z'))
  assert.deepEqual(await allRecords(db),before,'Installing the fence itself cannot alter any financial row or sequence')
  assert.deepEqual((await db.query(sequenceStatesSql(PAYROLL_BACKUP_SCHEMAS))).rows[0],sequenceStates)
  const guarded=await definitions(db)
  for(let index=0;index<original.length;index++){
   assert.notEqual(guarded[index].definition,original[index].definition)
   assert.deepEqual({...guarded[index],definition:null},{...original[index],definition:null},'ACL/owner/search_path remain unchanged')
  }
  assert.deepEqual((await db.query('select signature,definition from _farmplast_reserve.original_functions order by signature')).rows,original.map(({signature,definition})=>({signature:signature.startsWith('next_')?'public.'+signature:signature,definition})))
  await asAdmin(db)
  assert.equal((await row(db.query("select list_printed_checks('','all',0,25) as value"))).value.rows.filter(item=>item.status==='printing').length,2)
  assert.equal((await row(db.query('select get_printed_check_details($1) as value',[`reservation:${manualRequest.request_id}`]))).value.row.check_number,manualRequest.check_number)
  for(const attempt of [
   ()=>reserve(db),()=>legacy(db),
   ()=>db.query('select issue_manual_check($1,$2,$3,$4,$5)',[crypto.randomUUID(),'Synthetic vendor','2026-12-06',100,'']),
   ()=>stage(db,payrollRequest.request_id,payroll()),()=>confirm(db,payrollRequest.request_id),()=>confirm(db,manualRequest.request_id),
   ()=>cancel(db,manualRequest.request_id),()=>db.query('select confirm_archived_check_printed($1)',[manualRequest.request_id]),
   ()=>db.query('select void_manual_check(id,$1) from manual_checks limit 1',['Synthetic attempt']),
   ()=>db.query('update employees set last_payment_amount=1 where id=$1',[employee]),
  ])await assert.rejects(attempt(),/Payroll reserve is read-only/)
  await db.exec('reset role')
  for(const attempt of [
   ()=>db.query('insert into farmplast_check_print_private.free_numbers(check_number) values(1)'),
   ()=>db.query('delete from farmplast_check_print_private.payroll_claims'),
   ()=>db.query('truncate farmplast_check_print_private.free_numbers'),
  ])await assert.rejects(attempt(),/Payroll reserve is read-only/)
  assert.deepEqual(await allRecords(db),before,'Denied RPCs and private writes must not burn even one check number')
  await asAdmin(db)
  await assert.rejects(db.query('select * from _farmplast_reserve.original_functions'),/permission denied/)
  await assert.rejects(db.query('select _farmplast_reserve.assert_writable()'),/permission denied/)
 }finally{await db.close()}
})

test('synthetic active mode preserves the original allocator behavior and exact saved definitions can be restored',async()=>{
 const {db,freeRequest}=await preparedFixture()
 try{
  const original=await definitions(db)
  await db.exec(standbyWriteGuardSql('2026-12-06T20:00:00Z'))
  const before=await seq(db)
  await db.exec("update _farmplast_reserve.state set mode='active'")
  await asAdmin(db)
  const reused=await reserve(db)
  assert.equal(reused.check_number,freeRequest.check_number)
  const issued=await legacy(db,employee,'2026-12-01','2026-12-07')
  assert.equal(issued.check_number,Number(before.last_value)+1)
  assert.equal(issued.status,'draft')
  await db.exec('reset role')
  for(const {definition} of original)await db.exec(definition)
  assert.deepEqual(await definitions(db),original)
 }finally{await db.close()}
})
