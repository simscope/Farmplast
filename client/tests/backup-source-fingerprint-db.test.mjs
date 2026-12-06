import assert from 'node:assert/strict'
import test from 'node:test'
import {fixture,seq,employee} from './fixtures/checkPrintDb.mjs'
import {PAYROLL_BACKUP_SCHEMAS,schemaFingerprintSql,tableDigestSql,sequenceStatesSql,sourceFingerprint} from '../../backup/monthly-payroll.mjs'

test('source fingerprints are repeatable, notice rows/DDL/function/policy/sequence changes and never allocate a check number',async()=>{
 const db=await fixture()
 try{
  await db.exec('reset role')
  const inspect=async()=>{
   const tables=(await db.query(tableDigestSql(PAYROLL_BACKUP_SCHEMAS))).rows[0].coalesce
   const sequences=(await db.query(sequenceStatesSql(PAYROLL_BACKUP_SCHEMAS))).rows[0].coalesce
   const schema=(await db.query(schemaFingerprintSql(PAYROLL_BACKUP_SCHEMAS))).rows[0].md5
   return {schema,hash:sourceFingerprint({schemas:PAYROLL_BACKUP_SCHEMAS,tables,sequences,schema})}
  }
  const before=await seq(db),one=await inspect(),two=await inspect()
  assert.deepEqual(two,one)
  assert.deepEqual(await seq(db),before,'Every fingerprint probe must leave last_value/is_called unchanged')
  await db.query('update employees set last_payment_amount=1 where id=$1',[employee])
  const rowsChanged=await inspect();assert.notEqual(rowsChanged.hash,two.hash);assert.equal(rowsChanged.schema,two.schema)
  await db.exec('create function public.fingerprint_probe() returns integer language sql as $$select 1$$')
  const functionAdded=await inspect();assert.notEqual(functionAdded.schema,rowsChanged.schema)
  await db.exec('create or replace function public.fingerprint_probe() returns integer language sql as $$select 2$$')
  const functionChanged=await inspect();assert.notEqual(functionChanged.schema,functionAdded.schema)
  await db.exec('create policy fingerprint_policy on payroll_checks for select to anon using(false)')
  const policy=await inspect();assert.notEqual(policy.schema,functionChanged.schema)
  await db.exec("create type public.fingerprint_enum as enum('first');")
  const enumAdded=await inspect()
  await db.exec("alter type public.fingerprint_enum add value 'second';")
  const enumChanged=await inspect();assert.notEqual(enumAdded.schema,enumChanged.schema)
  // Synthetic fixture mutation simulates an allocator change; the probe itself
  // only SELECTs state and never calls nextval/setval.
  await db.query('select setval(\'public.payroll_checks_check_number_seq\',$1,true)',[Number(before.last_value)+1])
  const advanced=await seq(db),sequenceChanged=await inspect()
  assert.notEqual(sequenceChanged.hash,enumChanged.hash);assert.equal(sequenceChanged.schema,enumChanged.schema)
  assert.deepEqual(await seq(db),advanced)
 }finally{await db.close()}
})
