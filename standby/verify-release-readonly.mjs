// MSI acceptance using an existing local administrator and a short-lived JWT.
// No account fixtures, source writes, issued checks, payments or terminal calls.
import assert from 'node:assert/strict'
import crypto from 'node:crypto'
import fs from 'node:fs/promises'
import path from 'node:path'
import {pathToFileURL} from 'node:url'
import {ROOT,BACKUPS,readJson,writeJson,sql,literal} from './runtime-utils.mjs'

const state=await readJson(path.join(ROOT,'runtime/status.json'))
assert.equal(state.mode,'standby');assert.equal(state.ready,true)
const config=await readJson(path.join(ROOT,'config.json'))
assert.equal(config.mode,'standby')
const build=await readJson(path.join(ROOT,'runtime/public-build.json'))
if(process.argv[2])assert.equal(build.applicationCommit,process.argv[2])
const helpers=await import(pathToFileURL(path.join(BACKUPS,'scripts/monthly-payroll.mjs')).href)
const digests=async()=>JSON.parse((await sql(state.generation,helpers.tableDigestSql(helpers.PAYROLL_BUSINESS_SCHEMAS)+';')).trim())
const sequence=async()=>JSON.parse((await sql(state.generation,"select jsonb_build_object('value',last_value,'called',is_called) from public.payroll_checks_check_number_seq;")).trim())
const before=await digests(),sequenceBefore=await sequence()
const credentials=await readJson(path.join(ROOT,'private/credentials.json'))
const admin=(await sql(state.generation,"select p.id from public.profiles p join auth.users u on u.id=p.id where p.role='admin' order by p.id limit 1;")).trim()
assert.match(admin,/^[0-9a-f-]{36}$/)
const encode=value=>Buffer.from(JSON.stringify(value)).toString('base64url')
const now=Math.floor(Date.now()/1000)
const body=encode({alg:'HS256',typ:'JWT'})+'.'+encode({sub:admin,role:'authenticated',aud:'authenticated',iat:now,exp:now+600})
const token=body+'.'+crypto.createHmac('sha256',credentials.jwtSecret).update(body).digest('base64url')
const headers={Authorization:'Bearer '+token,apikey:credentials.anonKey,'Content-Type':'application/json'}
const base='http://127.0.0.1:18640'
const request=async(route,options={})=>fetch(base+route,{headers,...options,signal:AbortSignal.timeout(15000)})
async function rpc(name,args){
 const response=await request('/supabase/rest/v1/rpc/'+name,{method:'POST',body:JSON.stringify(args)})
 assert.equal(response.status,200,name+' should be readable in standby')
 return response.json()
}
const health=await request('/healthz').then(response=>response.json())
assert.equal(health.applicationCommit,build.applicationCommit)
assert.equal(health.mode,'standby');assert.equal(health.ready,true)
assert.equal((await fetch(base+'/supabase/rest/v1/employees?select=id&limit=1')).status,401)
assert.equal((await request('/supabase/rest/v1/employees?select=id&limit=1')).status,200)

const {restoreArchivedPayroll}=await import(pathToFileURL(path.join(ROOT,'app/client/src/utils/restoreArchivedPayroll.js')).href)
const archive=[]
for(const number of [12746,12770]){
 const listing=await rpc('list_printed_checks',{p_search:String(number),p_status:'all',p_limit:25,p_offset:0})
 assert.equal(listing.rows.length,1)
 const row=listing.rows[0]
 assert.equal(row.check_number,number)
 const detail=await rpc('get_printed_check_details',{p_archive_id:row.archive_id})
 const context=await rpc('get_archived_check_reconstruction',{p_check_id:detail.check.id})
 const restored=restoreArchivedPayroll(context)
 assert.equal(Number(restored.totals.netPay),Number(detail.check.net_pay))
 assert.equal(restored.rows.length,7)
 assert.equal(restored.sections.time.source,number===12746?'reconstructed':'snapshot')
 assert.equal(restored.sections.taxes.source,number===12746?'recorded-total':'snapshot')
 archive.push({number,amount:restored.totals.netPay,time:restored.sections.time.source,taxes:restored.sections.taxes.source,ytd:restored.sections.ytd.source})
}

let blocked=0
for(const name of ['reserve_check_number','stage_check_print','confirm_check_printed','confirm_archived_check_printed','cancel_check_print','next_payroll_check_number','void_manual_check']){
 for(const method of ['GET','HEAD','POST']){
  const response=await request('/supabase/rest/v1/rpc/'+name,{method,...(method==='POST'?{body:'{}'}:{})})
  assert.equal(response.status,423,method+' '+name+' must be blocked before reaching PostgreSQL')
  blocked++
 }
}
assert.equal((await request('/supabase/rest/v1/employees?id=eq.00000000-0000-0000-0000-000000000000',{method:'PATCH',body:'{}'})).status,423)
assert.equal((await request('/api/pa-tax-lookup',{method:'POST',body:'{}'})).status,423)
assert.equal((await request('/api/sync-sacs',{method:'POST',body:'{}'})).status,423)
const bridge=await request('/api/reserve/bridge-health',{headers:{Authorization:'Bearer '+credentials.serviceKey,apikey:credentials.serviceKey}}).then(response=>response.json())
assert.equal(bridge.commandsEnabled,false)

// READ ONLY is a second barrier: even a regression in the copied local fence
// cannot consume a sequence value while this probe checks its early rejection.
let allocatorFenced=false
try{
 // The legacy helper is intentionally not executable by authenticated. Probe
 // its copied internal fence as the local database owner, inside READ ONLY.
 await sql(state.generation,"BEGIN READ ONLY;SELECT set_config('request.jwt.claims',"+literal(JSON.stringify({sub:admin,role:'authenticated'}))+",true);SELECT public.next_payroll_check_number();ROLLBACK;")
}catch(error){
 allocatorFenced=Boolean(error.diagnostic?.includes('Payroll reserve is read-only'))
 if(!allocatorFenced)throw error
}
assert.equal(allocatorFenced,true)
const photoMap=await readJson(path.join(state.release,'photos.json'))
for(const [name,photo]of Object.entries(photoMap)){
 const response=await request('/supabase/storage/v1/object/public/employee-photos/'+name.split('/').map(encodeURIComponent).join('/'))
 assert.equal(response.status,200)
 const actual=Buffer.from(await response.arrayBuffer())
 const expected=await fs.readFile(path.join(state.release,'photos',photo.file))
 assert.equal(crypto.createHash('sha256').update(actual).digest('hex'),crypto.createHash('sha256').update(expected).digest('hex'))
}
assert.deepEqual(await sequence(),sequenceBefore)
assert.deepEqual(await digests(),before)
const report={verifiedAt:new Date().toISOString(),applicationCommit:build.applicationCommit,snapshotAt:state.snapshotAt,generation:state.generation,mode:state.mode,tables:state.tables,protectedTables:state.protectedTables,photos:Object.keys(photoMap).length,archive,blockedMutationRequests:blocked,databaseAllocatorFenced:true,businessRowsUnchanged:true,checkSequenceUnchanged:true,sequence:sequenceBefore}
await writeJson(path.join(ROOT,'runtime/acceptance-current-readonly.json'),report)
console.log(JSON.stringify(report))
