import assert from 'node:assert/strict'
import test from 'node:test'
import {verifyCurrentRelease,verifyStandby,parseVerificationArgs} from './verify-release-readonly.mjs'
import {restoreArchivedPayroll} from '../client/src/utils/restoreArchivedPayroll.js'

const admin='10000000-0000-4000-8000-000000000001'
const checkId='20000000-0000-4000-8000-000000000001'
const employee='30000000-0000-4000-8000-000000000001'
const clone=value=>structuredClone(value)
function fixture(options={}){
 const state={mode:'standby',ready:true,snapshotAt:'2026-12-06T18:00:00Z',snapshotHash:'synthetic-snapshot-hash',generation:'payroll_20261206180000_aabbcc',release:'synthetic-release',tables:5,protectedTables:5}
 const config={mode:'standby',project:'eeobivvwjzakbweluwtm',clusterName:'farmplast-payroll-standby'}
 const build={applicationCommit:'synthetic-current-commit'}
 const before=[{relation:'public.employees',rows:1,digest:'employees'},{relation:'public.payroll_checks',rows:options.empty?0:1,digest:'checks'},
  {relation:'public.check_print_reservations',rows:0,digest:'requests'},{relation:'farmplast_check_print_private.free_numbers',rows:0,digest:'pool'},
  {relation:'farmplast_check_print_private.payroll_claims',rows:0,digest:'claims'}]
 const fences={mode:'standby',relations:before.map(row=>({relation:row.relation,row:true,truncate:true})),
  allocators:[{signature:'public.next_payroll_check_number()',gated:true},{signature:'farmplast_check_print_private.lock_printing()',gated:true}],
  readRpcs:Array.from({length:3},()=>({present:true,stable:true,authenticated:true,anon:false,service:false}))}
 if(options.missingFence)fences.relations[0].truncate=false
 const saved={id:checkId,employee_id:employee,check_number:19001,pay_period_start:'2026-11-23',pay_period_end:'2026-11-29',
  regular_hours:40,overtime_hours:0,regular_labor:100,overtime_labor:0,gross_pay:100,employee_tax:10,
  rent:0,electric:0,water:0,clean:0,transport:0,net_pay:90,status:'printed',created_at:'2026-12-05T17:00:00Z',tax_snapshot:null}
 const row={archive_id:'payroll:'+checkId,kind:'payroll',source:'issued',status:'printed',check_id:checkId,request_id:null,check_number:19001,amount:90,pay_date:'2026-12-05'}
 const detail={row,check:saved,reservation:null,employee:null,payments:[]}
 const context={check_id:checkId,employee_id:employee,period_start:saved.pay_period_start,period_end:saved.pay_period_end,check:saved,
  archive_pay_date:'2026-12-05',snapshot_pay_date:null,pay_date:'2026-12-05',historical_employee:null,source:'current_saved_program_records',original_snapshot:false,
  as_of:saved.created_at,pay_date_source:'archive',employee:null,work_logs:[],payments:[],checks:[saved],employment_periods:[]}
 if(options.badContext)delete context.employment_periods
 const calls={sql:[],fetch:[],written:[],reads:{}}
 const count=key=>calls.reads[key]=(calls.reads[key]||0)+1
 const dependencies={
  async readJson(file){
   if(file.endsWith('status.json')){const value=clone(state);if(count('state')>1&&options.changedGeneration)value.generation='payroll_20261206190000_aabbcc';return value}
   if(file.endsWith('config.json'))return clone(config)
   if(file.endsWith('public-build.json')){const value=clone(build);if(count('build')>1&&options.changedBuild)value.applicationCommit='other-commit';return value}
   if(file.endsWith('credentials.json'))return {jwtSecret:'synthetic-private-secret',anonKey:'synthetic-anon',serviceKey:'synthetic-service'}
   if(file.endsWith('photos.json'))return {}
   throw Error('Unexpected synthetic file '+file)
  },
  async writeJson(file,value){calls.written.push({file,value})},
  async sql(database,query){
   calls.sql.push({database,query})
   assert.match(query,/BEGIN READ ONLY;/);assert.match(query,/ROLLBACK;/)
   assert.doesNotMatch(query,/^\s*(?:INSERT|UPDATE|DELETE|CREATE|ALTER|DROP|TRUNCATE)\s/im,'Acceptance must not issue a business mutation')
   const label=query.match(/verifyStandby:([\w-]+)/)?.[1]
   if(label==='cluster')return 'farmplast-payroll-standby:payroll_base'
   if(label==='digests'){const rows=clone(before);if(count('digests')>1&&options.changedRows)rows[0].rows++;return JSON.stringify(rows)}
   if(label==='sequence')return JSON.stringify({value:count('sequence')>1&&options.changedSequence?'19002':'19001',called:true})
   if(label==='fences')return JSON.stringify(fences)
   if(label==='admin')return JSON.stringify({id:admin})
   if(label==='recent-payroll')return JSON.stringify(options.empty?[]:[{id:checkId,check_number:19001}])
   if(label==='allocator-probe'){
    if(options.unguardedAllocator)throw Object.assign(Error('Read-only nextval prevented'),{diagnostic:'cannot execute nextval() in a read-only transaction'})
    throw Object.assign(Error('Allocator rejected'),{diagnostic:'ERROR: Payroll reserve is read-only until activation'})
   }
   throw Error('Unexpected synthetic SQL '+label)
  },
  async fetcher(url,request){
   const parsed=new URL(url),route=parsed.pathname,body=JSON.parse(request.body||'{}')
   calls.fetch.push({url:parsed,request,body})
   assert.equal(parsed.origin,'http://127.0.0.1:18640','No request may leave the local synthetic gateway')
   if(route==='/healthz')return Response.json({...build,mode:'standby',ready:true})
   if(route==='/supabase/rest/v1/employees')return new Response('[]',{status:request.method==='PATCH'?423:new Headers(request.headers).has('authorization')?200:401})
   if(route==='/api/reserve/bridge-health')return Response.json({commandsEnabled:false})
   if(route.startsWith('/api/'))return new Response('{}',{status:423})
   const name=route.split('/').at(-1)
   if(name==='list_printed_checks')return Response.json(options.empty?{rows:[],count:0}:{rows:[row],count:1})
   if(name==='get_printed_check_details')return Response.json(detail)
   if(name==='get_archived_check_reconstruction')return Response.json(context)
   return new Response('{}',{status:options.gatewayMutationAllowed&&name==='confirm_check_printed'&&request.method==='POST'?200:423})
  },
  async readFile(){throw Error('Empty photo fixture must not read a binary')},
  async loadBackupHelpers(){return {PAYROLL_BUSINESS_SCHEMAS:['public','employee_presence_private','farmplast_zkt_private','farmplast_check_print_private'],tableDigestSql:()=>'select synthetic_digests()'}},
  async loadRestorer(){return {restoreArchivedPayroll:context=>{
   const restored=restoreArchivedPayroll(context)
   if(options.changedRestoredHours)restored.totals.mainHours=999
   return restored
  }}},
  now:()=>new Date('2026-12-06T19:00:00Z'),
 }
 return {dependencies,calls,state,build}
}

test('module exports are import-safe and CLI retains positional commit plus explicit options',()=>{
 assert.equal(verifyStandby,verifyCurrentRelease)
 assert.deepEqual(parseVerificationArgs(['commit-a']),{expectedCommit:'commit-a'})
 assert.deepEqual(parseVerificationArgs(['--expected-commit','commit-b','--report','synthetic.json']),{expectedCommit:'commit-b',reportPath:'synthetic.json'})
 assert.deepEqual(parseVerificationArgs(['--no-report']),{report:false})
 for(const args of [['--expected-commit'],['--report'],['--other'],['a','b']])assert.throws(()=>parseVerificationArgs(args))
})
test('generic current-release acceptance dynamically selects a different saved check and accepts unavailable historical evidence',async()=>{
 const {dependencies,calls,state}=fixture()
 const report=await verifyStandby({expectedCommit:'synthetic-current-commit',dependencies})
 assert.equal(report.applicationCommit,'synthetic-current-commit');assert.equal(report.generation,state.generation);assert.equal(report.snapshotHash,state.snapshotHash)
 assert.deepEqual(report.archive,[{number:19001,amount:90,time:'unavailable',taxes:'recorded-total',ytd:'unavailable'}])
 assert.equal(report.archiveCount,1);assert.equal(report.blockedMutationRequests,21);assert.equal(report.databaseFencesVerified,true)
 assert.equal(report.businessRowsUnchanged,true);assert.equal(report.checkSequenceUnchanged,true);assert.equal(report.photos,0)
 assert.equal(calls.written.length,1);assert.ok(calls.written[0].file.endsWith('acceptance-current-readonly.json'))
 assert.equal(calls.reads.digests,2);assert.equal(calls.reads.sequence,2)
 assert.equal(calls.fetch.filter(call=>call.url.pathname.includes('get_archived_check_reconstruction')).length,1)
 assert.ok(!JSON.stringify(report).includes('synthetic-private-secret'),'Reports must never contain signing credentials')
 assert.ok(calls.sql.every(call=>!call.query.includes('12746')&&!call.query.includes('12770')))
})
test('a current copy with no checks is valid; no details/reconstruction or number allocation is required',async()=>{
 const {dependencies,calls}=fixture({empty:true})
 const report=await verifyStandby({report:false,dependencies})
 assert.deepEqual(report.archive,[]);assert.equal(report.archiveCount,0);assert.equal(calls.written.length,0)
 assert.equal(calls.fetch.filter(call=>/get_printed_check_details|get_archived_check_reconstruction/.test(call.url.pathname)).length,0)
 assert.equal(report.blockedMutationRequests,21)
})
test('an expected-commit mismatch fails before any SQL, HTTP or acceptance marker write',async()=>{
 const {dependencies,calls}=fixture()
 await assert.rejects(verifyStandby({expectedCommit:'wrong-release',dependencies}),/Unexpected application release/)
 assert.equal(calls.sql.length,0);assert.equal(calls.fetch.length,0);assert.equal(calls.written.length,0)
})
for(const [name,flag,pattern]of [
 ['gateway permits a mutation','gatewayMutationAllowed',/must be blocked/],
 ['reconstruction field contract is incompatible','badContext',/employment_periods/],
 ['UI restoration changes the recorded hours','changedRestoredHours',/saved regular_hours/],
 ['the copied allocator lacks its early custom gate','unguardedAllocator',/Read-only nextval prevented/],
 ['business rows change','changedRows',/business rows or counts/],
 ['the check sequence changes','changedSequence',/number sequence/],
 ['the data generation changes','changedGeneration',/data copy changed/],
 ['the application changes','changedBuild',/app changed/],
])test(`no success marker when ${name}; before/after invariants are still checked`,async()=>{
 const {dependencies,calls}=fixture({[flag]:true})
 await assert.rejects(verifyStandby({dependencies}),pattern)
 assert.equal(calls.written.length,0)
 assert.equal(calls.reads.digests,2);assert.equal(calls.reads.sequence,2)
})
test('missing table fences fail closed before any authenticated HTTP request',async()=>{
 const {dependencies,calls}=fixture({missingFence:true})
 await assert.rejects(verifyStandby({dependencies}),/enabled standby write fence/)
 assert.equal(calls.fetch.length,0);assert.equal(calls.written.length,0)
})
