import fs from 'node:fs/promises'
import path from 'node:path'
import crypto from 'node:crypto'

// Catalog definitions only: no employee data or credentials. Local reserve
// guards are verified separately and deliberately excluded from source parity.
export const schemaSql = `SET search_path=pg_catalog; WITH objects AS (
 SELECT 'relation' kind,n.nspname||'.'||c.relname name,
 jsonb_build_object('kind',c.relkind,'rls',c.relrowsecurity,'forceRls',c.relforcerowsecurity,'acl',(SELECT jsonb_agg(v::text ORDER BY v::text) FROM unnest(coalesce(c.relacl,acldefault('r',c.relowner))) v),'owner',pg_get_userbyid(c.relowner),'view',CASE WHEN c.relkind IN ('v','m') THEN pg_get_viewdef(c.oid,true) END) definition
 FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace WHERE c.relkind IN ('r','p','v','m','S')
 UNION ALL SELECT 'column',n.nspname||'.'||c.relname||'.'||a.attname,
 jsonb_build_object('type',format_type(a.atttypid,a.atttypmod),'notNull',a.attnotnull,'default',pg_get_expr(d.adbin,d.adrelid),'acl',a.attacl::text)
 FROM pg_attribute a JOIN pg_class c ON c.oid=a.attrelid JOIN pg_namespace n ON n.oid=c.relnamespace LEFT JOIN pg_attrdef d ON d.adrelid=c.oid AND d.adnum=a.attnum WHERE a.attnum>0 AND NOT a.attisdropped AND c.relkind IN ('r','p','v','m')
 UNION ALL SELECT 'constraint',n.nspname||'.'||c.relname||'.'||x.conname,to_jsonb(pg_get_constraintdef(x.oid,true)) FROM pg_constraint x JOIN pg_class c ON c.oid=x.conrelid JOIN pg_namespace n ON n.oid=c.relnamespace
 UNION ALL SELECT 'index',n.nspname||'.'||c.relname,to_jsonb(pg_get_indexdef(c.oid)) FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace WHERE c.relkind='i'
 UNION ALL SELECT 'function',n.nspname||'.'||p.proname||'('||pg_get_function_identity_arguments(p.oid)||')',jsonb_build_object('definition',pg_get_functiondef(p.oid),'acl',(SELECT jsonb_agg(v::text ORDER BY v::text) FROM unnest(coalesce(p.proacl,acldefault('f',p.proowner))) v),'owner',pg_get_userbyid(p.proowner)) FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace WHERE p.prokind IN ('f','p')
 UNION ALL SELECT 'trigger',n.nspname||'.'||c.relname||'.'||t.tgname,jsonb_build_object('definition',pg_get_triggerdef(t.oid,true),'enabled',t.tgenabled) FROM pg_trigger t JOIN pg_class c ON c.oid=t.tgrelid JOIN pg_namespace n ON n.oid=c.relnamespace WHERE NOT t.tgisinternal AND t.tgname NOT LIKE 'farmplast_reserve_ro_%'
 UNION ALL SELECT 'policy',n.nspname||'.'||c.relname||'.'||p.polname,jsonb_build_object('command',p.polcmd,'permissive',p.polpermissive,'roles',(SELECT jsonb_agg(CASE WHEN r=0 THEN 'public' ELSE pg_get_userbyid(r) END ORDER BY CASE WHEN r=0 THEN 'public' ELSE pg_get_userbyid(r) END) FROM unnest(p.polroles) r),'using',pg_get_expr(p.polqual,p.polrelid),'check',pg_get_expr(p.polwithcheck,p.polrelid)) FROM pg_policy p JOIN pg_class c ON c.oid=p.polrelid JOIN pg_namespace n ON n.oid=c.relnamespace
 UNION ALL SELECT 'schema',n.nspname,jsonb_build_object('acl',(SELECT jsonb_agg(v::text ORDER BY v::text) FROM unnest(coalesce(n.nspacl,acldefault('n',n.nspowner))) v),'owner',pg_get_userbyid(n.nspowner)) FROM pg_namespace n
) SELECT coalesce(jsonb_agg(jsonb_build_object('kind',kind,'name',name,'definition',definition) ORDER BY kind,name),'[]'::jsonb) FROM objects WHERE split_part(name,'.',1) IN ('public','employee_presence_private','farmplast_zkt_private');`

export const fingerprint = catalog => crypto.createHash('sha256').update(JSON.stringify(catalog)).digest('hex')
export async function fileInventory(root) {
 const entries=[]
 async function visit(dir) {
  for(const item of (await fs.readdir(dir,{withFileTypes:true})).sort((a,b)=>a.name.localeCompare(b.name))) {
   if(item.name==='node_modules'||item.name==='build-manifest.json')continue
   const file=path.join(dir,item.name)
   if(item.isSymbolicLink())throw Error('Release cannot contain symlinks')
   if(item.isDirectory())await visit(file)
   else entries.push([path.relative(root,file).replaceAll('\\','/'),crypto.createHash('sha256').update(await fs.readFile(file)).digest('hex')])
  }
 }
 await visit(root);return entries
}
export async function checkCompatibility({state,webRoot,appRoot,schemaFingerprint}) {
 const lastCompatibilityCheck=new Date().toISOString()
 let manifest
 try {
  manifest=JSON.parse(await fs.readFile(path.join(webRoot,'build-manifest.json'),'utf8'))
  if(!/^[a-f0-9]{40}$/.test(manifest.appCommitSha)||!Number.isFinite(Date.parse(manifest.appBuiltAt)))throw Error('Invalid build provenance')
  if(manifest.schemaFingerprint!==schemaFingerprint)throw Error('Schema changed since tested build')
  if(JSON.stringify(manifest.webFiles)!==JSON.stringify(await fileInventory(webRoot)))throw Error('Installed web files differ from tested build')
  if(JSON.stringify(manifest.appFiles)!==JSON.stringify(await fileInventory(appRoot)))throw Error('Installed handlers differ from tested build')
  if(!manifest.testsPassed)throw Error('Build tests not confirmed')
  return {appCommitSha:manifest.appCommitSha,appBuiltAt:manifest.appBuiltAt,schemaFingerprint,snapshotAt:state.snapshotAt,snapshotHash:state.snapshotHash,compatibilityStatus:'verified',lastCompatibilityCheck}
 } catch(error) {
  return {appCommitSha:manifest?.appCommitSha??null,appBuiltAt:manifest?.appBuiltAt??null,schemaFingerprint,snapshotAt:state.snapshotAt,snapshotHash:state.snapshotHash,compatibilityStatus:'unverified',lastCompatibilityCheck,compatibilityReason:error.message}
 }
}
