import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import test from 'node:test'
import {
  admin,otherAdmin,worker,employee,employee2,employee3,fixture,asAdmin,row,reserve,stage,confirm,cancel,reservation,legacy,manual,payroll,paSnapshot,snapshot,
} from './fixtures/checkPrintDb.mjs'

const archiveSql = await readFile(new URL('../../supabase/migrations/20261206050024_printed_checks_archive.sql',import.meta.url),'utf8')
const company = '40000000-0000-4000-8000-000000000001'
const list = (db,search='',status='all',offset=0,limit=25) => row(db.query('select list_printed_checks($1,$2,$3,$4) as result',[search,status,offset,limit])).then(result=>result.result)
const details = (db,id) => row(db.query('select get_printed_check_details($1) as result',[id])).then(result=>result.result)
const confirmArchived = (db,id) => row(db.query('select confirm_archived_check_printed($1) as result',[id])).then(result=>result.result)

async function archiveFixture() {
  const db = await fixture()
  await db.exec(`reset role;
    create table employee_companies(id uuid primary key,company_name text not null);
    insert into employee_companies values('${company}','Current Plastics LLC');
    alter table employees add first_name text,add last_name text,add employee_number integer,add pay_type text,add employer_form text,
      add company_id uuid references employee_companies(id),add company_name text;
    update employees set first_name='Alice',last_name='Archive',employee_number=101,pay_type='hourly',employer_form='W2' where id='${employee}';
    update employees set first_name='Brenda',last_name='Member',employee_number=102,pay_type='hourly',employer_form='Other',company_id='${company}' where id='${employee2}';
    update employees set first_name='Third',last_name='Employee',employee_number=103,pay_type='hourly',employer_form='W2' where id='${employee3}';`)
  await asAdmin(db)
  const historic = await reserve(db)
  await stage(db,historic.request_id,{...manual(),payee:'Before archive vendor',amount_cents:500})
  const historicReceipt = await confirm(db,historic.request_id)
  await db.exec('reset role')
  const before = await snapshot(db)
  const oldReservations = (await db.query('select to_jsonb(r) as value from check_print_reservations r order by request_id')).rows
  await db.exec(archiveSql)
  assert.deepEqual(await snapshot(db),before,'Archive migration must leave every financial row, employee and sequence unchanged')
  assert.deepEqual((await db.query("select to_jsonb(r)-'confirmed_by'-'confirmed_at' as value from check_print_reservations r order by request_id")).rows,oldReservations)
  assert.equal((await row(db.query('select confirmed_by,confirmed_at from check_print_reservations where request_id=$1',[historic.request_id]))).confirmed_by,null,'Old confirmation audit is never invented')
  await asAdmin(db)
  return {db,historic,historicReceipt}
}

test('archive unifies all issued statuses and all-admin staged attempts, excluding unused and canceled reservations',async()=>{
  const {db,historicReceipt} = await archiveFixture()
  try {
    const reprint = await legacy(db,employee3)
    await db.query("update payroll_checks set status='reprint' where id=$1",[reprint.id])
    const voided = await reserve(db)
    await stage(db,voided.request_id,manual())
    const voidReceipt = await confirm(db,voided.request_id)
    await db.query('select void_manual_check($1,$2)',[voidReceipt.check.id,'Synthetic void reason'])
    const unused = await reserve(db)
    const canceled = await reserve(db)
    await stage(db,canceled.request_id,manual())
    await cancel(db,canceled.request_id)
    await asAdmin(db,otherAdmin)
    const pending = await reserve(db)
    await stage(db,pending.request_id,{...manual(),payee:'Other administrator pending'})
    await asAdmin(db)
    const archive = await list(db)
    assert.equal(archive.count,8)
    assert.deepEqual([...new Set(archive.rows.map(item=>item.status))].sort(),['draft','printed','printing','reprint','void'])
    assert.equal(archive.rows.find(item=>item.request_id===pending.request_id).can_confirm,true)
    assert.equal(archive.rows.some(item=>[unused.request_id,canceled.request_id].includes(item.request_id)),false)
    assert.equal((await db.query('select * from check_print_reservations where request_id=$1',[pending.request_id])).rows.length,0,'Shared archive must not widen owner-only table RLS')
    assert.equal(archive.rows.filter(item=>item.can_confirm).length,1)
    assert.equal(archive.rows.find(item=>item.check_id===historicReceipt.check.id).status,'printed')
    assert.equal((await list(db,'','draft')).count,1)
    assert.equal((await list(db,'','void')).count,2)
    assert.equal((await list(db,'','reprint')).count,1)
    const voidDetails = await details(db,`manual:${voidReceipt.check.id}`)
    assert.equal(voidDetails.check.void_record[0].reason,'Synthetic void reason')
    assert.equal(voidDetails.row.status,'void')
    assert.equal(voidDetails.row.can_confirm,false)
    assert.equal(voidDetails.reservation.confirmed_by,admin)
    const pendingDetails = await details(db,`reservation:${pending.request_id}`)
    assert.equal(pendingDetails.row.payee,'Other administrator pending')
    assert.equal(pendingDetails.reservation.created_by,otherAdmin)
    assert.equal(pendingDetails.check,null)
    await assert.rejects(details(db,`reservation:${unused.request_id}`),/never staged/)
    await assert.rejects(details(db,`reservation:${canceled.request_id}`),/canceled/)
  } finally { await db.close() }
})

test('number search is exact with # and leading zeros; name/company search treats wildcards and punctuation literally',async()=>{
  const {db} = await archiveFixture()
  try {
    const special = await reserve(db)
    await stage(db,special.request_id,{...manual(),payee:"Literal %_* O'Neil"})
    const issued = await confirm(db,special.request_id)
    assert.equal((await list(db,`#000${issued.check.check_number}`)).rows[0].check_id,issued.check.id)
    assert.equal((await list(db,String(issued.check.check_number).slice(0,-1))).count,0,'A numeric prefix must never match a different number')
    assert.equal((await list(db,'#00012765')).count,1)
    assert.equal((await list(db,'0')).count,0)
    assert.equal((await list(db,'9999999999999999999999999999')).count,0)
    assert.equal((await list(db,"%_* o'NEIL")).rows[0].check_id,issued.check.id)
    assert.equal((await list(db,'%')).count,1)
    assert.equal((await list(db,"' or true --")).count,0)
    const grouped = await reserve(db,crypto.randomUUID(),'payroll')
    const payload = payroll([employee,employee2])
    payload.display.row = {fullName:'Frozen Plastics LLC',grouped_company:true,employee:{company_name:'Frozen Plastics LLC'},
      grouped_items:[{employee:{first_name:'Original',last_name:'Component'}}]}
    await stage(db,grouped.request_id,payload)
    assert.equal((await list(db,'Frozen Plastics')).rows[0].request_id,grouped.request_id)
    assert.equal((await list(db,'original component')).rows[0].request_id,grouped.request_id)
    const receipt = await confirmArchived(db,grouped.request_id)
    await db.exec('reset role')
    await db.query("update employee_companies set company_name='Changed company' where id=$1",[company])
    await asAdmin(db)
    const found = (await list(db,'Frozen Plastics')).rows[0]
    assert.equal(found.check_id,receipt.check.id)
    assert.equal(found.payee,'Frozen Plastics LLC')
    assert.equal(found.company,'Frozen Plastics LLC')
    assert.equal((await list(db,'Alice Archive')).rows.some(item=>item.check_id===receipt.check.id),true,'Company owner name remains searchable too')
  } finally { await db.close() }
})

test('pagination has no 1000-row archive cap and returns stable newest-first pages with accurate totals',async()=>{
  const {db} = await archiveFixture()
  try {
    await db.exec('reset role')
    await db.exec(`insert into payroll_checks(check_number,employee_id,pay_period_start,pay_period_end,gross_pay,net_pay,status,created_at)
      select n,'${employee3}','2024-01-01','2024-01-07',100,90,'printed','2026-12-05T16:00:00Z' from generate_series(16000,17024) n;`)
    const before = await snapshot(db)
    await asAdmin(db)
    const first = await list(db,'','all',0,100)
    assert.equal(first.count,1030)
    const all = []
    for(let offset=0;offset<first.count;offset+=100) {
      const page = await list(db,'','all',offset,100)
      assert.equal(page.count,first.count)
      assert.ok(page.rows.length<=100)
      all.push(...page.rows)
    }
    assert.equal(all.length,1030)
    assert.equal(new Set(all.map(item=>item.archive_id)).size,1030)
    const bulk = all.filter(item=>item.check_number>=16000)
    assert.equal(bulk[0].check_number,17024)
    assert.equal(bulk.at(-1).check_number,16000)
    const empty = await list(db,'','all',2000,100)
    assert.equal(empty.count,1030)
    assert.deepEqual(empty.rows,[])
    assert.deepEqual(await list(db,'','all',1000,25),await list(db,'','all',1000,25))
    await db.exec('reset role')
    assert.deepEqual(await snapshot(db),before,'Search, pagination and details are read-only and cannot consume a number')
  } finally { await db.close() }
})

test('individual Other payroll lists the frozen bank company payee while original member names remain searchable',async()=>{
  const {db} = await archiveFixture()
  try {
    const pending = await reserve(db,crypto.randomUUID(),'payroll')
    const payload = payroll([employee2])
    payload.display.row={fullName:'Original Brenda Member',grouped_company:false,employee:{
      first_name:'Original Brenda',last_name:'Member',employer_form:'Other',company_name:'Original Plastics LLC'}}
    await stage(db,pending.request_id,payload)
    const staged = (await list(db,'Original Brenda Member')).rows[0]
    assert.equal(staged.request_id,pending.request_id)
    assert.equal(staged.payee,'Original Plastics LLC','Pending recipient must match the bank check, not the member name')
    await db.exec('reset role')
    await db.query("update employees set first_name='Renamed',last_name='Current member',company_name='Different current company' where id=$1",[employee2])
    await asAdmin(db,otherAdmin)
    const receipt = await confirmArchived(db,pending.request_id)
    const saved = (await list(db,'Original Brenda Member')).rows[0]
    assert.equal(saved.check_id,receipt.check.id)
    assert.equal(saved.payee,'Original Plastics LLC')
    assert.equal(saved.company,'Original Plastics LLC')
    assert.equal((await details(db,`payroll:${receipt.check.id}`)).row.payee,'Original Plastics LLC')
  } finally { await db.close() }
})

test('central confirmation is cross-admin, audited, atomic and idempotent without weakening owner-only RPCs',async()=>{
  const {db} = await archiveFixture()
  try {
    const pending = await reserve(db)
    await stage(db,pending.request_id,manual())
    await asAdmin(db,otherAdmin)
    await assert.rejects(confirm(db,pending.request_id),/another user/)
    await assert.rejects(stage(db,pending.request_id,manual()),/another user/)
    await assert.rejects(cancel(db,pending.request_id),/another user/)
    await db.query("select set_config('farmplast.check_print_request',$1,false)",[pending.request_id])
    await assert.rejects(db.query('insert into payroll_checks(check_number,employee_id,pay_period_start,pay_period_end,status) values($1,$2,$3,$4,$5)',[pending.check_number,employee,'2026-01-01','2026-01-07','draft']),/reserved or already confirmed/)
    const receipt = await confirmArchived(db,pending.request_id)
    assert.equal(receipt.check.check_number,pending.check_number)
    assert.equal(receipt.check.created_by,admin,'Shared confirmation must retain the original preparer')
    const recovered = await details(db,`reservation:${pending.request_id}`)
    assert.equal(recovered.row.archive_id,`manual:${receipt.check.id}`)
    assert.equal(recovered.reservation.status,'confirmed')
    assert.equal(recovered.reservation.created_by,admin)
    assert.equal(recovered.reservation.confirmed_by,otherAdmin)
    assert.ok(recovered.reservation.confirmed_at)
    assert.deepEqual(recovered.reservation.receipt,receipt,'A lost confirmation response can recover the original receipt by request UUID')
    const audit = [recovered.reservation.confirmed_by,Date.parse(recovered.reservation.confirmed_at)]
    await asAdmin(db)
    assert.deepEqual(await confirm(db,pending.request_id),receipt)
    assert.deepEqual(await confirmArchived(db,pending.request_id),receipt)
    assert.deepEqual((await Promise.all(Array.from({length:4},()=>confirmArchived(db,pending.request_id)))),Array.from({length:4},()=>receipt))
    const confirmed = await reservation(db,pending.request_id)
    assert.deepEqual([confirmed.confirmed_by,new Date(confirmed.confirmed_at).getTime()],audit,'First confirmer and timestamp must never be overwritten by retries')
    await assert.rejects(cancel(db,pending.request_id),/confirmed check/)
    const unused = await reserve(db)
    await assert.rejects(confirmArchived(db,unused.request_id),/Only a staged print/)
    await stage(db,unused.request_id,manual())
    await cancel(db,unused.request_id)
    await assert.rejects(confirmArchived(db,unused.request_id),/canceled/)
  } finally { await db.close() }
})

test('shared payroll confirmation reuses PA/employment guards and rolls back receipt/audit on late financial failure',async()=>{
  const {db} = await archiveFixture()
  try {
    const pending = await reserve(db,crypto.randomUUID(),'payroll')
    const payload = payroll()
    payload.tax_snapshot=paSnapshot();payload.payments[0].tax_snapshot=paSnapshot()
    await stage(db,pending.request_id,payload)
    await db.exec('reset role')
    await db.exec(`create function fixture_archive_payment_failure() returns trigger language plpgsql as $$begin raise exception 'Synthetic late archive failure';end$$;
      create trigger fixture_archive_payment_failure before insert on employee_payments for each row execute function fixture_archive_payment_failure();`)
    const before = await snapshot(db)
    await asAdmin(db,otherAdmin)
    await assert.rejects(confirmArchived(db,pending.request_id),/Synthetic late archive failure/)
    const recovered = await details(db,`reservation:${pending.request_id}`)
    assert.equal(recovered.reservation.status,'printing')
    assert.equal(recovered.reservation.confirmed_by,null)
    assert.equal(recovered.reservation.confirmed_at,null)
    assert.equal(recovered.reservation.receipt,null)
    await db.exec('reset role')
    assert.deepEqual(await snapshot(db),before)
    await db.exec('drop trigger fixture_archive_payment_failure on employee_payments;drop function fixture_archive_payment_failure()')
    await asAdmin(db,otherAdmin)
    const receipt = await confirmArchived(db,pending.request_id)
    assert.equal(receipt.check.status,'printed')
    assert.deepEqual(receipt.check.tax_snapshot,payload.tax_snapshot)
    assert.deepEqual(receipt.payments[0].tax_snapshot,payload.payments[0].tax_snapshot)
    const saved = await details(db,`payroll:${receipt.check.id}`)
    assert.equal(saved.row.pay_date,payload.pay_date)
    assert.equal(saved.row.amount,payload.net_pay)
    assert.equal(saved.payments.length,1)
    assert.equal(saved.employee.first_name,'Alice')
    assert.equal(Object.hasOwn(saved.employee,'last_payment_amount'),false,'Archive must expose only the necessary identity fields')
    assert.equal(saved.reservation.confirmed_by,otherAdmin)
  } finally { await db.close() }
})

test('legacy detail dates use matching saved payments, never today’s tax calculations or unrelated company payments',async()=>{
  const {db} = await archiveFixture()
  try {
    const historical = await legacy(db,employee3)
    await db.exec('reset role')
    await db.query("update payroll_checks set status='printed',printed_at='2026-12-06T04:00:00Z' where id=$1",[historical.id])
    await db.query("insert into employee_payments(employee_id,period_start,period_end,total_labor,employee_tax,net_pay,paid_at) values($1,'2026-01-01','2026-01-07',100,10,90,'2026-12-04T05:30:00Z')",[employee3])
    await db.query("insert into employee_payments(employee_id,period_start,period_end,total_labor,employee_tax,net_pay,paid_at) values($1,'2026-01-01','2026-01-07',1000,100,900,'2026-12-05T20:00:00Z')",[employee2])
    await asAdmin(db)
    const before = await details(db,`payroll:${historical.id}`)
    assert.equal(before.row.pay_date,'2026-12-04')
    assert.equal(before.payments.length,1)
    assert.equal(before.payments[0].employee_id,employee3)
    assert.equal(before.reservation,null)
    assert.equal(Number(before.check.net_pay),90)
    assert.equal(before.row.amount,90)
    // A later unused draft for the same old week can have identical amounts.
    // Its date must come from its own record, not the older legitimate payment.
    for(const status of ['draft','void','reprint']) {
      const unused = await legacy(db,employee3)
      await db.query("update payroll_checks set printed_at='2026-12-06T04:00:00Z' where id=$1",[unused.id])
      if(status==='void') await db.query('select void_payroll_check($1)',[unused.id])
      else if(status==='reprint') await db.query("update payroll_checks set status='reprint' where id=$1",[unused.id])
      const archived = (await list(db,String(unused.check_number))).rows[0]
      assert.equal(archived.status,status)
      assert.equal(archived.pay_date,'2026-12-05',`${status} must not borrow the older printed check payment date`)
      assert.equal((await details(db,`payroll:${unused.id}`)).row.pay_date,'2026-12-05')
    }
  } finally { await db.close() }
})

test('all archive RPCs require a signed-in actual administrator and private writers stay inaccessible',async()=>{
  const {db,historicReceipt} = await archiveFixture()
  try {
    await asAdmin(db,worker)
    await assert.rejects(list(db),/Administrator access/)
    await assert.rejects(details(db,`manual:${historicReceipt.check.id}`),/Administrator access/)
    await assert.rejects(confirmArchived(db,crypto.randomUUID()),/Administrator access/)
    await db.exec("set test.uid=''")
    await assert.rejects(list(db),/Administrator access/)
    for(const role of ['anon','service_role']) {
      await db.exec(`reset role;set role ${role}`)
      await assert.rejects(list(db),/permission denied/)
      await assert.rejects(details(db,`manual:${historicReceipt.check.id}`),/permission denied/)
      await assert.rejects(confirmArchived(db,crypto.randomUUID()),/permission denied/)
    }
    await asAdmin(db)
    await assert.rejects(db.query('select farmplast_check_print_private.finalize_print($1)',[crypto.randomUUID()]),/permission denied/)
    await assert.rejects(db.query('select * from farmplast_check_print_private.archive_rows()'),/permission denied/)
    await assert.rejects(db.query('update check_print_reservations set confirmed_by=$1',[admin]),/permission denied/)
    for(const args of [['','all',-1,25],['','all',0,0],['','all',0,101],['','unknown',0,25],['x'.repeat(201),'all',0,25]]) await assert.rejects(list(db,...args),/valid check archive/)
    await assert.rejects(details(db,'manual:invalid'),/Select a saved or staged/)
    await assert.rejects(details(db,`manual:${crypto.randomUUID()}`),/not found/)
  } finally { await db.close() }
})
