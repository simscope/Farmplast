import fs from 'node:fs/promises'
import {createReadStream, createWriteStream} from 'node:fs'
import path from 'node:path'
import {fileURLToPath} from 'node:url'
import crypto from 'node:crypto'
import {spawn} from 'node:child_process'
import {pipeline} from 'node:stream/promises'
import {Writable, Transform} from 'node:stream'

const ROOT=path.resolve('E:/SimScopeData/Backups/FarmplastPayroll')
const MAGIC=Buffer.from('FPPAY01\n')
export const PAYROLL_BUSINESS_SCHEMAS=Object.freeze(['public','employee_presence_private','farmplast_zkt_private','farmplast_check_print_private'])
export const PAYROLL_BACKUP_SCHEMAS=Object.freeze([...PAYROLL_BUSINESS_SCHEMAS,'auth','storage','supabase_migrations','extensions'])
export function backupSchemas(configured){
 if(!Array.isArray(configured)||configured.some(schema=>typeof schema!=='string'||!/^[a-z_][a-z0-9_]*$/.test(schema)))throw Error('Invalid Payroll backup schema scope')
 return [...new Set([...configured,...PAYROLL_BACKUP_SCHEMAS])]
}
export function assertPayrollSnapshotScope(tables){
 const names=new Set(tables.map(table=>table.relation))
 if(!tables.some(table=>table.relation==='public.employees'&&table.rows>0)||!names.has('public.employee_payments')||!names.has('auth.users'))throw Error('Incomplete Payroll snapshot scope')
 if(names.has('public.check_print_reservations')&&(!names.has('farmplast_check_print_private.free_numbers')||!names.has('farmplast_check_print_private.payroll_claims')))throw Error('Payroll check reservations require their private number pool and payroll claims in the same snapshot')
}
export function safeChild(root,child){
 const result=path.resolve(root,child)
 if(result===path.resolve(root)||!result.startsWith(path.resolve(root)+path.sep))throw Error('Path escapes backup directory')
 return result
}
export async function sha256(file){
 const hash=crypto.createHash('sha256')
 await pipeline(createReadStream(file),new Writable({write(chunk,_,next){hash.update(chunk);next()}}))
 return hash.digest('hex')
}
export async function encryptArchive(input,output,key){
 const iv=crypto.randomBytes(12),cipher=crypto.createCipheriv('aes-256-gcm',key,iv)
 cipher.setAAD(MAGIC)
 const target=createWriteStream(output,{flags:'wx'})
 target.write(Buffer.concat([MAGIC,iv]))
 await pipeline(createReadStream(input),cipher,target)
 await fs.appendFile(output,cipher.getAuthTag())
}
async function decipherFor(file,key){
 const stat=await fs.stat(file)
 if(stat.size<36)throw Error('Invalid encrypted archive')
 const handle=await fs.open(file,'r'),header=Buffer.alloc(20),tag=Buffer.alloc(16)
 try{await handle.read(header,0,20,0);await handle.read(tag,0,16,stat.size-16)}finally{await handle.close()}
 if(!header.subarray(0,8).equals(MAGIC))throw Error('Unknown encrypted archive format')
 const decipher=crypto.createDecipheriv('aes-256-gcm',key,header.subarray(8))
 decipher.setAAD(MAGIC);decipher.setAuthTag(tag)
 return {stream:createReadStream(file,{start:20,end:stat.size-17}),decipher}
}
export async function verifyArchive(file,key,expectedPlaintextHash){
 const {stream,decipher}=await decipherFor(file,key),hash=crypto.createHash('sha256')
 await pipeline(stream,decipher,new Writable({write(chunk,_,next){hash.update(chunk);next()}}))
 if(hash.digest('hex')!==expectedPlaintextHash)throw Error('Decrypted archive checksum mismatch')
}
export async function decryptArchive(file,output,key){
 const {stream,decipher}=await decipherFor(file,key)
 await pipeline(stream,decipher,createWriteStream(output,{flags:'wx'}))
}
function run(executable,args,env,opts={}){
 return new Promise((resolve,reject)=>{
  const child=spawn(executable,args,{env,windowsHide:true,cwd:opts.cwd,stdio:opts.noOutput?'ignore':['ignore','pipe','pipe']})
  let stdout='',stderr=''
  child.stdout?.on('data',b=>{stdout+=b.toString('utf8')})
  child.stderr?.on('data',b=>{stderr+=b.toString('utf8')})
  child.on('error',reject)
  child.on('close',code=>{
   if(code===0)resolve(stdout)
   else{const error=Error(path.basename(executable)+' failed (exit '+code+')');error.diagnostic=stderr;reject(error)}
  })
 })
}
const ident=value=>'"'+value.replaceAll('"','""')+'"'
const literal=value=>"'"+value.replaceAll("'","''")+"'"
function commonEnv(config){
 return {...process.env,PGHOST:config.host,PGPORT:String(config.port),PGDATABASE:config.database,PGUSER:config.user,
  PGPASSFILE:path.join(ROOT,'private','pgpass.conf'),PGSSLMODE:'verify-full',PGSSLROOTCERT:path.join(ROOT,'private','supabase-ca.crt'),
  PGCONNECT_TIMEOUT:'20',PGCLIENTENCODING:'UTF8',
  PGOPTIONS:'-c default_transaction_read_only=on -c row_security=off -c timezone=UTC -c application_name=Farmplast_MSI_Backup'}
}
function sqlClient(config,env,sql){return run(path.join(config.pgBin,'psql.exe'),['-X','-q','-A','-t','-v','ON_ERROR_STOP=1','-c',sql],env)}
async function sqlJson(config,env,sql){return JSON.parse((await sqlClient(config,env,sql)).trim())}
async function openSnapshot(config,env){
 const child=spawn(path.join(config.pgBin,'psql.exe'),['-X','-q','-A','-t','-v','ON_ERROR_STOP=1'],{env,windowsHide:true,stdio:['pipe','pipe','pipe']})
 let stdout='',stderr='',resolveSnapshot,rejectSnapshot
 const snapshot=new Promise((yes,no)=>{resolveSnapshot=yes;rejectSnapshot=no})
 const done=new Promise((resolve,reject)=>{
  child.on('error',e=>{rejectSnapshot(e);reject(e)})
  child.stderr.on('data',b=>{stderr+=b.toString('utf8')})
  child.stdout.on('data',b=>{stdout+=b.toString('utf8');const match=stdout.match(/SNAPSHOT:([0-9A-F-]+)/);if(match)resolveSnapshot(match[1])})
  child.on('close',code=>{if(code===0)resolve();else{const error=Error('Source snapshot session failed');error.diagnostic=stderr;rejectSnapshot(error);reject(error)}})
 })
 done.catch(()=>{})
 child.stdin.write("BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY;\nSELECT 'SNAPSHOT:'||pg_export_snapshot();\n")
 const timer=setTimeout(()=>rejectSnapshot(Error('Source snapshot timed out')),25000)
 let snapshotId
 try{snapshotId=await snapshot}catch(error){child.stdin.end('ROLLBACK;\n');throw error}finally{clearTimeout(timer)}
 return {snapshotId,async close(){child.stdin.end('COMMIT;\n');await done}}
}
function inSnapshot(snapshotId,sql){return 'BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY; SET TRANSACTION SNAPSHOT '+literal(snapshotId)+'; '+sql+'; COMMIT;'}
export function tableDigestSql(schemas){
 return "with rels as(select n.nspname,c.relname from pg_class c join pg_namespace n on n.oid=c.relnamespace where n.nspname in ("+schemas.map(literal).join(',')+") and c.relkind in('r','p')), calculated as(select nspname,relname,query_to_xml(format('select count(*)::text as rows,md5(coalesce(string_agg(md5(to_jsonb(t)::text),'''' order by md5(to_jsonb(t)::text)),'''')) as digest from %I.%I t',nspname,relname),false,true,'') as x from rels) select coalesce(jsonb_agg(jsonb_build_object('relation',nspname||'.'||relname,'rows',((xpath('/row/rows/text()',x))[1]::text)::bigint,'digest',(xpath('/row/digest/text()',x))[1]::text) order by nspname,relname),'[]'::jsonb) from calculated"
}
export function sequenceStatesSql(schemas){
 return "with seqs as(select n.nspname,c.relname from pg_class c join pg_namespace n on n.oid=c.relnamespace where n.nspname in ("+schemas.map(literal).join(',')+") and c.relkind='S'), states as(select nspname,relname,query_to_xml(format('select last_value::text as value,is_called::text as called from %I.%I',nspname,relname),false,true,'') as x from seqs) select coalesce(jsonb_agg(jsonb_build_object('relation',nspname||'.'||relname,'lastValue',(xpath('/row/value/text()',x))[1]::text,'isCalled',((xpath('/row/called/text()',x))[1]::text)::boolean) order by nspname,relname),'[]'::jsonb) from states"
}
export function payrollSequenceSafetySql(tables){
 const available=new Set(tables.map(table=>table.relation))
 const checks=['public.payroll_checks','public.manual_checks','public.check_print_reservations'].filter(name=>available.has(name))
 if(!checks.includes('public.payroll_checks'))throw Error('Payroll check table is missing from snapshot')
 return "select jsonb_build_object('lastValue',last_value::text,'isCalled',is_called,'maxUsed',greatest("+checks.map(name=>'(select coalesce(max(check_number),0) from '+name+')').join(',')+")::text) from public.payroll_checks_check_number_seq"
}
export function assertPayrollSequenceSafe(state){
 if(!state||!/^[0-9]+$/.test(state.lastValue)||!/^[0-9]+$/.test(state.maxUsed)||typeof state.isCalled!=='boolean')throw Error('Invalid Payroll check sequence state')
 if(BigInt(state.lastValue)+(state.isCalled?1n:0n)<=BigInt(state.maxUsed))throw Error('Restored Payroll check sequence could reuse an existing or reserved check number')
}
export function assertSequenceStatesMatch(expected,actual){
 const normalized=value=>value.map(row=>({relation:row.relation,lastValue:String(row.lastValue),isCalled:row.isCalled})).sort((a,b)=>a.relation.localeCompare(b.relation))
 if(JSON.stringify(normalized(expected))!==JSON.stringify(normalized(actual)))throw Error('Restored sequence states differ from the verified archive')
}
export function assertBackupCompatibility(manifest,requiredSchemas,contextSchemas=manifest.schemas,sequenceStates=null){
 const covers=schemas=>Array.isArray(schemas)&&requiredSchemas.every(schema=>schemas.includes(schema))
 if(!covers(manifest.schemas)||!covers(contextSchemas)||manifest.verification?.sequencesVerified!==true||!Number.isSafeInteger(manifest.verification.sequences)||manifest.verification.sequences<1||
   (sequenceStates!==null&&(!Array.isArray(sequenceStates)||sequenceStates.length!==manifest.verification.sequences||!sequenceStates.some(state=>state.relation==='public.payroll_checks_check_number_seq')))){
  throw Error('Existing backup predates the required Payroll schema/sequence scope; use --fresh to create a new copy without replacing the old archive')
 }
}
export function schemaFingerprintSql(schemas){
 const scope=schemas.map(literal).join(',')
 return "select md5(jsonb_build_object("+
 "'schemas',(select jsonb_agg(jsonb_build_array(nspname,nspacl::text) order by nspname) from pg_namespace where nspname in ("+scope+")),"+
 "'relations',(select jsonb_agg(jsonb_build_array(n.nspname,c.relname,c.relkind,c.relowner::regrole::text,c.relacl::text,c.relrowsecurity,c.relforcerowsecurity,c.reloptions) order by n.nspname,c.relname) from pg_class c join pg_namespace n on n.oid=c.relnamespace where n.nspname in ("+scope+") and c.relkind in ('r','p','v','m','S','c')),"+
 "'columns',(select jsonb_agg(jsonb_build_array(n.nspname,c.relname,a.attnum,a.attname,format_type(a.atttypid,a.atttypmod),a.attnotnull,a.attidentity,a.attgenerated,pg_get_expr(d.adbin,d.adrelid)) order by n.nspname,c.relname,a.attnum) from pg_attribute a join pg_class c on c.oid=a.attrelid join pg_namespace n on n.oid=c.relnamespace left join pg_attrdef d on d.adrelid=c.oid and d.adnum=a.attnum where n.nspname in ("+scope+") and a.attnum>0 and not a.attisdropped),"+
 "'constraints',(select jsonb_agg(jsonb_build_array(n.nspname,c.conname,c.conrelid::regclass::text,c.convalidated,pg_get_constraintdef(c.oid)) order by n.nspname,c.conrelid::regclass::text,c.conname) from pg_constraint c join pg_namespace n on n.oid=c.connamespace where n.nspname in ("+scope+")),"+
 "'indexes',(select jsonb_agg(indexdef order by schemaname,tablename,indexname) from pg_indexes where schemaname in ("+scope+")),"+
 "'functions',(select jsonb_agg(jsonb_build_array(n.nspname,p.proname,pg_get_function_identity_arguments(p.oid),p.proowner::regrole::text,p.proacl::text,pg_get_functiondef(p.oid)) order by n.nspname,p.proname,pg_get_function_identity_arguments(p.oid)) from pg_proc p join pg_namespace n on n.oid=p.pronamespace where n.nspname in ("+scope+") and p.prokind in ('f','p','w')),"+
 "'triggers',(select jsonb_agg(pg_get_triggerdef(t.oid) order by n.nspname,c.relname,t.tgname) from pg_trigger t join pg_class c on c.oid=t.tgrelid join pg_namespace n on n.oid=c.relnamespace where n.nspname in ("+scope+") and not t.tgisinternal),"+
 "'policies',(select jsonb_agg(to_jsonb(p) order by schemaname,tablename,policyname) from pg_policies p where schemaname in ("+scope+")),"+
 "'views',(select jsonb_agg(jsonb_build_array(n.nspname,c.relname,pg_get_viewdef(c.oid)) order by n.nspname,c.relname) from pg_class c join pg_namespace n on n.oid=c.relnamespace where n.nspname in ("+scope+") and c.relkind in ('v','m')),"+
 "'types',(select jsonb_agg(jsonb_build_array(n.nspname,t.typname,t.typtype,t.typowner::regrole::text,t.typnotnull,t.typdefault,t.typacl::text) order by n.nspname,t.typname) from pg_type t join pg_namespace n on n.oid=t.typnamespace where n.nspname in ("+scope+")),"+
 "'enums',(select jsonb_agg(jsonb_build_array(n.nspname,t.typname,e.enumlabel,e.enumsortorder) order by n.nspname,t.typname,e.enumsortorder) from pg_enum e join pg_type t on t.oid=e.enumtypid join pg_namespace n on n.oid=t.typnamespace where n.nspname in ("+scope+")),"+
 "'sequenceDefinitions',(select jsonb_agg(to_jsonb(s)-'last_value' order by schemaname,sequencename) from pg_sequences s where schemaname in ("+scope+")),"+
 "'defaultPrivileges',(select jsonb_agg(jsonb_build_array(d.defaclrole::regrole::text,n.nspname,d.defaclobjtype,d.defaclacl::text) order by d.defaclrole::regrole::text,n.nspname,d.defaclobjtype) from pg_default_acl d left join pg_namespace n on n.oid=d.defaclnamespace where n.nspname in ("+scope+") or d.defaclnamespace=0)"+
 ")::text)"
}
export function sourceFingerprint({schemas,tables,sequences,schema}){
 const sort=values=>[...values].sort((a,b)=>a.relation.localeCompare(b.relation))
 return crypto.createHash('sha256').update(JSON.stringify({schemas:[...schemas].sort(),tables:sort(tables),sequences:sort(sequences),schema})).digest('hex')
}
export async function getSourceFingerprint(){
 if(process.platform!=='win32')throw Error('The source fingerprint requires the configured MSI Windows host')
 const config=JSON.parse(await fs.readFile(path.join(ROOT,'config.json'),'utf8'));config.schemas=backupSchemas(config.schemas)
 if(config.project!=='eeobivvwjzakbweluwtm'||config.host!=='db.eeobivvwjzakbweluwtm.supabase.co'||config.user!=='farmplast_msi_backup')throw Error('Unexpected backup source')
 const env=commonEnv(config),snapshot=await openSnapshot(config,env)
 try{
  // The dedicated read-only backup role allows only two connections: the
  // exported snapshot owner plus one reader. Keep its readers sequential.
  const tables=await sqlJson(config,env,inSnapshot(snapshot.snapshotId,tableDigestSql(config.schemas)))
  const sequences=await sqlJson(config,env,inSnapshot(snapshot.snapshotId,sequenceStatesSql(config.schemas)))
  const schema=(await sqlClient(config,env,inSnapshot(snapshot.snapshotId,schemaFingerprintSql(config.schemas)))).trim()
  assertPayrollSnapshotScope(tables)
  return {fingerprint:sourceFingerprint({schemas:config.schemas,tables,sequences,schema}),observedAt:new Date().toISOString(),schemas:config.schemas,tables:tables.length,sequences:sequences.length}
 }finally{await snapshot.close()}
}
export function standbyWriteGuardSql(snapshotAt){
 if(!Number.isFinite(Date.parse(snapshotAt)))throw Error('Invalid standby snapshot date')
 return [
  'CREATE SCHEMA _farmplast_reserve AUTHORIZATION postgres;',
  'REVOKE ALL ON SCHEMA _farmplast_reserve FROM PUBLIC,anon,authenticated,service_role;',
  "CREATE TABLE _farmplast_reserve.state(id boolean PRIMARY KEY DEFAULT true CHECK(id),mode text NOT NULL CHECK(mode IN('standby','active')),snapshot_at timestamptz NOT NULL);",
  "INSERT INTO _farmplast_reserve.state VALUES(true,'standby',"+literal(snapshotAt)+');',
  'CREATE TABLE _farmplast_reserve.original_functions(signature text PRIMARY KEY,definition text NOT NULL);',
  'ALTER TABLE _farmplast_reserve.original_functions ENABLE ROW LEVEL SECURITY;',
  'REVOKE ALL ON ALL TABLES IN SCHEMA _farmplast_reserve FROM PUBLIC,anon,authenticated,service_role;',
  "CREATE FUNCTION _farmplast_reserve.assert_writable() RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$BEGIN IF (SELECT mode FROM _farmplast_reserve.state WHERE id) IS DISTINCT FROM 'active' THEN RAISE EXCEPTION 'Payroll reserve is read-only until activation' USING ERRCODE='25006';END IF;END$$;",
  "CREATE FUNCTION _farmplast_reserve.block_writes() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$BEGIN PERFORM _farmplast_reserve.assert_writable();IF TG_OP='DELETE' THEN RETURN OLD;ELSIF TG_LEVEL='STATEMENT' THEN RETURN NULL;ELSE RETURN NEW;END IF;END$$;",
  'REVOKE ALL ON ALL FUNCTIONS IN SCHEMA _farmplast_reserve FROM PUBLIC,anon,authenticated,service_role;',
  "DO $$DECLARE r record;BEGIN FOR r IN SELECT n.nspname,c.relname FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace WHERE n.nspname IN("+PAYROLL_BUSINESS_SCHEMAS.map(literal).join(',')+") AND c.relkind IN('r','p') LOOP EXECUTE format('CREATE TRIGGER farmplast_reserve_ro_row BEFORE INSERT OR UPDATE OR DELETE ON %I.%I FOR EACH ROW EXECUTE FUNCTION _farmplast_reserve.block_writes()',r.nspname,r.relname);EXECUTE format('CREATE TRIGGER farmplast_reserve_ro_truncate BEFORE TRUNCATE ON %I.%I FOR EACH STATEMENT EXECUTE FUNCTION _farmplast_reserve.block_writes()',r.nspname,r.relname);END LOOP;END$$;",
  // Preserve the exact originals locally. Adding the gate inside the original
  // definition keeps its owner, ACL, search_path and active-mode semantics.
  "DO $gate$DECLARE signature text;function_oid regprocedure;definition text;guarded text;BEGIN FOREACH signature IN ARRAY ARRAY['public.next_payroll_check_number()','farmplast_check_print_private.lock_printing()'] LOOP function_oid:=to_regprocedure(signature);IF function_oid IS NULL THEN IF signature='public.next_payroll_check_number()' THEN RAISE EXCEPTION 'Payroll allocator is missing';END IF;CONTINUE;END IF;IF (SELECT lanname FROM pg_proc p JOIN pg_language l ON l.oid=p.prolang WHERE p.oid=function_oid)<>'plpgsql' THEN RAISE EXCEPTION 'Unexpected Payroll allocator language';END IF;definition:=pg_get_functiondef(function_oid);guarded:=regexp_replace(definition,E'(\\n[\\t ]*begin[\\t ]*\\n)',chr(92)||'1 PERFORM _farmplast_reserve.assert_writable();'||chr(10),'i');IF guarded=definition THEN RAISE EXCEPTION 'Payroll allocator definition requires review before installing the standby gate';END IF;INSERT INTO _farmplast_reserve.original_functions VALUES(signature,definition);EXECUTE guarded;END LOOP;END$gate$;",
 ].join('\n')
}
async function writeJson(file,value){await fs.writeFile(file,JSON.stringify(value,null,2)+'\n')}
export function restoreListWithoutBootstrapSchemas(list){
 return list.split(/\r?\n/).filter(line=>!/^\d+;\s+\d+\s+\d+\s+SCHEMA\s+-\s+(?:public|extensions)\s/.test(line)).join('\n')
}
async function removeStage(directory){
 const snapshots=path.join(ROOT,'snapshots')
 if(path.dirname(directory)!==snapshots||!/^\.partial-[0-9a-f-]{36}$/.test(path.basename(directory)))throw Error('Refuse unsafe staging cleanup')
 await fs.rm(directory,{recursive:true,force:false})
}
async function restoreAndCompare(config,stage,before){
 const validation=path.join(stage,'validation')
 await fs.mkdir(validation)
 const password=crypto.randomBytes(32).toString('base64url'),passwordFile=path.join(validation,'password.txt'),data=path.join(validation,'data'),port=18887
 await fs.writeFile(passwordFile,password,{flag:'wx'})
 const env={...process.env,PGCLIENTENCODING:'UTF8',PGSSLMODE:'disable',PGHOST:'127.0.0.1',PGPORT:String(port),PGDATABASE:'postgres',PGUSER:'postgres',
  PGPASSFILE:path.join(validation,'pgpass.conf'),PGOPTIONS:'-c timezone=UTC -c application_name=Farmplast_Offline_Restore_Test'}
 await fs.writeFile(env.PGPASSFILE,'127.0.0.1:'+port+':postgres:postgres:'+password+'\n')
 const exe=name=>path.join(config.pgBin,name+'.exe')
 await run(exe('initdb'),['-D',data,'-U','postgres','--encoding=UTF8','--locale=C','--auth-local=scram-sha-256','--auth-host=scram-sha-256','--pwfile='+passwordFile],env)
 let started=false
 try{
  await run(exe('pg_ctl'),['-D',data,'-l',path.join(validation,'server.log'),'-o','-p '+port+' -h 127.0.0.1 -c log_statement=none -c log_min_error_statement=panic','-w','-t','45','start'],env,{noOutput:true})
  started=true
  const roles=JSON.parse(await fs.readFile(path.join(stage,'payload','roles.json'),'utf8'))
  for(const role of roles){if(role.rolname==='postgres'||role.rolname.startsWith('pg_'))continue;await sqlClient(config,env,'CREATE ROLE '+ident(role.rolname)+' NOLOGIN')}
  await sqlClient(config,env,'CREATE SCHEMA extensions; CREATE EXTENSION pgcrypto WITH SCHEMA extensions; CREATE EXTENSION "uuid-ossp" WITH SCHEMA extensions')
  const dump=path.join(stage,'payload','database.dump'),list=path.join(validation,'restore.list')
  await fs.writeFile(list,restoreListWithoutBootstrapSchemas(await run(exe('pg_restore'),['--list',dump],env)))
  await run(exe('pg_restore'),['--exit-on-error','--no-owner','--use-list='+list,'--dbname=postgres',dump],env)
  const after=await sqlJson(config,env,tableDigestSql(config.schemas))
  if(JSON.stringify(after)!==JSON.stringify(before))throw Error('Offline restore table contents do not match source snapshot')
  const sequences=await sqlJson(config,env,sequenceStatesSql(config.schemas))
  assertPayrollSequenceSafe(await sqlJson(config,env,payrollSequenceSafetySql(after)))
  // Sequence values are not MVCC snapshots. Capture the values actually in the
  // verified dump, then compare them exactly on every standby restoration.
  await writeJson(path.join(stage,'payload','sequence-states.json'),sequences)
  return {restored:true,tables:after.length,rows:after.reduce((sum,t)=>sum+t.rows,0),rowDigestsMatch:true,sequencesVerified:true,sequences:sequences.length}
 }finally{if(started)await run(exe('pg_ctl'),['-D',data,'-w','-t','30','-m','fast','stop'],env)}
}
async function fetchPhotos(config,stage,objects){
 const target=path.join(stage,'payload','storage','employee-photos')
 await fs.mkdir(target,{recursive:true})
 const downloaded=[]
 let photoCache=null
 try{
  const state=JSON.parse(await fs.readFile('E:/SimScopeData/Farmplast/PayrollStandby/runtime/status.json','utf8'))
  const releases=path.resolve('E:/SimScopeData/Farmplast/PayrollStandby/releases'),release=path.resolve(state.release||'')
  if(state.mode==='standby'&&state.ready&&path.dirname(release)===releases&&!((await fs.lstat(release)).isSymbolicLink())){
   photoCache={release,map:JSON.parse(await fs.readFile(path.join(release,'photos.json'),'utf8'))}
  }
 }catch{/* Cache misses never prevent an authenticated download. */}
 for(const object of objects){
  if(object.bucket_id!=='employee-photos'||!/^[0-9a-f-]{36}$/i.test(object.id))throw Error('Unexpected storage object identity')
  const url=config.source+'/storage/v1/object/public/employee-photos/'+object.name.split('/').map(encodeURIComponent).join('/')
  const output=safeChild(target,object.id+'.blob'),md5=crypto.createHash('md5')
  const expected=String(object.metadata?.eTag||object.metadata?.etag||'').replaceAll('"','')
  let cached=false
  try{
   const entry=photoCache?.map?.[object.name],cacheFile=entry&&safeChild(path.join(photoCache.release,'photos'),entry.file)
   if(cacheFile&&!((await fs.lstat(cacheFile)).isSymbolicLink())&&(await fs.stat(cacheFile)).size===Number(object.metadata?.size)){
    const digest=crypto.createHash('md5');await pipeline(createReadStream(cacheFile),new Writable({write(chunk,_,next){digest.update(chunk);next()}}))
    if(digest.digest('hex').toLowerCase()===expected.toLowerCase()){await fs.copyFile(cacheFile,output,fs.constants?.COPYFILE_EXCL||1);cached=true}
   }
  }catch{/* Missing or changed cached data is downloaded again. */}
  if(!cached){
   const response=await fetch(url,{redirect:'error',cache:'no-store',signal:AbortSignal.timeout(60000)})
   if(!response.ok||!response.body)throw Error('Employee photo download failed: HTTP '+response.status)
   await pipeline(response.body,new Transform({transform(chunk,_,next){md5.update(chunk);next(null,chunk)}}),createWriteStream(output,{flags:'wx'}))
  }
  const bytes=(await fs.stat(output)).size
  if(Number(object.metadata?.size)!==bytes)throw Error('Employee photo size differs from source snapshot')
  let outputMd5
  if(cached){const copied=crypto.createHash('md5');await pipeline(createReadStream(output),new Writable({write(chunk,_,next){copied.update(chunk);next()}}));outputMd5=copied.digest('hex')}
  else outputMd5=md5.digest('hex')
  if(!/^[0-9a-f]{32}$/i.test(expected)||outputMd5.toLowerCase()!==expected.toLowerCase())throw Error('Employee photo checksum differs from source snapshot')
  downloaded.push({...object,file:'storage/employee-photos/'+object.id+'.blob',bytes,sha256:await sha256(output)})
 }
 return downloaded
}
export function backupPeriod(date,cadence='monthly',timeZone='America/New_York'){
 const parts=new Intl.DateTimeFormat('en-CA',{timeZone,year:'numeric',month:'2-digit',day:'2-digit'}).formatToParts(date)
 const get=type=>Number(parts.find(p=>p.type===type).value)
 const day=new Date(Date.UTC(get('year'),get('month')-1,get('day')))
 if(cadence==='monthly')return day.toISOString().slice(0,7)
 if(cadence!=='weekly')throw Error('Unsupported backup cadence')
 const weekday=day.getUTCDay()||7
 day.setUTCDate(day.getUTCDate()+4-weekday)
 const year=day.getUTCFullYear(),start=new Date(Date.UTC(year,0,1))
 const week=Math.ceil((((day-start)/86400000)+1)/7)
 return year+'-W'+String(week).padStart(2,'0')
}
export async function ensureBackup(cadence='monthly',{fresh=false}={}){
 if(process.platform!=='win32')throw Error('This backup runner requires the configured MSI Windows host')
 const config=JSON.parse(await fs.readFile(path.join(ROOT,'config.json'),'utf8'))
 config.schemas=backupSchemas(config.schemas)
 if(config.project!=='eeobivvwjzakbweluwtm'||config.host!=='db.eeobivvwjzakbweluwtm.supabase.co'||config.user!=='farmplast_msi_backup')throw Error('Unexpected backup source')
 const secret=JSON.parse(await fs.readFile(path.join(ROOT,'private','archive-key.json'),'utf8')),key=Buffer.from(secret.key,'base64')
 if(key.length!==32)throw Error('Invalid archive key')
 const period=fresh?'manual-'+new Date().toISOString().replace(/[:.]/g,'-'):backupPeriod(new Date(),cadence,config.timeZone)
 if(!/^[A-Za-z0-9-]+$/.test(period))throw Error('Invalid backup period')
 const periodFields={period,cadence:fresh?'manual':cadence,...(!fresh&&cadence==='monthly'?{month:period}:{})}
 const snapshots=path.join(ROOT,'snapshots'),final=path.join(snapshots,period)
 await fs.mkdir(snapshots,{recursive:true})
 try{
  const manifest=JSON.parse(await fs.readFile(path.join(final,'manifest.json'),'utf8')),archive=path.join(final,'payroll.tar.enc')
  if(manifest.status!=='verified'||(manifest.period||manifest.month)!==period||manifest.project!==config.project||manifest.keyId!==secret.keyId||!manifest.verification?.restored||!manifest.verification?.rowDigestsMatch)throw Error('Existing backup is not verified')
  if(await sha256(archive)!==manifest.encryptedSha256)throw Error('Existing encrypted archive checksum failed')
  await verifyArchive(archive,key,manifest.plaintextSha256)
  assertBackupCompatibility(manifest,config.schemas)
  // A manifest flag alone is insufficient: inspect the authenticated payload
  // metadata too. Keep the old archive untouched and remove the temporary tar.
  const verifyStage=path.join(snapshots,'.partial-'+crypto.randomUUID())
  await fs.mkdir(verifyStage)
  try{
   const tar=path.join(verifyStage,'verified.tar')
   await decryptArchive(archive,tar,key)
   const context=JSON.parse(await run('C:/Windows/System32/tar.exe',['-xOf',tar,'./context.json'],process.env))
   const sequences=JSON.parse(await run('C:/Windows/System32/tar.exe',['-xOf',tar,'./sequence-states.json'],process.env))
   assertBackupCompatibility(manifest,config.schemas,context.schemas,sequences)
  }finally{await removeStage(verifyStage)}
  return {status:'already_verified',...periodFields,sourceFingerprint:manifest.sourceFingerprint,createdAt:manifest.createdAt,archive,verification:manifest.verification,photos:manifest.photos}
 }catch(error){if(error.code!=='ENOENT')throw error}
 const lockFile=path.join(ROOT,'private','backup.lock'),lock=await fs.open(lockFile,'wx')
 let stage,snapshot
 try{
  await lock.writeFile(JSON.stringify({pid:process.pid,startedAt:new Date().toISOString(),...periodFields}))
  try{await fs.access(final);throw Error('Backup target already exists; operator review required')}catch(error){if(error.code!=='ENOENT')throw error}
  stage=path.join(snapshots,'.partial-'+crypto.randomUUID())
  const payload=path.join(stage,'payload');await fs.mkdir(payload,{recursive:true})
  const env=commonEnv(config)
  const identity=await sqlJson(config,env,"select jsonb_build_object('user',current_user,'readOnly',current_setting('transaction_read_only'),'bypassRls',(select rolbypassrls from pg_roles where rolname=current_user),'version',version(),'appWriteGrants',exists(select 1 from pg_class c where c.relnamespace='public'::regnamespace and c.relkind in('r','p') and has_table_privilege(current_user,c.oid,'INSERT,UPDATE,DELETE,TRUNCATE')))")
  if(identity.user!==config.user||identity.readOnly!=='on'||!identity.bypassRls||identity.appWriteGrants)throw Error('Backup connection is not the expected read-only identity')
  snapshot=await openSnapshot(config,env)
  const before=await sqlJson(config,env,inSnapshot(snapshot.snapshotId,tableDigestSql(config.schemas)))
  assertPayrollSnapshotScope(before)
  const fingerprintSequences=await sqlJson(config,env,inSnapshot(snapshot.snapshotId,sequenceStatesSql(config.schemas)))
  const fingerprintSchema=(await sqlClient(config,env,inSnapshot(snapshot.snapshotId,schemaFingerprintSql(config.schemas)))).trim()
  const actualSourceFingerprint=sourceFingerprint({schemas:config.schemas,tables:before,sequences:fingerprintSequences,schema:fingerprintSchema})
  await writeJson(path.join(payload,'table-checksums.json'),before)
  const roles=await sqlJson(config,env,inSnapshot(snapshot.snapshotId,"select jsonb_agg(jsonb_build_object('rolname',rolname,'rolsuper',rolsuper,'rolcanlogin',rolcanlogin,'rolbypassrls',rolbypassrls,'rolinherit',rolinherit) order by rolname) from pg_roles"))
  await writeJson(path.join(payload,'roles.json'),roles)
  await fs.writeFile(path.join(payload,'roles-nologin.sql'),roles.filter(r=>!r.rolname.startsWith('pg_')&&r.rolname!=='postgres').map(r=>'CREATE ROLE '+ident(r.rolname)+' NOLOGIN;').join('\n')+'\n')
  const context=await sqlJson(config,env,inSnapshot(snapshot.snapshotId,"select jsonb_build_object('extensions',(select jsonb_agg(jsonb_build_object('name',e.extname,'schema',n.nspname,'version',e.extversion)) from pg_extension e join pg_namespace n on n.oid=e.extnamespace),'cron',(select jsonb_agg(jsonb_build_object('jobname',jobname,'schedule',schedule,'command',command,'active',active)) from cron.job),'memberships',(select jsonb_agg(jsonb_build_object('role',r.rolname,'member',u.rolname,'admin',m.admin_option,'inherit',m.inherit_option,'set',m.set_option)) from pg_auth_members m join pg_roles r on r.oid=m.roleid join pg_roles u on u.oid=m.member))"))
  await writeJson(path.join(payload,'context.json'),{...context,project:config.project,source:config.source,createdAt:new Date().toISOString(),identity,schemas:config.schemas,sourceRemainsLive:true,storageFilesScope:config.storageBuckets,restoreNote:'Auth provider settings, API keys, external SACS/ZKT service credentials and live PA climate storage files are not contained in this Payroll backup. Do not enable cron or expose a restored database without a separate cutover decision.'})
  const objects=await sqlJson(config,env,inSnapshot(snapshot.snapshotId,"select coalesce(jsonb_agg(jsonb_build_object('id',id,'bucket_id',bucket_id,'name',name,'metadata',metadata,'created_at',created_at,'updated_at',updated_at) order by name),'[]'::jsonb) from storage.objects where bucket_id='employee-photos'"))
  const dumpFile=path.join(payload,'database.dump')
  await run(path.join(config.pgBin,'pg_dump.exe'),['--format=custom','--compress=6','--no-large-objects','--lock-wait-timeout=10s','--snapshot='+snapshot.snapshotId,'--file='+dumpFile,...config.schemas.map(s=>'--schema='+s)],env)
  await run(path.join(config.pgBin,'pg_restore.exe'),['--schema-only','--file='+path.join(payload,'schema.sql'),dumpFile],env)
  const photos=await fetchPhotos(config,stage,objects)
  await writeJson(path.join(payload,'storage-objects.json'),photos)
  await snapshot.close();snapshot=null
  const verification=await restoreAndCompare(config,stage,before),tar=path.join(stage,'payroll.tar')
  await run('C:/Windows/System32/tar.exe',['-cf',tar,'-C',payload,'.'],process.env)
  const plaintextSha256=await sha256(tar),encrypted=path.join(stage,'payroll.tar.enc')
  await encryptArchive(tar,encrypted,key);await verifyArchive(encrypted,key,plaintextSha256)
  const manifest={format:1,status:'verified',project:config.project,...periodFields,schemas:config.schemas,sourceFingerprint:actualSourceFingerprint,createdAt:new Date().toISOString(),algorithm:'aes-256-gcm',keyId:secret.keyId,
   plaintextSha256,encryptedSha256:await sha256(encrypted),encryptedBytes:(await fs.stat(encrypted)).size,verification,photos:photos.length,retention:'keep_current_verified_after_acceptance',
   employees:before.find(t=>t.relation==='public.employees').rows,payments:before.find(t=>t.relation==='public.employee_payments').rows,
   checks:before.find(t=>t.relation==='public.payroll_checks').rows,postgresTools:(await run(path.join(config.pgBin,'pg_dump.exe'),['--version'],process.env)).trim()}
  const publish=path.join(stage,'complete');await fs.mkdir(publish)
  await fs.rename(encrypted,path.join(publish,'payroll.tar.enc'));await writeJson(path.join(publish,'manifest.json'),manifest)
  await fs.rename(publish,final)
  await removeStage(stage);stage=null
  return {status:'created_and_verified',...periodFields,sourceFingerprint:actualSourceFingerprint,createdAt:manifest.createdAt,archive:path.join(final,'payroll.tar.enc'),verification,photos:photos.length,encryptedBytes:manifest.encryptedBytes}
 }catch(error){
  if(stage)await writeJson(path.join(stage,'failure.json'),{failedAt:new Date().toISOString(),message:error.message})
  if(error.diagnostic&&stage)await fs.writeFile(path.join(stage,'diagnostic-private.log'),error.diagnostic)
  throw error
 }finally{if(snapshot)await snapshot.close().catch(()=>{});await lock.close();await fs.unlink(lockFile)}
}
export const ensureMonth=()=>ensureBackup('monthly')
export const ensureWeek=()=>ensureBackup('weekly')
if(process.argv[1]&&path.resolve(process.argv[1])===fileURLToPath(import.meta.url)){
 try{
  const result=await ensureBackup(process.argv.includes('--ensure-week')?'weekly':'monthly',{fresh:process.argv.includes('--fresh')});await writeJson(path.join(ROOT,'last-status.json'),{...result,checkedAt:new Date().toISOString()});console.log(JSON.stringify(result))
 }catch(error){
  await writeJson(path.join(ROOT,'last-status.json'),{status:'failed',checkedAt:new Date().toISOString(),message:error.message}).catch(()=>{})
  console.error(JSON.stringify({status:'failed',message:error.message}));process.exitCode=1
 }
}
