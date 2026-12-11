import assert from 'node:assert/strict'
import test from 'node:test'
import {PGlite} from '@electric-sql/pglite'
import {originalPrintFixture,stageV2,claim,batch,originalState} from './fixtures/checkOriginalDb.mjs'
import {admin,otherAdmin,worker,employee,employee2,employee3,asAdmin,row,reserve,stage as oldStage,confirm,cancel,reservation,manual,payroll,paSnapshot} from './fixtures/checkPrintDb.mjs'
import {standbyWriteGuardSql,PAYROLL_BACKUP_SCHEMAS} from '../../backup/monthly-payroll.mjs'

const newManual=async db=>{const r=await reserve(db);await stageV2(db,r.request_id,manual());return r}
const newPayroll=async(db,ids=[employee])=>{const r=await reserve(db,crypto.randomUUID(),'payroll');await stageV2(db,r.request_id,payroll(ids));return r}
const cash=(db,id=employee,start='2026-11-23',end='2026-11-29')=>db.query('insert into employee_payments(employee_id,period_start,period_end,total_labor,net_pay) values($1,$2,$3,100,90)',[id,start,end])
const directCheck=(db,num,id=employee,start='2026-11-23',end='2026-11-29')=>db.query('insert into payroll_checks(check_number,employee_id,pay_period_start,pay_period_end,status) values($1,$2,$3,$4,$5)',[num,id,start,end,'draft'])

test('cutover preserves every financial row, folds canceled legacy duplicates, and consumes old originals without posting them',async()=>{
 const {db,historic}=await originalPrintFixture({pending:true})
 try{
  const state=await originalState(db)
  const numbers=new Set([...state.checks,...state.manual,...state.reservations,...state.free].map(r=>r.check_number))
  assert.deepEqual(state.registry.map(r=>r.check_number),[...numbers].sort((a,b)=>a-b))
  assert.equal(state.registry.find(r=>r.check_number===historic.reserved.check_number).request_id,historic.reserved.request_id)
  for(const r of [historic.manual,historic.payroll]){
   const saved=await reservation(db,r.request_id)
   assert.equal(saved.status,'printing');assert.equal(saved.print_contract_version,1)
   assert.ok(saved.original_print_attempt);assert.ok(saved.original_print_claimed_at)
   assert.equal((await claim(db,r.request_id)).granted,false)
  }
  const before=await originalState(db)
  await asAdmin(db,otherAdmin)
  await assert.rejects(confirm(db,historic.manual.request_id),/another user/)
  const oldManual=(await row(db.query('select confirm_archived_check_printed($1) value',[historic.manual.request_id]))).value
  assert.equal(oldManual.check.check_number,historic.manual.check_number)
  await asAdmin(db)
  const oldPayroll=await confirm(db,historic.payroll.request_id)
  assert.equal(oldPayroll.check.check_number,historic.payroll.check_number)
  assert.equal(oldPayroll.payments.length,1)
  assert.equal((await claim(db,historic.payroll.request_id)).granted,false)
  assert.equal((await originalState(db)).checks.length,before.checks.length+1)
  await stageV2(db,historic.reserved.request_id,manual())
  assert.equal((await claim(db,historic.reserved.request_id)).granted,true)
 }finally{await db.close()}
})

test('all allocations are globally unique, idempotent and permanently burned after any cancellation, void or sequence rewind',async()=>{
 const {db,historic}=await originalPrintFixture({pending:true})
 try{
  const ids=Array.from({length:20},()=>crypto.randomUUID())
  const allocated=await Promise.all(ids.map((id,i)=>reserve(db,id,i%2?'manual':'payroll')))
  assert.equal(new Set(allocated.map(r=>r.check_number)).size,20)
  assert.deepEqual(await reserve(db,ids[0],'payroll'),allocated[0])
  for(const r of allocated)await cancel(db,r.request_id)
  const after=await reserve(db)
  assert.ok(after.check_number>Math.max(...allocated.map(r=>r.check_number)))
  await cancel(db,after.request_id)
  await db.exec('reset role')
  await db.query("select setval('payroll_checks_check_number_seq',$1,false)",[historic.canceled.check_number])
  await asAdmin(db)
  const rewound=await reserve(db)
  assert.ok(rewound.check_number>after.check_number,'The permanent registry, rather than sequence position or status, owns uniqueness')
  await db.exec('reset role')
  for(const sql of ['delete from farmplast_check_print_private.number_registry','update farmplast_check_print_private.number_registry set check_number=999999','truncate farmplast_check_print_private.number_registry'])
   await assert.rejects(db.exec(sql),/permanent/)
  await assert.rejects(db.query('insert into check_print_reservations(request_id,kind,check_number,created_by) values($1,$2,$3,$4)',[crypto.randomUUID(),'manual',historic.canceled.check_number,admin]),/duplicate key/)
 }finally{await db.close()}
})

test('an original is first-wins, retries never regrant, confirmation is exact and idempotent, and canceled paper never frees its serial',async()=>{
 const {db}=await originalPrintFixture()
 try{
  const r=await reserve(db)
  await assert.rejects(claim(db,r.request_id),/Stage the current/)
  await assert.rejects(oldStage(db,r.request_id,manual()),/Refresh the application/)
  const staged=await stageV2(db,r.request_id,manual())
  assert.equal(staged.print_contract_version,2)
  const unclaimedArchive=(await row(db.query('select get_printed_check_details($1) value',[`reservation:${r.request_id}`]))).value
  assert.equal(unclaimedArchive.row.can_confirm,false,'Staging alone is not evidence that an original was opened')
  await assert.rejects(confirm(db,r.request_id),/original-print permission/)
  await assert.rejects(db.query('select confirm_archived_check_printed($1)',[r.request_id]),/original-print permission/)
  const attempt=crypto.randomUUID()
  const permit=await claim(db,r.request_id,attempt)
  assert.equal(permit.granted,true);assert.equal(permit.attempt_id,attempt)
  assert.equal(permit.reservation.check_number,r.check_number)
  assert.equal(permit.reservation.original_print_attempt,attempt)
  assert.deepEqual(permit.reservation.payload,staged.payload)
  const claimedArchive=(await row(db.query('select get_printed_check_details($1) value',[`reservation:${r.request_id}`]))).value
  assert.equal(claimedArchive.row.can_confirm,true)
  assert.equal((await claim(db,r.request_id,attempt)).granted,false,'Even a lost response cannot regrant the original')
  assert.equal((await claim(db,r.request_id)).granted,false)
  await assert.rejects(stageV2(db,r.request_id,{...manual(),amount_cents:1}),/already frozen/)
  const receipt=await confirm(db,r.request_id)
  assert.deepEqual(await confirm(db,r.request_id),receipt)
  assert.equal(receipt.check.check_number,r.check_number)
  assert.equal(receipt.check.payee,staged.payload.payee)
  assert.equal(Number(receipt.check.amount_cents),staged.payload.amount_cents)
  const canceled=await newManual(db)
  await claim(db,canceled.request_id)
  const saved=await cancel(db,canceled.request_id)
  assert.ok(saved.original_print_attempt)
  assert.deepEqual(await cancel(db,canceled.request_id),saved)
  assert.equal((await claim(db,canceled.request_id)).granted,false)
  assert.notEqual((await reserve(db)).check_number,canceled.check_number)
  await assert.rejects(confirm(db,canceled.request_id),/canceled number/)
 }finally{await db.close()}
})

test('batch claims are atomic, reject malformed/foreign payloads, and concurrent or response-loss retries grant exactly once',async()=>{
 const {db}=await originalPrintFixture()
 try{
  const a=await newManual(db),b=await newManual(db),c=await newManual(db)
  const requests=[a,b].map(r=>({request_id:r.request_id,attempt_id:crypto.randomUUID()}))
  await assert.rejects(batch(db,[requests[0],requests[0]]),/valid and unique/)
  await assert.rejects(batch(db,[{request_id:a.request_id,attempt_id:null}]),/valid and unique/)
  await asAdmin(db,otherAdmin)
  const foreign=await newManual(db)
  await asAdmin(db)
  await assert.rejects(batch(db,[requests[0],{request_id:foreign.request_id,attempt_id:crypto.randomUUID()}]),/another user/)
  assert.equal((await reservation(db,a.request_id)).original_print_attempt,null,'Failure cannot consume earlier members')
  const competing=await Promise.all([batch(db,requests),batch(db,requests.map(r=>({...r,attempt_id:crypto.randomUUID()})))])
  assert.deepEqual(competing.map(r=>r.granted).sort(),[false,true])
  const won=competing.find(r=>r.granted)
  assert.equal(won.permits.length,2);assert.ok(won.permits.every(p=>p.granted))
  assert.equal((await batch(db,requests)).granted,false)
  const partial=await batch(db,[{request_id:a.request_id,attempt_id:crypto.randomUUID()},{request_id:c.request_id,attempt_id:crypto.randomUUID()}])
  assert.equal(partial.granted,false);assert.ok(partial.permits.every(p=>p.granted===false))
  assert.equal((await reservation(db,c.request_id)).original_print_attempt,null,'A used member never burns an unused batch member')
  assert.equal((await claim(db,c.request_id)).granted,true)
 }finally{await db.close()}
})

test('grouped payroll claims cover every employee; paid-period tombstones protect legacy rows and preserve legitimate cash flows',async()=>{
 const {db}=await originalPrintFixture()
 try{
  const group=await newPayroll(db,[employee,employee2])
  const overlap=await reserve(db,crypto.randomUUID(),'payroll')
  await assert.rejects(stageV2(db,overlap.request_id,payroll([employee2])),/Another print session/)
  await assert.rejects(cash(db,employee2),/reserved or confirmed/)
  await claim(db,group.request_id)
  const receipt=await confirm(db,group.request_id)
  assert.equal(receipt.payments.length,2)
  assert.deepEqual(receipt.payments.map(p=>p.employee_id),[employee,employee2])
  await assert.rejects(stageV2(db,overlap.request_id,payroll([employee2])),/already has a saved payment/)
  await cash(db,employee3)
  await db.query('update employee_payments set net_pay=80 where employee_id=$1 and period_start=$2',[employee3,'2026-11-23'])
  const cashAttempt=await reserve(db,crypto.randomUUID(),'payroll')
  await assert.rejects(stageV2(db,cashAttempt.request_id,payroll([employee3])),/already has a saved payment/)
  await assert.rejects(cash(db,employee3),/already has a saved payment/)
  const oldAttempt=await reserve(db,crypto.randomUUID(),'payroll')
  const oldPayload={...payroll(),pay_period_start:'2025-01-01',pay_period_end:'2025-01-07'}
  await assert.rejects(stageV2(db,oldAttempt.request_id,oldPayload),/already has a saved payment/)
  await db.exec('reset role')
  await db.query('delete from employee_payments where employee_id=$1',[employee3])
  await asAdmin(db)
  await assert.rejects(stageV2(db,cashAttempt.request_id,payroll([employee3])),/already has a saved payment/,'Deleting a legacy payment cannot erase the paid-period tombstone')
 }finally{await db.close()}
})

test('direct REST-style writes, caller-set GUCs, old production RPCs and historical ledger renumber/delete/mark paths cannot issue an original',async()=>{
 const {db}=await originalPrintFixture()
 try{
  const r=await newPayroll(db)
  const before=await originalState(db)
  await db.query("select set_config('farmplast.check_print_request',$1,false)",[r.request_id])
  for(const number of [r.check_number,12768,999999])await assert.rejects(directCheck(db,number),/current reserved original-print workflow/)
  await assert.rejects(db.query('select create_payroll_check($1,$2,$3,40,0,100,0,100,10,0,0,0,0,0,90)',[employee,'2026-12-01','2026-12-07']),/permission denied/)
  await assert.rejects(db.query('select issue_manual_check($1,$2,$3,$4,$5)',[crypto.randomUUID(),'Vendor','2026-12-05',100,'']),/permission denied/)
  await assert.rejects(db.query('select mark_payroll_check_printed(id) from payroll_checks limit 1'),/permission denied/)
  await assert.rejects(db.query('update payroll_checks set check_number=999999 where check_number=12768'),/cannot be changed/)
  await assert.rejects(db.query('update payroll_checks set employee_id=$1 where check_number=12768',[employee2]),/cannot be changed/)
  await assert.rejects(db.query("update payroll_checks set status='printed' where check_number=12769"),/legacy writer/)
  await assert.rejects(db.query('update payroll_checks set net_pay=1 where check_number=12768'),/legacy writer/)
  await db.exec('reset role')
  await assert.rejects(db.exec('delete from payroll_checks where check_number=12768'),/cannot be deleted/)
  await assert.rejects(db.exec('truncate payroll_checks cascade'),/permanent/)
  await assert.rejects(db.query('update check_print_reservations set original_print_attempt=$1,original_print_claimed_at=now() where request_id=$2',[crypto.randomUUID(),r.request_id]),/cannot be changed/)
  assert.deepEqual(await originalState(db),before)
  await asAdmin(db,worker)
  for(const operation of [()=>reserve(db),()=>stageV2(db,r.request_id,payroll()),()=>claim(db,r.request_id),()=>confirm(db,r.request_id)])await assert.rejects(operation(),/Administrator access/)
  for(const role of ['anon','service_role']){
   await db.exec(`reset role;set role ${role}`)
   await assert.rejects(claim(db,r.request_id),/permission denied/)
   await assert.rejects(db.exec('select * from farmplast_check_print_private.number_registry'),/permission denied/)
  }
  await asAdmin(db)
  await assert.rejects(db.exec('select * from farmplast_check_print_private.paid_period_registry'),/permission denied/)
 }finally{await db.close()}
})

test('failed PA validation and failed confirmation roll back all financial writes without recovering an already consumed original',async()=>{
 const {db}=await originalPrintFixture()
 try{
  const r=await reserve(db,crypto.randomUUID(),'payroll')
  const invalid={...payroll(),tax_snapshot:{...paSnapshot(),taxMeta:{isReady:false}},payments:payroll().payments.map(p=>({...p,tax_snapshot:{...paSnapshot(),taxMeta:{isReady:false}}}))}
  const before=await originalState(db)
  await assert.rejects(stageV2(db,r.request_id,invalid),/PA|tax|ready/i)
  assert.deepEqual(await originalState(db),before,'The validation subtransaction must not retain claims, paid tombstones or financial rows')
  await stageV2(db,r.request_id,payroll())
  await claim(db,r.request_id)
  await db.exec('reset role')
  await db.query('update employees set active=false where id=$1',[employee])
  await asAdmin(db)
  const failedBefore=await originalState(db)
  await assert.rejects(confirm(db,r.request_id),/not available/)
  assert.deepEqual(await originalState(db),failedBefore)
  assert.equal((await claim(db,r.request_id)).granted,false)
  await db.exec('reset role')
  await db.query('update employees set active=true where id=$1',[employee])
  await asAdmin(db)
  assert.equal((await confirm(db,r.request_id)).payments.length,1)
 }finally{await db.close()}
})

test('MSI standby fence covers every new mutation and restored private registries retain consumed originals and serials',async()=>{
 const {db}=await originalPrintFixture()
 let restored
 try{
  const r=await newManual(db),s=await reserve(db)
  await claim(db,r.request_id)
  await cancel(db,s.request_id)
  const before=await originalState(db)
  await db.exec('reset role')
  assert.ok(PAYROLL_BACKUP_SCHEMAS.includes('farmplast_check_print_private'))
  const dump=await db.dumpDataDir('none')
  restored=new PGlite({loadDataDir:dump})
  await asAdmin(restored)
  const restoredState=await originalState(restored)
  assert.deepEqual({...restoredState,sequence:null},{...before,sequence:null},'A physical restore must preserve every number/period/claim and private ACL')
  assert.ok(Number(restoredState.sequence.last_value)>=Number(before.sequence.last_value),'PostgreSQL may advance the WAL sequence cache on recovery, but must never rewind it')
  assert.equal((await claim(restored,r.request_id)).granted,false)
  assert.notEqual((await reserve(restored)).check_number,s.check_number)
  await db.exec(standbyWriteGuardSql('2026-12-11T21:00:00Z'))
  await asAdmin(db)
  for(const operation of [()=>reserve(db),()=>stageV2(db,s.request_id,manual()),()=>claim(db,r.request_id),()=>batch(db,[{request_id:r.request_id,attempt_id:crypto.randomUUID()}]),()=>confirm(db,r.request_id),()=>cancel(db,r.request_id)])
   await assert.rejects(operation(),/Payroll reserve is read-only/)
  assert.deepEqual(await originalState(db),before)
 }finally{await restored?.close();await db.close()}
})
