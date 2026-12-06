import test from 'node:test'
import assert from 'node:assert/strict'
import { PostgrestClient } from '@supabase/postgrest-js'
import { createManualCheckRequest, isManualCheckVoid, issueManualCheck, loadManualCheck, loadManualChecks, manualCheckForm, voidManualCheck } from '../src/utils/manualCheckPersistence.js'

const form = {payee:' Synthetic Payee ',payDate:'2026-12-05',amount:'1234.56',memo:' Test memo ',checkNumber:'999999'}
function database({loseFirstResponse=false}={}) {
  let number=15000
  const rows=new Map(), calls=[]
  return {rows,calls,get number(){return number},async rpc(name,args){
    assert.equal(name,'issue_manual_check');calls.push(structuredClone(args))
    if(!rows.has(args.p_request_id)) rows.set(args.p_request_id,{id:crypto.randomUUID(),request_id:args.p_request_id,check_number:++number,payee:args.p_payee,pay_date:args.p_pay_date,amount_cents:args.p_amount_cents,memo:args.p_memo})
    if(loseFirstResponse&&calls.length===1) return {error:{message:'Lost response after commit'}}
    return {data:rows.get(args.p_request_id),error:null}
  }}
}
test('the server assigns a number; concurrent client clicks share one request and saved snapshot',async()=>{
  const db=database(),request=createManualCheckRequest()
  const [a,b]=await Promise.all([issueManualCheck(db,request,form),issueManualCheck(db,request,form)])
  assert.deepEqual(a,b);assert.equal(a.check_number,15001);assert.equal(db.calls.length,1)
  assert.equal(db.calls[0].p_check_number,undefined)
  assert.equal(db.calls[0].p_amount_cents,123456)
  assert.deepEqual(manualCheckForm(a),{payee:'Synthetic Payee',payDate:'2026-12-05',amount:'1234.56',memo:'Test memo'})
  assert.equal(await issueManualCheck(db,request,form),a)
  assert.equal(db.calls.length,1)
})
test('loss after commit retries the exact request without another check number',async()=>{
  const db=database({loseFirstResponse:true}),request=createManualCheckRequest()
  await assert.rejects(issueManualCheck(db,request,form),error=>error.message==='Lost response after commit')
  assert.equal(db.number,15001)
  await assert.rejects(issueManualCheck(db,request,{...form,amount:'12'}),/previous check/)
  assert.equal(db.calls.length,1)
  const row=await issueManualCheck(db,request,form)
  assert.equal(row.check_number,15001);assert.deepEqual(db.calls[0],db.calls[1]);assert.equal(db.number,15001)
  const reopened=createManualCheckRequest(row)
  assert.equal(await issueManualCheck(db,reopened,manualCheckForm(row)),row)
  assert.equal(db.calls.length,2)
  const next=await issueManualCheck(db,createManualCheckRequest(),form)
  assert.equal(next.check_number,15002)
})
test('invalid payments and unverified server replies cannot produce a printable check',async()=>{
  const db=database(),request=createManualCheckRequest()
  await assert.rejects(issueManualCheck(db,request,{...form,amount:'0'}),/amount/)
  assert.equal(db.calls.length,0)
  await assert.rejects(issueManualCheck({rpc:async()=>({data:{id:'wrong',request_id:request.id,check_number:0}})},request,form),/could not be verified/)
  assert.equal(request.saved,null)
  assert.ok(request.payload)
})

function archiveClient(respond) {
  const calls = []
  const client = new PostgrestClient('https://synthetic.invalid/rest/v1', {fetch:async(url, options)=>{
    const call = {url:new URL(url),options}; calls.push(call)
    return respond(call)
  }})
  return {client,calls}
}

function archiveResponse(rows, count = rows.length, start = 0) {
  return new Response(JSON.stringify(rows),{status:200,headers:{'content-type':'application/json','content-range':rows.length ? `${start}-${start + rows.length - 1}/${count}` : `*/${count}`}})
}

test('archive pagination reaches checks beyond the first thousand and retains the full count',async()=>{
  const rows = Array.from({length:1032},(_,index)=>({id:`saved-${index}`,request_id:`request-${index}`,check_number:16032-index,payee:`Recipient ${index}`,pay_date:'2026-12-05',amount_cents:12345,memo:'Original memo'}))
  const {client,calls} = archiveClient(({url})=>{
    const start = Number(url.searchParams.get('offset')), limit = Number(url.searchParams.get('limit'))
    return archiveResponse(rows.slice(start,start + limit),rows.length,start)
  })
  const first = await loadManualChecks(client)
  assert.equal(first.rows.length,25);assert.equal(first.count,1032);assert.deepEqual(first.rows[0],rows[0])
  const older = await loadManualChecks(client,{page:40})
  assert.equal(older.rows.length,25);assert.equal(older.count,1032);assert.deepEqual(older.rows[0],rows[1000])
  const last = await loadManualChecks(client,{page:41})
  assert.equal(last.rows.length,7);assert.deepEqual(last.rows.at(-1),rows.at(-1))
  assert.equal(calls[1].url.pathname,'/rest/v1/manual_checks')
  assert.equal(calls[1].url.searchParams.get('offset'),'1000')
  assert.equal(calls[1].url.searchParams.get('limit'),'25')
  assert.equal(calls[1].url.searchParams.get('order'),'check_number.desc')
  assert.match(new Headers(calls[1].options.headers).get('prefer'),/count=exact/)
  assert.equal(calls[1].options.method,'GET')
  assert.equal(calls[1].url.searchParams.get('select'),'id,request_id,check_number,payee,pay_date,amount_cents,memo,created_at,void_record:manual_check_voids(voided_at,voided_by,reason)')
})

test('number search is exact, accepts # and leading zeroes, and avoids invalid integer requests',async()=>{
  const {client,calls} = archiveClient(()=>archiveResponse([],0))
  await loadManualChecks(client,{search:'  #0015023  ',pageSize:50})
  assert.equal(calls[0].url.searchParams.get('check_number'),'eq.15023')
  assert.equal(calls[0].url.searchParams.has('payee'),false)
  assert.equal(calls[0].url.searchParams.get('limit'),'50')
  await loadManualChecks(client,{search:'2147483647'})
  assert.equal(calls[1].url.searchParams.get('check_number'),'eq.2147483647')
  for (const search of ['0','#0','2147483648','99999999999999999999999999999']) assert.deepEqual(await loadManualChecks(client,{search}),{rows:[],count:0})
  assert.equal(calls.length,2)
})

test('recipient search is a literal case-insensitive substring, with punctuation kept in one filter',async()=>{
  const {client,calls} = archiveClient(()=>archiveResponse([],0))
  await loadManualChecks(client,{search:'  cOlE  '})
  assert.equal(calls[0].url.searchParams.get('payee'),'ilike.%cOlE%')
  const punctuation = 'O\'Brien, ("NJ").eq.1 & 50%_C\\D'
  await loadManualChecks(client,{search:punctuation})
  assert.equal(calls[1].url.searchParams.get('payee'),`ilike.%${punctuation.replace(/[\\%_]/g,'\\$&')}%`)
  assert.deepEqual([...calls[1].url.searchParams.keys()].sort(),['limit','offset','order','payee','select'])
  await loadManualChecks(client,{search:'A*B [C].+$^?\\'})
  assert.equal(calls[2].url.searchParams.get('payee'),'imatch.A\\*B \\[C\\]\\.\\+\\$\\^\\?\\\\')
  await loadManualChecks(client,{search:'  '})
  assert.equal(calls[3].url.searchParams.has('payee'),false)
  assert.equal(calls[3].url.searchParams.has('check_number'),false)
})

test('archive reads preserve server failures and support cancelling stale requests',async()=>{
  const failure = archiveClient(()=>new Response(JSON.stringify({message:'Access denied',code:'42501'}),{status:403,headers:{'content-type':'application/json'}}))
  await assert.rejects(loadManualChecks(failure.client),error=>error.code==='42501' && error.message==='Access denied')
  const controller = new AbortController()
  const cancelled = archiveClient(({options})=>new Promise((_,reject)=>{
    assert.equal(options.signal,controller.signal)
    options.signal.addEventListener('abort',()=>reject(options.signal.reason),{once:true})
  }))
  const pending = loadManualChecks(cancelled.client,{signal:controller.signal})
  // PostgREST starts the fetch on the thenable's next microtask.
  while (!cancelled.calls.length) await Promise.resolve()
  controller.abort(new DOMException('Stale archive search','AbortError'))
  await assert.rejects(pending,error=>/Stale archive search/.test(error.message))
})

test('archive rejects invalid page ranges before making requests',async()=>{
  const {client,calls} = archiveClient(()=>archiveResponse([],0))
  for (const options of [{page:-1},{page:0.5},{pageSize:0},{pageSize:1001},{page:Number.MAX_SAFE_INTEGER}]) await assert.rejects(loadManualChecks(client,options),RangeError)
  assert.equal(calls.length,0)
})

const savedId = '00000000-0000-4000-8000-000000001234'
const voidEvent = {manual_check_id:savedId,voided_at:'2026-12-06T03:00:00Z',voided_by:'00000000-0000-4000-8000-000000000001',reason:'Created in error'}
const savedRow = () => ({id:savedId,request_id:crypto.randomUUID(),check_number:15023,payee:'Original Payee',pay_date:'2026-12-05',amount_cents:32145,memo:'Original memo',void_record:null})

test('fresh check reads retrieve current void status without issuing or changing its number',async()=>{
  const original = savedRow()
  let current = original
  const {client,calls} = archiveClient(()=>new Response(JSON.stringify(current),{status:200,headers:{'content-type':'application/json'}}))
  const active = await loadManualCheck(client,savedId)
  assert.equal(isManualCheckVoid(active),false)
  current = {...original,void_record:{voided_at:voidEvent.voided_at,voided_by:voidEvent.voided_by,reason:voidEvent.reason}}
  const refreshed = await loadManualCheck(client,savedId)
  assert.equal(isManualCheckVoid(refreshed),true)
  assert.equal(refreshed.check_number,15023)
  assert.deepEqual(manualCheckForm(refreshed),manualCheckForm(original))
  assert.equal(calls.length,2)
  for (const call of calls) {
    assert.equal(call.options.method,'GET')
    assert.equal(call.url.pathname,'/rest/v1/manual_checks')
    assert.equal(call.url.searchParams.get('id'),`eq.${savedId}`)
    assert.match(call.url.searchParams.get('select'),/void_record:manual_check_voids\(voided_at,voided_by,reason\)/)
    assert.match(new Headers(call.options.headers).get('accept'),/vnd\.pgrst\.object/)
  }
})

test('void checks stay in archive counts and known void snapshots cannot issue or reprint',async()=>{
  const active = savedRow(), voided = {...savedRow(),void_record:[voidEvent]}
  const {client} = archiveClient(()=>archiveResponse([active,voided],2))
  const history = await loadManualChecks(client)
  assert.equal(history.count,2)
  assert.equal(history.rows.length,2)
  assert.equal(isManualCheckVoid(history.rows[0]),false)
  assert.equal(isManualCheckVoid(history.rows[1]),true)
  assert.equal(isManualCheckVoid({void_record:[]}),false)
  assert.equal(isManualCheckVoid({void_record:{}}),true,'Present but incomplete void metadata must fail closed')
  const db = database()
  await assert.rejects(issueManualCheck(db,createManualCheckRequest(voided),manualCheckForm(voided)),/VOID/)
  assert.equal(db.calls.length,0)
  assert.equal(db.number,15000)
})

test('void retries keep the original event after a lost response and never allocate a number',async()=>{
  let committed = null
  const calls = []
  const client = {async rpc(name,args){
    assert.equal(name,'void_manual_check');calls.push(structuredClone(args))
    committed ||= {...voidEvent,reason:args.p_reason}
    if (calls.length === 1) return {error:{message:'Lost void response after commit'}}
    return {data:committed,error:null}
  }}
  await assert.rejects(voidManualCheck(client,savedId,'  Created in error  '),error=>error.message==='Lost void response after commit')
  const recovered = await voidManualCheck(client,savedRow(),'Created in error')
  assert.deepEqual(recovered,voidEvent)
  assert.deepEqual(calls[0],calls[1])
  assert.deepEqual(await voidManualCheck(client,savedId,'Different reason on retry'),voidEvent)
  assert.deepEqual(calls[0],{p_check_id:savedId,p_reason:'Created in error'})
  assert.equal(calls.every(call=>!Object.hasOwn(call,'p_check_number')),true)
})

test('void RPC uses the saved id and reason only, and rejects invalid or unverified responses',async()=>{
  const {client,calls} = archiveClient(()=>new Response(JSON.stringify(voidEvent),{status:200,headers:{'content-type':'application/json'}}))
  assert.deepEqual(await voidManualCheck(client,savedRow(),' Created in error '),voidEvent)
  assert.equal(calls[0].url.pathname,'/rest/v1/rpc/void_manual_check')
  assert.equal(calls[0].options.method,'POST')
  assert.deepEqual(JSON.parse(calls[0].options.body),{p_check_id:savedId,p_reason:'Created in error'})
  await assert.rejects(voidManualCheck(client,' '),/Select a saved/)
  await assert.rejects(voidManualCheck(client,savedId,'x'.repeat(141)),/140/)
  assert.equal(calls.length,1)
  for (const data of [null,{...voidEvent,manual_check_id:'another-id'},{...voidEvent,voided_at:null},{...voidEvent,voided_by:''},{...voidEvent,reason:undefined}]) {
    await assert.rejects(voidManualCheck({rpc:async()=>({data})},savedId),/void status could not be verified/)
  }
  const denied = {rpc:async()=>({error:{code:'42501',message:'Administrator access required'}})}
  await assert.rejects(voidManualCheck(denied,savedId),error=>error.code==='42501')
})

test('fresh reads fail closed when the original check or current void status cannot be verified',async()=>{
  const original = savedRow()
  const {void_record:ignoredVoid,...withoutVoidStatus} = original
  assert.equal(ignoredVoid,null)
  for (const row of [null,{...original,id:'another-id'},withoutVoidStatus,{...original,check_number:0},{...original,amount_cents:12.5},{...original,void_record:{}},{...original,void_record:[voidEvent,voidEvent]}]) {
    const {client} = archiveClient(()=>new Response(JSON.stringify(row),{status:200,headers:{'content-type':'application/json'}}))
    await assert.rejects(loadManualCheck(client,savedId),/could not be verified/)
  }
  const controller = new AbortController()
  const {client,calls} = archiveClient(({options})=>{
    assert.equal(options.signal,controller.signal)
    return new Response(JSON.stringify(original),{status:200,headers:{'content-type':'application/json'}})
  })
  await loadManualCheck(client,savedId,{signal:controller.signal})
  assert.equal(calls.length,1)
  const denied = archiveClient(()=>new Response(JSON.stringify({code:'42501',message:'Access denied'}),{status:403,headers:{'content-type':'application/json'}}))
  await assert.rejects(loadManualCheck(denied.client,savedId),error=>error.code==='42501')
})
