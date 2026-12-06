import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import crypto from 'node:crypto'
import {safeChild,sha256,encryptArchive,verifyArchive,decryptArchive,restoreListWithoutBootstrapSchemas,backupPeriod,
 PAYROLL_BUSINESS_SCHEMAS,PAYROLL_BACKUP_SCHEMAS,backupSchemas,assertPayrollSnapshotScope,sequenceStatesSql,payrollSequenceSafetySql,
 assertPayrollSequenceSafe,assertSequenceStatesMatch,assertBackupCompatibility} from './monthly-payroll.mjs'

test('encrypted backup round-trips and rejects changed ciphertext, tags and wrong keys',async t=>{
 const root=await fs.mkdtemp(path.join(os.tmpdir(),'farmplast-backup-test-'))
 t.after(async()=>{
  assert.ok(path.resolve(root).startsWith(path.resolve(os.tmpdir())+path.sep))
  assert.ok(path.basename(root).startsWith('farmplast-backup-test-'))
  await fs.rm(root,{recursive:true})
 })
 const bytes=crypto.randomBytes(2*1024*1024+17),key=crypto.randomBytes(32)
 const source=path.join(root,'source'),encrypted=path.join(root,'archive.enc'),restored=path.join(root,'restored')
 await fs.writeFile(source,bytes)
 await encryptArchive(source,encrypted,key)
 const digest=await sha256(source)
 await verifyArchive(encrypted,key,digest)
 await decryptArchive(encrypted,restored,key)
 assert.equal(await sha256(restored),digest)
 await assert.rejects(verifyArchive(encrypted,crypto.randomBytes(32),digest))
 await assert.rejects(verifyArchive(encrypted,key,'0'.repeat(64)),/checksum/)
 const original=await fs.readFile(encrypted)
 for(const offset of [0,30,original.length-1]){
  const tampered=Buffer.from(original);tampered[offset]^=1
  const file=path.join(root,'tampered-'+offset);await fs.writeFile(file,tampered)
  await assert.rejects(verifyArchive(file,key,digest))
 }
 await assert.rejects(encryptArchive(source,encrypted,key),/EEXIST/)
})

test('storage and staging paths cannot escape their assigned directory',()=>{
 const root=path.resolve('assigned-backup-directory')
 assert.equal(safeChild(root,'object.blob'),path.join(root,'object.blob'))
 assert.throws(()=>safeChild(root,'../outside'),/escapes/)
 assert.throws(()=>safeChild(root,'.'),/escapes/)
})

test('weekly periods use New York Mondays, ISO years and the correct daylight-saving boundary',()=>{
 assert.equal(backupPeriod(new Date('2026-11-17T23:00:00Z'),'weekly'),'2026-W47')
 assert.equal(backupPeriod(new Date('2026-11-23T04:59:59Z'),'weekly'),'2026-W47')
 assert.equal(backupPeriod(new Date('2026-11-23T05:00:00Z'),'weekly'),'2026-W48')
 assert.equal(backupPeriod(new Date('2027-01-01T12:00:00Z'),'weekly'),'2026-W53')
 assert.equal(backupPeriod(new Date('2027-01-04T05:00:00Z'),'weekly'),'2027-W01')
 assert.equal(backupPeriod(new Date('2026-07-06T04:00:00Z'),'weekly'),'2026-W28')
 assert.equal(backupPeriod(new Date('2026-11-17T23:00:00Z')),'2026-11')
})

test('offline bootstrap skips only the two already-created schemas, preserving data, functions, policies and other schemas',()=>{
 const list='10; 2615 1 SCHEMA - public postgres\n11; 2615 2 SCHEMA - extensions postgres\n12; 2615 3 SCHEMA - auth supabase_auth_admin\n13; 1255 4 FUNCTION public f() postgres\n14; 0 5 TABLE DATA public employees postgres\n15; 3256 6 POLICY public employees select_policy postgres\n16; 2615 7 SCHEMA - farmplast_check_print_private postgres\n17; 1255 8 FUNCTION farmplast_check_print_private archive_rows() postgres\n18; 0 9 TABLE DATA farmplast_check_print_private payroll_claims postgres\n19; 3256 10 POLICY farmplast_check_print_private payroll_claims internal_owner postgres\n20; 0 11 SEQUENCE SET public payroll_checks_check_number_seq postgres\n'
 assert.equal(restoreListWithoutBootstrapSchemas(list),list.split('\n').slice(2).join('\n'))
})

test('old runtime configs gain all required business schemas without losing configured extra schemas',()=>{
 const configured=['public','auth','storage','custom_payroll_private']
 const normalized=backupSchemas(configured)
 assert.ok(PAYROLL_BUSINESS_SCHEMAS.includes('farmplast_check_print_private'))
 assert.ok(PAYROLL_BACKUP_SCHEMAS.every(schema=>normalized.includes(schema)))
 assert.ok(normalized.includes('custom_payroll_private'))
 assert.deepEqual(configured,['public','auth','storage','custom_payroll_private'])
 assert.deepEqual(backupSchemas(normalized),normalized)
 assert.throws(()=>backupSchemas(['public','bad schema']),/Invalid.*scope/)
})

test('reservation snapshots are rejected if private claims or the free pool are omitted, including empty tables',()=>{
 const base=[{relation:'public.employees',rows:1},{relation:'public.employee_payments',rows:0},{relation:'auth.users',rows:1}]
 assert.doesNotThrow(()=>assertPayrollSnapshotScope(base),'Old historical archives without reservations retain their original scope')
 const incomplete=[...base,{relation:'public.check_print_reservations',rows:0}]
 assert.throws(()=>assertPayrollSnapshotScope(incomplete),/private number pool/)
 assert.throws(()=>assertPayrollSnapshotScope([...incomplete,{relation:'farmplast_check_print_private.free_numbers',rows:0}]),/payroll claims/)
 assert.doesNotThrow(()=>assertPayrollSnapshotScope([...incomplete,{relation:'farmplast_check_print_private.free_numbers',rows:0},{relation:'farmplast_check_print_private.payroll_claims',rows:0}]))
})

test('sequence verification reads without allocating and refuses state mismatches or reuse below any issued/reserved number',()=>{
 const expected=[{relation:'public.payroll_checks_check_number_seq',lastValue:'12772',isCalled:true},{relation:'public.other_seq',lastValue:'1',isCalled:false}]
 assertSequenceStatesMatch(expected,[...expected].reverse())
 assert.throws(()=>assertSequenceStatesMatch(expected,[{...expected[0],lastValue:'12773'},expected[1]]),/sequence states/)
 assert.throws(()=>assertSequenceStatesMatch(expected,[{...expected[0],isCalled:false},expected[1]]),/sequence states/)
 assert.throws(()=>assertSequenceStatesMatch(expected,expected.slice(0,1)),/sequence states/)
 assert.doesNotThrow(()=>assertPayrollSequenceSafe({lastValue:'12772',isCalled:true,maxUsed:'12772'}))
 assert.throws(()=>assertPayrollSequenceSafe({lastValue:'12772',isCalled:false,maxUsed:'12772'}),/reuse/)
 assert.throws(()=>assertPayrollSequenceSafe({lastValue:'12771',isCalled:true,maxUsed:'12772'}),/reuse/)
 const read=sequenceStatesSql(PAYROLL_BACKUP_SCHEMAS)
 assert.match(read,/farmplast_check_print_private/)
 assert.doesNotMatch(read,/\b(?:nextval|setval)\s*\(/i)
 const safety=payrollSequenceSafetySql([{relation:'public.payroll_checks'},{relation:'public.manual_checks'},{relation:'public.check_print_reservations'}])
 assert.match(safety,/public\.manual_checks/)
 assert.match(safety,/public\.check_print_reservations/)
 assert.doesNotMatch(safety,/\b(?:nextval|setval)\s*\(/i)
})

test('same-week cache is incompatible until both manifest and authenticated payload cover current private schemas and sequence states',()=>{
 const schemas=[...PAYROLL_BACKUP_SCHEMAS],sequenceStates=[{relation:'public.payroll_checks_check_number_seq',lastValue:'12772',isCalled:true}]
 const manifest={schemas,verification:{sequencesVerified:true,sequences:1}}
 assert.doesNotThrow(()=>assertBackupCompatibility(manifest,schemas,schemas,sequenceStates))
 for(const invalid of [
  {},{schemas:schemas.filter(schema=>schema!=='farmplast_check_print_private'),verification:manifest.verification},
  {schemas,verification:{sequencesVerified:false,sequences:1}},
 ]) assert.throws(()=>assertBackupCompatibility(invalid,schemas),/use --fresh/)
 assert.throws(()=>assertBackupCompatibility(manifest,schemas,schemas.filter(schema=>schema!=='farmplast_check_print_private'),sequenceStates),/use --fresh/)
 assert.throws(()=>assertBackupCompatibility(manifest,schemas,schemas,[]),/use --fresh/)
})
