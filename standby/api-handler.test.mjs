import assert from 'node:assert/strict'
import test from 'node:test'
import {handleApi} from './api-handler.mjs'

const env = {VITE_SUPABASE_URL:'https://standby.invalid/supabase',VITE_SUPABASE_ANON_KEY:'synthetic-anon-key'}
const address = {street:'100 Synthetic Street',city:'Muncy',state:'PA',zip:'17756'}

test('PA lookup route rejects wrong methods, missing auth and invalid input before any network request',async t=>{
 let requests=0
 t.mock.method(globalThis,'fetch',async()=>{requests++;throw Error('No network allowed')})
 for(const method of ['GET','PUT','DELETE']) {
  const response=await handleApi('/api/pa-tax-lookup',{method,body:{address}},env)
  assert.equal(response.status,405)
 }
 assert.equal((await handleApi('/api/pa-tax-lookup',{method:'POST',body:{address}},env)).status,401)
 assert.equal((await handleApi('/api/pa-tax-lookup',{method:'POST',authorization:'Bearer synthetic-token',body:{address:{}}},env)).status,400)
 assert.equal(requests,0)
})

test('PA lookup checks the MSI user token and denies a signed-in nonadmin without contacting DCED',async t=>{
 const calls=[]
 t.mock.method(globalThis,'fetch',async(url,options)=>{
  const parsed=new URL(url);calls.push({url:parsed,options})
  assert.equal(parsed.origin,'https://standby.invalid','All requests are synthetic local-auth reads')
  assert.equal(new Headers(options.headers).get('authorization'),'Bearer synthetic-token')
  if(parsed.pathname==='/supabase/auth/v1/user') return Response.json({id:'00000000-0000-4000-8000-000000000001',email:'synthetic@example.invalid'})
  assert.equal(parsed.pathname,'/supabase/rest/v1/rpc/employee_archive_admin')
  return Response.json(false)
 })
 const response=await handleApi('/api/pa-tax-lookup',{method:'POST',authorization:'Bearer synthetic-token',body:{address}},env)
 assert.equal(response.status,403)
 assert.deepEqual(calls.map(call=>call.url.pathname),['/supabase/auth/v1/user','/supabase/rest/v1/rpc/employee_archive_admin'])
 assert.equal(calls[0].options.method,'GET')
 assert.equal(calls[1].options.method,'POST','The only POST is a read-only administrator capability RPC')
})

test('PA lookup rejects an invalid MSI session before calling the admin RPC or official lookup',async t=>{
 const calls=[]
 t.mock.method(globalThis,'fetch',async(url)=>{
  calls.push(new URL(url).pathname)
  return Response.json({message:'Synthetic invalid token',code:'bad_jwt'},{status:401})
 })
 const response=await handleApi('/api/pa-tax-lookup',{method:'POST',authorization:'Bearer synthetic-token',body:{address}},env)
 assert.equal(response.status,401)
 assert.deepEqual(calls,['/supabase/auth/v1/user'])
})
