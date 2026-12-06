import test from 'node:test'
import assert from 'node:assert/strict'
import http from 'node:http'
import fs from 'node:fs/promises'
import path from 'node:path'
import os from 'node:os'
import {createGateway,restDecision} from './gateway.mjs'
const archiveReads=['list_printed_checks','get_printed_check_details','get_archived_check_reconstruction']
const forbiddenRpcs=['next_payroll_check_number','create_payroll_check','mark_payroll_check_printed','issue_manual_check','void_manual_check','void_payroll_check','reserve_check_number','stage_check_print','confirm_check_printed','confirm_archived_check_printed','cancel_check_print','save_employee_plant_transfer','restore_former_employee','terminate_employee','rebuild_employee_work_log_day_from_zkt','ch1_command','ch1_firmware_unlock','chiller_ota_queue','get_or_create_check','preview_mutating_security_definer']
test('reserve permits audited read RPCs for GET/HEAD/POST but never unknown or mutating RPCs',()=>{
 for(const method of ['GET','HEAD','POST']){
  for(const name of [...archiveReads,'employee_feature_flags_status','preview_employee_plant_transfer'])assert.equal(restDecision(method,'/rest/v1/rpc/'+name,'standby'),'proxy',`${method} ${name}`)
  for(const name of forbiddenRpcs)assert.equal(restDecision(method,'/rest/v1/rpc/'+name,'standby'),'blocked',`${method} ${name}`)
  for(const name of ['refresh_employee_presence','process_zkt_attendance_to_work_logs'])assert.equal(restDecision(method,'/rest/v1/rpc/'+name,'standby'),'snapshot')
 }
 for(const method of ['POST','PATCH','PUT','DELETE'])assert.equal(restDecision(method,'/rest/v1/employees','standby'),'blocked')
 for(const method of ['PATCH','PUT','DELETE'])assert.equal(restDecision(method,'/rest/v1/rpc/list_printed_checks','standby'),'blocked')
 for(const route of ['/rest/v1/rpc','/rest/v1/rpc/','/rest/v1/rpc/reserve_check_number/','/rest/v1/RPC/reserve_check_number','/rest/v1//rpc/reserve_check_number','/rest/v1/%72pc/reserve_check_number','/rest/v1/rpc/%72eserve_check_number','/rest/v1/rpc/list_printed_checks/anything'])assert.equal(restDecision('GET',route,'standby'),'blocked',route)
 assert.equal(restDecision('GET','/rest/v1/payroll_checks','standby'),'proxy')
 assert.equal(restDecision('HEAD','/rest/v1/manual_checks','standby'),'proxy')
 assert.equal(restDecision('POST','/rest/v1/rpc/create_payroll_check','active'),'proxy')
 assert.equal(restDecision('GET','/rest/v1/rpc/reserve_check_number','unknown'),'blocked')
})

test('upstream connection failures return 503 without terminating the gateway',async t=>{
 const server=http.createServer(createGateway({
  readStatus:async()=>({ready:true,mode:'standby'}),readBuild:async()=>({url:'https://reserve.invalid'}),readPhotos:async()=>({}),webRoot:os.tmpdir(),
  fetcher:async url=>{if(url.endsWith('/user'))return Response.json({id:'00000000-0000-4000-8000-000000000001'});throw Error('simulated upstream failure')}
 }))
 await new Promise(yes=>server.listen(0,'127.0.0.1',yes));t.after(()=>new Promise(yes=>server.close(yes)))
 const base='http://127.0.0.1:'+server.address().port
 assert.equal((await fetch(base+'/supabase/rest/v1/employees',{headers:{Authorization:'Bearer user-token'}})).status,503)
 assert.equal((await fetch(base+'/healthz')).status,200)
 assert.equal((await fetch(base+'/supabase/auth/v1/token',{method:'POST',body:'{}'})).status,503)
 assert.equal((await fetch(base+'/healthz')).status,200)
})
test('HTTP gateway authenticates reads, blocks writes/workers/external actions, sets a photo cookie and cannot redirect REST to another host',async t=>{
 const root=await fs.mkdtemp(path.join(os.tmpdir(),'farmplast-gateway-test-'))
 t.after(async()=>{assert.ok(root.startsWith(path.resolve(os.tmpdir())+path.sep));assert.ok(path.basename(root).startsWith('farmplast-gateway-test-'));await fs.rm(root,{recursive:true})})
 await fs.writeFile(path.join(root,'index.html'),'<h1>Reserve</h1>')
 const service='header.'+Buffer.from(JSON.stringify({role:'service_role'})).toString('base64url')+'.signature'
 const calls=[]
 const server=http.createServer(createGateway({
  readStatus:async()=>({ready:true,mode:'standby',snapshotAt:'2026-11-17T00:00Z'}),readBuild:async()=>({url:'https://reserve.invalid',anonKey:'not-for-health-output',applicationCommit:'1234567890abcdef',applicationUpdatedAt:'2026-12-06T20:00:00Z'}),readPhotos:async()=>({}),webRoot:root,
  apiHandler:()=>{throw Error('External integration must not run')},
  fetcher:async(url,options)=>{
   calls.push({url,method:options.method||'GET'})
   if(url==='http://127.0.0.1:18623/user')return new Response(JSON.stringify(options.headers.Authorization==='Bearer user-token'?{id:'00000000-0000-4000-8000-000000000001'}:{}),{status:options.headers.Authorization==='Bearer user-token'?200:401})
   if(url.startsWith('http://127.0.0.1:18623/token'))return Response.json({access_token:'user-token',expires_in:3600})
   if(url==='http://127.0.0.1:18621/')return new Response('{}',{status:options.headers.Authorization==='Bearer '+service?200:401})
   assert.ok(url.startsWith('http://127.0.0.1:18621/'))
   return Response.json([{photo_url:'https://eeobivvwjzakbweluwtm.supabase.co/storage/v1/object/public/employee-photos/test.jpg'}])
  }
 }))
 await new Promise(yes=>server.listen(0,'127.0.0.1',yes));t.after(()=>new Promise(yes=>server.close(yes)))
 const base='http://127.0.0.1:'+server.address().port
 assert.equal((await fetch(base+'/supabase/rest/v1/employees')).status,401)
 for(const route of ['/healthz','/api/standby-status']){
  const health=await (await fetch(base+route)).json()
  assert.equal(health.applicationCommit,'1234567890abcdef');assert.equal(health.applicationUpdatedAt,'2026-12-06T20:00:00Z')
  assert.equal(health.mode,'standby');assert.equal(health.ready,true);assert.equal(health.snapshotAt,'2026-11-17T00:00Z')
  assert.equal(health.anonKey,undefined);assert.ok(!JSON.stringify(health).includes('not-for-health-output'))
 }
 const headers={Authorization:'Bearer user-token','Content-Type':'application/json'}
 const employees=await fetch(base+'/supabase/rest/v1/employees',{headers})
 assert.equal(employees.status,200);assert.match((await employees.json())[0].photo_url,/^https:\/\/reserve.invalid\//)
 const writesBefore=calls.length
 for(const route of ['/supabase/rest/v1/employees','/supabase/rest/v1/rpc/create_payroll_check','/api/sync-sacs']){
  assert.equal((await fetch(base+route,{method:'POST',headers,body:'{}'})).status,423)
 }
 assert.ok(calls.slice(writesBefore).every(call=>call.url.endsWith('/user')))
 const blockedBefore=calls.length
 for(const method of ['GET','HEAD','POST'])for(const rpc of forbiddenRpcs){
  const options={method,headers,...(method==='POST'?{body:'{}'}:{})}
  assert.equal((await fetch(base+'/supabase/rest/v1/rpc/'+rpc,options)).status,423,`${method} ${rpc}`)
 }
 for(const alias of ['%72pc/reserve_check_number','rpc/%72eserve_check_number','RPC/reserve_check_number','rpc/reserve_check_number/'])assert.equal((await fetch(base+'/supabase/rest/v1/'+alias,{headers})).status,423)
 for(const method of ['PATCH','PUT','DELETE'])for(const table of ['manual_checks','manual_check_voids','payroll_checks','employee_payments','check_print_reservations','employee_tax_addresses'])assert.equal((await fetch(base+'/supabase/rest/v1/'+table,{method,headers,body:'{}'})).status,423)
 for(const method of ['GET','POST'])for(const endpoint of ['/api/pa-tax-lookup','/api/sync-sacs'])assert.equal((await fetch(base+endpoint,{method,headers,...(method==='POST'?{body:'{}'}:{})})).status,423)
 assert.ok(calls.slice(blockedBefore).every(call=>call.url.endsWith('/user')),'No blocked operation may reach the data upstream')
 const readBefore=calls.length
 for(const method of ['GET','HEAD','POST'])for(const rpc of archiveReads)assert.equal((await fetch(base+'/supabase/rest/v1/rpc/'+rpc,{method,headers,...(method==='POST'?{body:'{}'}:{})})).status,200)
 assert.equal(calls.slice(readBefore).filter(call=>call.url.startsWith('http://127.0.0.1:18621/')&&call.url!=='http://127.0.0.1:18621/').length,9)
 const cachedBefore=calls.length
 for(const method of ['GET','HEAD','POST'])assert.equal((await fetch(base+'/supabase/rest/v1/rpc/refresh_employee_presence',{method,headers,...(method==='POST'?{body:'{}'}:{})})).status,200)
 assert.ok(calls.slice(cachedBefore).every(call=>call.url.endsWith('/user')),'Cache-only refresh must not execute even through GET/HEAD')

 assert.equal((await fetch(base+'/supabase/rest/v1/rpc/process_zkt_attendance_to_work_logs',{method:'POST',headers,body:'{}'})).status,200)
 assert.equal((await fetch(base+'/supabase/rest/v1/zkt_bridge_commands',{headers:{Authorization:'Bearer '+service}})).status,423)
 assert.equal((await fetch(base+'/api/reserve/bridge-health',{headers:{Authorization:'Bearer '+service}})).status,200)
 const bad='header.'+Buffer.from(JSON.stringify({role:'service_role'})).toString('base64url')+'.wrong'
 assert.equal((await fetch(base+'/api/reserve/bridge-health',{headers:{Authorization:'Bearer '+bad}})).status,401)
 const login=await fetch(base+'/supabase/auth/v1/token?grant_type=password',{method:'POST',headers:{'Content-Type':'application/json'},body:'{}'})
 assert.match(login.headers.get('set-cookie'),/HttpOnly; Secure; SameSite=Strict/)
 assert.equal((await fetch(base+'/supabase/rest/v1/profiles',{headers:{Cookie:'fp_payroll_reserve=user-token'}})).status,200)
 const count=calls.length
 await fetch(base+'/supabase/rest/v1@evil.invalid/employees',{headers})
 assert.equal(calls.length,count)
 assert.equal((await fetch(base+'/supabase/auth/v1/admin/users',{method:'POST',headers,body:'{}'})).status,423)
 assert.equal((await fetch(base+'/supabase/rest/v1/employees',{headers:{...headers,Origin:'https://evil.invalid'}})).status,403)
})
