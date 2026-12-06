// Import-safe MSI acceptance. Existing accounts only; every SQL session is READ
// ONLY, and all attempted HTTP mutations must be rejected by the gateway.
import assert from 'node:assert/strict'
import crypto from 'node:crypto'
import fs from 'node:fs/promises'
import path from 'node:path'
import {fileURLToPath,pathToFileURL} from 'node:url'
import {ROOT,BACKUPS,readJson,writeJson,sql,literal} from './runtime-utils.mjs'

const uuid=value=>typeof value==='string'&&/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(value)
const object=value=>value!==null&&typeof value==='object'&&!Array.isArray(value)
const sameAmount=(a,b)=>a!==null&&a!==undefined&&b!==null&&b!==undefined&&Number.isFinite(Number(a))&&Number.isFinite(Number(b))&&Math.abs(Number(a)-Number(b))<0.005
const savedTotals={regular_hours:'mainHours',overtime_hours:'overtimeHours',regular_labor:'mainLabor',overtime_labor:'overtimeLabor',gross_pay:'totalLabor',employee_tax:'employeeTaxNum',rent:'rentNum',electric:'electricNum',water:'waterNum',clean:'cleanNum',transport:'transportNum',net_pay:'netPay'}
const date=value=>typeof value==='string'&&/^\d{4}-\d{2}-\d{2}$/.test(value)&&Number.isFinite(Date.parse(value+'T12:00:00Z'))&&new Date(value+'T12:00:00Z').toISOString().slice(0,10)===value
const readSignatures=['public.list_printed_checks(text,text,integer,integer)','public.get_printed_check_details(text)','public.get_archived_check_reconstruction(uuid)']
const blockedRpcs=['reserve_check_number','stage_check_print','confirm_check_printed','confirm_archived_check_printed','cancel_check_print','next_payroll_check_number','void_manual_check']

function fenceSql(schemas){
 return `select jsonb_build_object(
 'mode',(select mode from _farmplast_reserve.state where id),
 'relations',(select coalesce(jsonb_agg(jsonb_build_object('relation',n.nspname||'.'||c.relname,
  'row',exists(select 1 from pg_trigger t where t.tgrelid=c.oid and t.tgname='farmplast_reserve_ro_row' and not t.tgisinternal and t.tgenabled in('O','A') and t.tgfoid='_farmplast_reserve.block_writes()'::regprocedure),
  'truncate',exists(select 1 from pg_trigger t where t.tgrelid=c.oid and t.tgname='farmplast_reserve_ro_truncate' and not t.tgisinternal and t.tgenabled in('O','A') and t.tgfoid='_farmplast_reserve.block_writes()'::regprocedure)) order by n.nspname,c.relname),'[]'::jsonb)
  from pg_class c join pg_namespace n on n.oid=c.relnamespace where n.nspname in(${schemas.map(literal).join(',')}) and c.relkind in('r','p')),
 'allocators',(select jsonb_agg(jsonb_build_object('signature',signature,'gated',coalesce(strpos(pg_get_functiondef(to_regprocedure(signature)),'_farmplast_reserve.assert_writable()')>0,false)))
  from unnest(array['public.next_payroll_check_number()','farmplast_check_print_private.lock_printing()']) signature),
 'readRpcs',(select jsonb_agg(jsonb_build_object('signature',signature,'present',p.oid is not null,'stable',p.provolatile='s',
  'authenticated',has_function_privilege('authenticated',p.oid,'EXECUTE'),'anon',has_function_privilege('anon',p.oid,'EXECUTE'),'service',has_function_privilege('service_role',p.oid,'EXECUTE')))
  from unnest(array[${readSignatures.map(literal).join(',')}]) signature left join pg_proc p on p.oid=to_regprocedure(signature)));`
}

function verifyContext(context,detail){
 const check=detail.check
 assert.ok(object(context)&&object(context.check),'Reconstruction must return a saved check')
 assert.equal(context.check_id,check.id,'Reconstruction returned a different check')
 assert.equal(context.employee_id,check.employee_id,'Reconstruction returned a different employee')
 assert.equal(context.period_start,check.pay_period_start);assert.equal(context.period_end,check.pay_period_end)
 assert.equal(context.source,'current_saved_program_records');assert.equal(context.original_snapshot,false)
 assert.equal(context.pay_date_source,'archive')
 assert.ok(Number.isFinite(Date.parse(context.as_of))&&Date.parse(context.as_of)===Date.parse(check.created_at),'Reconstruction cutoff does not match the saved check')
 for(const key of ['work_logs','payments','checks','employment_periods'])assert.ok(Array.isArray(context[key]),'Reconstruction is missing '+key)
 assert.ok(Object.hasOwn(context,'archive_pay_date')&&Object.hasOwn(context,'snapshot_pay_date')&&Object.hasOwn(context,'historical_employee'),'Reconstruction date/provenance fields are missing')
 assert.ok(date(context.archive_pay_date)&&(context.snapshot_pay_date===null||date(context.snapshot_pay_date)),'Reconstruction returned invalid candidate dates')
 assert.ok(context.employee===null||(object(context.employee)&&context.employee.id===check.employee_id),'Reconstruction employee identity is incompatible')
 assert.ok(context.historical_employee===null||object(context.historical_employee),'Reconstruction historical identity is incompatible')
 for(const key of ['regular_hours','overtime_hours','regular_labor','overtime_labor','gross_pay','employee_tax','rent','electric','water','clean','transport','net_pay']) {
  assert.ok(sameAmount(context.check[key],check[key]),'Reconstruction changed saved '+key)
 }
}

/**
 * Read-only application/data compatibility acceptance. dependencies permits
 * synthetic tests without Docker, network access, accounts or disk writes:
 * {readJson,writeJson,sql,fetcher,readFile,loadBackupHelpers,loadRestorer,now}.
 * report=false returns the same report without writing an acceptance marker.
 */
export async function verifyCurrentRelease({expectedCommit,report=true,reportPath,root=ROOT,backups=BACKUPS,base='http://127.0.0.1:18640',dependencies={}}={}){
 const io={readJson,writeJson,sql,fetcher:fetch,readFile:fs.readFile,now:()=>new Date(),
  loadBackupHelpers:()=>import(pathToFileURL(path.join(backups,'scripts/monthly-payroll.mjs')).href),
  loadRestorer:()=>import(pathToFileURL(path.join(root,'app/client/src/utils/restoreArchivedPayroll.js')).href),...dependencies}
 assert.ok(['127.0.0.1','localhost','[::1]'].includes(new URL(base).hostname),'Acceptance must use the local MSI gateway')
 const paths={state:path.join(root,'runtime/status.json'),config:path.join(root,'config.json'),build:path.join(root,'runtime/public-build.json')}
 const [state,config,build]=await Promise.all([io.readJson(paths.state),io.readJson(paths.config),io.readJson(paths.build)])
 assert.equal(state.mode,'standby');assert.equal(state.ready,true);assert.equal(config.mode,'standby')
 assert.equal(config.project,'eeobivvwjzakbweluwtm');assert.equal(config.clusterName,'farmplast-payroll-standby')
 assert.match(state.generation,/^payroll_[0-9]{14}_[0-9a-f]{6}$/)
 assert.ok(Number.isFinite(Date.parse(state.snapshotAt))&&typeof state.snapshotHash==='string'&&state.snapshotHash,'Snapshot identity is missing')
 assert.ok(typeof build.applicationCommit==='string'&&build.applicationCommit,'Application commit is missing')
 if(expectedCommit!==undefined)assert.equal(build.applicationCommit,expectedCommit,'Unexpected application release')
 const readSql=(database,label,query)=>io.sql(database,`/* verifyStandby:${label} */\nBEGIN READ ONLY;\n${query}\nROLLBACK;`)
 const jsonSql=async(label,query)=>JSON.parse((await readSql(state.generation,label,query)).trim())
 assert.equal((await readSql('payroll_base','cluster',"select current_setting('cluster_name')||':'||current_database();")).trim(),'farmplast-payroll-standby:payroll_base')
 const helpers=await io.loadBackupHelpers()
 const schemas=helpers.PAYROLL_BUSINESS_SCHEMAS
 assert.ok(Array.isArray(schemas)&&schemas.includes('farmplast_check_print_private'),'Private check state is missing from verification scope')
 const digests=()=>jsonSql('digests',helpers.tableDigestSql(schemas)+';')
 const sequence=()=>jsonSql('sequence',"select jsonb_build_object('value',last_value::text,'called',is_called) from public.payroll_checks_check_number_seq;")
 const [before,sequenceBefore,fences]=await Promise.all([digests(),sequence(),jsonSql('fences',fenceSql(schemas))])
 assert.ok(Array.isArray(before)&&before.length,'Business checksums are unavailable')
 assert.ok(object(sequenceBefore)&&/^[0-9]+$/.test(String(sequenceBefore.value))&&typeof sequenceBefore.called==='boolean','Invalid check sequence state')
 assert.equal(fences.mode,'standby')
 assert.ok(Array.isArray(fences.relations)&&fences.relations.length===before.length,'The table fence does not cover the verified business tables')
 assert.deepEqual(fences.relations.map(row=>row.relation).sort(),before.map(row=>row.relation).sort())
 assert.ok(fences.relations.every(row=>row.row===true&&row.truncate===true),'A business table is missing an enabled standby write fence')
 assert.equal(fences.allocators?.length,2);assert.ok(fences.allocators.every(row=>row.gated===true),'A check allocator is missing its early standby gate')
 assert.equal(fences.readRpcs?.length,readSignatures.length)
 assert.ok(fences.readRpcs.every(row=>row.present===true&&row.stable===true&&row.authenticated===true&&row.anon===false&&row.service===false),'Archive RPC grants or read-only definitions are incompatible')
 const credentials=await io.readJson(path.join(root,'private/credentials.json'))
 const admin=await jsonSql('admin',"select jsonb_build_object('id',(select p.id from public.profiles p join auth.users u on u.id=p.id where p.role='admin' order by p.id limit 1));")
 assert.ok(uuid(admin.id),'An existing local administrator is required; acceptance never creates one')
 const encode=value=>Buffer.from(JSON.stringify(value)).toString('base64url'),now=Math.floor(io.now().getTime()/1000)
 const body=encode({alg:'HS256',typ:'JWT'})+'.'+encode({sub:admin.id,role:'authenticated',aud:'authenticated',iat:now,exp:now+600})
 const token=body+'.'+crypto.createHmac('sha256',credentials.jwtSecret).update(body).digest('base64url')
 const headers={Authorization:'Bearer '+token,apikey:credentials.anonKey,'Content-Type':'application/json'}
 const request=(route,options={})=>io.fetcher(base+route,{headers,...options,signal:AbortSignal.timeout(15000)})
 const rpc=async(name,args)=>{
  const response=await request('/supabase/rest/v1/rpc/'+name,{method:'POST',body:JSON.stringify(args)})
  assert.equal(response.status,200,name+' should be readable in standby')
  return response.json()
 }
 const archive=[];let blocked=0,allocatorFenced=false,photoCount=0,archiveCount=0,detailChecks=0,failure
 try{
  const healthResponse=await request('/healthz');assert.equal(healthResponse.status,200)
  const health=await healthResponse.json()
  assert.equal(health.applicationCommit,build.applicationCommit);assert.equal(health.mode,'standby');assert.equal(health.ready,true)
  assert.equal((await request('/supabase/rest/v1/employees?select=id&limit=1',{headers:{}})).status,401)
  assert.equal((await request('/supabase/rest/v1/employees?select=id&limit=1')).status,200)
  const listing=await rpc('list_printed_checks',{p_search:'',p_status:'all',p_limit:25,p_offset:0})
  archiveCount=listing.count
  assert.ok(object(listing)&&Array.isArray(listing.rows)&&Number.isSafeInteger(listing.count)&&listing.count>=listing.rows.length,'Invalid compact check archive')
  assert.ok(listing.rows.every(row=>['printed','printing'].includes(row.status)),'Printed archive unexpectedly exposes hidden history')
  const samples=await jsonSql('recent-payroll',"select coalesce(jsonb_agg(to_jsonb(p)),'[]'::jsonb) from (select id,check_number from public.payroll_checks where status='printed' and voided_at is null order by created_at desc,check_number desc,id limit 2) p;")
  assert.ok(Array.isArray(samples))
  const {restoreArchivedPayroll}=await io.loadRestorer()
  assert.equal(typeof restoreArchivedPayroll,'function','The deployed UI restorer is unavailable')
  const detailRows=[...samples.map(sample=>({archive_id:'payroll:'+sample.id,kind:'payroll',check_id:sample.id,check_number:sample.check_number}))]
  if(!detailRows.length&&listing.rows.length)detailRows.push(listing.rows[0])
  for(const sample of detailRows){
   const detail=await rpc('get_printed_check_details',{p_archive_id:sample.archive_id})
   assert.ok(object(detail)&&object(detail.row)&&Array.isArray(detail.payments)&&Object.hasOwn(detail,'check')&&Object.hasOwn(detail,'reservation')&&Object.hasOwn(detail,'employee'),'Invalid check details shape')
   assert.equal(detail.row.check_number,sample.check_number);assert.equal(detail.row.kind,sample.kind)
   if(detail.row.source==='issued'){
    assert.ok(object(detail.check));assert.equal(detail.check.id,sample.check_id);assert.equal(detail.check.check_number,sample.check_number)
   }
   detailChecks++
   if(detail.row.kind!=='payroll'||detail.row.source!=='issued')continue
   const context=await rpc('get_archived_check_reconstruction',{p_check_id:detail.check.id})
   verifyContext(context,detail)
   const restored=restoreArchivedPayroll(context)
   for(const [stored,displayed]of Object.entries(savedTotals))assert.ok(sameAmount(restored.totals[displayed],detail.check[stored]),'Restoration changed saved '+stored)
   assert.equal(restored.rows.length,7)
   assert.ok(['snapshot','reconstructed','unavailable'].includes(restored.sections.time.source))
   assert.ok(['snapshot','recorded-total'].includes(restored.sections.taxes.source))
   assert.ok(['ledger-reconstruction','unavailable'].includes(restored.sections.ytd.source))
   archive.push({number:sample.check_number,amount:restored.totals.netPay,time:restored.sections.time.source,taxes:restored.sections.taxes.source,ytd:restored.sections.ytd.source})
  }
  for(const name of blockedRpcs)for(const method of ['GET','HEAD','POST']){
   const response=await request('/supabase/rest/v1/rpc/'+name,{method,...(method==='POST'?{body:'{}'}:{})})
   assert.equal(response.status,423,method+' '+name+' must be blocked before reaching PostgreSQL');blocked++
  }
  assert.equal((await request('/supabase/rest/v1/employees?id=eq.00000000-0000-0000-0000-000000000000',{method:'PATCH',body:'{}'})).status,423)
  for(const route of ['/api/pa-tax-lookup','/api/sync-sacs'])assert.equal((await request(route,{method:'POST',body:'{}'})).status,423)
  const bridgeResponse=await request('/api/reserve/bridge-health',{headers:{Authorization:'Bearer '+credentials.serviceKey,apikey:credentials.serviceKey}})
  assert.equal(bridgeResponse.status,200);assert.equal((await bridgeResponse.json()).commandsEnabled,false)
  try{
   await readSql(state.generation,'allocator-probe',"SELECT set_config('request.jwt.claims',"+literal(JSON.stringify({sub:admin.id,role:'authenticated'}))+",true);SELECT public.next_payroll_check_number();")
  }catch(error){allocatorFenced=Boolean(error.diagnostic?.includes('Payroll reserve is read-only'));if(!allocatorFenced)throw error}
  assert.equal(allocatorFenced,true,'The copied allocator did not reject before nextval')
  const photoMap=await io.readJson(path.join(state.release,'photos.json'))
  assert.ok(object(photoMap),'Photo manifest is unavailable')
  for(const [name,photo]of Object.entries(photoMap)){
   assert.match(photo.file,/^[0-9a-f-]{36}\.blob$/i)
   const response=await request('/supabase/storage/v1/object/public/employee-photos/'+name.split('/').map(encodeURIComponent).join('/'))
   assert.equal(response.status,200)
   const actual=Buffer.from(await response.arrayBuffer()),expected=await io.readFile(path.join(state.release,'photos',photo.file))
   assert.equal(crypto.createHash('sha256').update(actual).digest('hex'),crypto.createHash('sha256').update(expected).digest('hex'));photoCount++
  }
 }catch(error){failure=error}
 // Invariants are checked even when an API/schema assertion fails. A failed
 // run never replaces a previously successful acceptance marker.
 try{
  const [after,sequenceAfter,finalState,finalBuild,finalConfig]=await Promise.all([digests(),sequence(),io.readJson(paths.state),io.readJson(paths.build),io.readJson(paths.config)])
  assert.deepEqual(sequenceAfter,sequenceBefore,'Acceptance changed the check number sequence')
  assert.deepEqual(after,before,'Acceptance changed business rows or counts')
  assert.equal(finalState.mode,'standby');assert.equal(finalState.ready,true);assert.equal(finalConfig.mode,'standby')
  for(const key of ['generation','snapshotAt','snapshotHash'])assert.equal(finalState[key],state[key],'The data copy changed during acceptance: '+key)
  assert.equal(finalBuild.applicationCommit,build.applicationCommit,'The app changed during acceptance')
 }catch(error){if(failure)throw new AggregateError([failure,error],`Standby verification failed: ${failure.message}; ${error.message}`);throw error}
 if(failure)throw failure
 const result={verifiedAt:io.now().toISOString(),applicationCommit:build.applicationCommit,snapshotAt:state.snapshotAt,snapshotHash:state.snapshotHash,generation:state.generation,mode:state.mode,
  tables:state.tables,protectedTables:fences.relations.length,photos:photoCount,archive,archiveCount,detailChecks,reconstructionChecks:archive.length,
  blockedMutationRequests:blocked,databaseAllocatorFenced:allocatorFenced,databaseFencesVerified:true,businessRowsUnchanged:true,checkSequenceUnchanged:true,sequence:sequenceBefore}
 if(report)await io.writeJson(reportPath||path.join(root,'runtime/acceptance-current-readonly.json'),result)
 return result
}

export const verifyStandby=verifyCurrentRelease

export function parseVerificationArgs(args){
 const options={}
 for(let index=0;index<args.length;index++){
  const arg=args[index]
  if(arg==='--no-report')options.report=false
  else if(arg==='--expected-commit'||arg==='--report'){
   const value=args[++index];if(!value||value.startsWith('--'))throw Error('Missing value for '+arg)
   options[arg==='--report'?'reportPath':'expectedCommit']=value
  }else if(!arg.startsWith('-')&&options.expectedCommit===undefined)options.expectedCommit=arg
  else throw Error('Unknown verification argument: '+arg)
 }
 return options
}
if(process.argv[1]&&path.resolve(process.argv[1])===fileURLToPath(import.meta.url)){
 try{console.log(JSON.stringify(await verifyStandby(parseVerificationArgs(process.argv.slice(2)))))}
 catch(error){console.error(JSON.stringify({status:'failed',message:error.message}));process.exitCode=1}
}
