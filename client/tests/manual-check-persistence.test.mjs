import test from 'node:test'
import assert from 'node:assert/strict'
import { createManualCheckRequest, issueManualCheck, manualCheckForm } from '../src/utils/manualCheckPersistence.js'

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
