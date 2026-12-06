import assert from 'node:assert/strict'
import {readFile} from 'node:fs/promises'
import test from 'node:test'
import {fixture,admin,otherAdmin,worker,employee,employee3,asAdmin,row,reserve,stage,confirm,cancel,legacy,manual,snapshot} from './fixtures/checkPrintDb.mjs'

const [archiveSql,filterSql]=await Promise.all([
  readFile(new URL('../../supabase/migrations/20261206050024_printed_checks_archive.sql',import.meta.url),'utf8'),
  readFile(new URL('../../supabase/migrations/20261206052540_printed_checks_default_filter.sql',import.meta.url),'utf8'),
])
const list=(db,search='',status='all',offset=0,limit=25)=>row(db.query('select list_printed_checks($1,$2,$3,$4) as result',[search,status,offset,limit])).then(reply=>reply.result)
const details=(db,id)=>row(db.query('select get_printed_check_details($1) as result',[id])).then(reply=>reply.result)
const allRecords=async db=>({
  ...await snapshot(db),
  reservations:(await db.query('select * from check_print_reservations order by request_id')).rows,
  voids:(await db.query('select * from manual_check_voids order by manual_check_id')).rows,
  freeNumbers:(await db.query('select * from farmplast_check_print_private.free_numbers order by check_number')).rows,
  claims:(await db.query('select * from farmplast_check_print_private.payroll_claims order by employee_id,period_start,period_end')).rows,
})

test('default Printed checks list/search/count/pages omit nonprinted history while explicit history and every original number remain intact',async()=>{
  const db=await fixture()
  try {
    await db.exec(`reset role;create table employee_companies(id uuid primary key,company_name text);
      alter table employees add first_name text,add last_name text,add employee_number integer,add pay_type text,
       add employer_form text,add company_id uuid,add company_name text;
      update employees set first_name='Archive Owner',last_name='Worker',employee_number=101,pay_type='hourly',employer_form='W2';`)
    await db.exec(archiveSql)
    await asAdmin(db)
    const issued=await reserve(db)
    await stage(db,issued.request_id,{...manual(),payee:'Printed vendor'})
    const issuedReceipt=await confirm(db,issued.request_id)
    const voided=await reserve(db)
    await stage(db,voided.request_id,{...manual(),payee:'Voided vendor'})
    const voidReceipt=await confirm(db,voided.request_id)
    await db.query('select void_manual_check($1,$2)',[voidReceipt.check.id,'Preserve original canceled check number'])
    const reprint=await legacy(db,employee3)
    await db.query("update payroll_checks set status='reprint' where id=$1",[reprint.id])
    await asAdmin(db,otherAdmin)
    const pending=await reserve(db)
    await stage(db,pending.request_id,{...manual(),payee:'Pending vendor'})
    const unused=await reserve(db)
    const canceled=await reserve(db)
    await cancel(db,canceled.request_id)
    await asAdmin(db)
    assert.equal((await list(db)).count,8,'Fixture applies the original all-status archive before the correction')
    await db.exec('reset role')
    const before=await allRecords(db)
    await db.exec(filterSql)
    assert.deepEqual(await allRecords(db),before,'The correction must never update/delete checks, payments, numbers, audit, claims, or sequence')
    await asAdmin(db)
    const defaultPage=await row(db.query('select list_printed_checks() as result')).then(reply=>reply.result)
    assert.equal(defaultPage.count,4)
    assert.equal(defaultPage.rows.every(item=>['printed','printing'].includes(item.status)),true)
    assert.equal(defaultPage.rows.some(item=>item.request_id===pending.request_id&&item.can_confirm),true)
    assert.equal(defaultPage.rows.some(item=>item.check_id===issuedReceipt.check.id),true)
    assert.equal(defaultPage.rows.some(item=>[unused.request_id,canceled.request_id].includes(item.request_id)),false)
    assert.equal((await list(db,'vendor')).count,3,'Name searches count only printed and pending checks')
    assert.equal((await list(db,'Voided vendor')).count,0)
    assert.deepEqual((await list(db,`#000${voidReceipt.check.check_number}`)).rows,[])
    assert.equal((await list(db,String(reprint.check_number))).count,0)
    assert.equal((await list(db,'Archive Owner Worker')).count,1,'Draft, VOID and raw reprint employee matches cannot leak into the default name search')
    const pages=[]
    for(let offset=0;offset<4;offset++) {
      const page=await list(db,'','all',offset,1)
      assert.equal(page.count,4)
      assert.equal(page.rows.length,1)
      pages.push(page.rows[0].archive_id)
    }
    assert.equal(new Set(pages).size,4)
    assert.deepEqual((await list(db,'','all',4,1)).rows,[])
    assert.equal((await list(db,'','void')).count,2,'Explicit legacy history queries remain available')
    assert.equal((await list(db,'','draft')).count,1)
    assert.equal((await list(db,'','reprint')).count,1)
    assert.equal((await list(db,String(voidReceipt.check.check_number),'void')).rows[0].check_id,voidReceipt.check.id)
    const freshVoid=await details(db,`manual:${voidReceipt.check.id}`)
    assert.equal(freshVoid.row.status,'void')
    assert.equal(freshVoid.row.can_confirm,false)
    assert.equal(freshVoid.check.void_record[0].reason,'Preserve original canceled check number')
    assert.equal(freshVoid.reservation.confirmed_by,admin)
    await asAdmin(db,worker)
    await assert.rejects(list(db),/Administrator access/)
    await db.exec('reset role;set role anon')
    await assert.rejects(list(db),/permission denied/)
    await db.exec('reset role')
    assert.deepEqual(await allRecords(db),before,'Viewing and explicit history lookup must remain read-only too')
    assert.ok(before.checks.some(check=>check.employee_id===employee&&check.check_number===12770&&check.status==='void'))
  } finally {await db.close()}
})
