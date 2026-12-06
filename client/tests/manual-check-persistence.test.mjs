import test from 'node:test'
import assert from 'node:assert/strict'
import { PostgrestClient } from '@supabase/postgrest-js'
import { createManualCheckRequest, issueManualCheck, loadManualChecks, manualCheckForm } from '../src/utils/manualCheckPersistence.js'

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
  assert.equal(calls[1].url.searchParams.get('select'),'id,request_id,check_number,payee,pay_date,amount_cents,memo,created_at')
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
