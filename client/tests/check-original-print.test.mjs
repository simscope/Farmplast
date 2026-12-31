import test from 'node:test'
import assert from 'node:assert/strict'
import {claimOriginalCheckPrints, createCheckPrintRequest, isOriginalCheckPrintPermit, printClaimedCheckOriginals} from '../src/utils/checkPrintReservations.js'

function staged(number = 17001) {
  return createCheckPrintRequest('manual', {request_id:crypto.randomUUID(),kind:'manual',check_number:number,status:'printing',payload:{payee:'Synthetic',pay_date:'2026-12-11',amount_cents:100},receipt:null})
}
function server(requests, {lost = false, malformed = false} = {}) {
  let calls = 0
  const consumed = new Set()
  return {
    get calls() { return calls },
    consumed,
    async rpc(name,{p_requests:attempts}) {
      calls++
      assert.equal(name,'claim_check_original_print_batch')
      if (attempts.some(item=>consumed.has(item.request_id))) return {data:{granted:false,permits:[]}}
      const permits = attempts.map(item=>{
        consumed.add(item.request_id)
        const request = requests.find(value=>value.requestId===item.request_id)
        return {granted:true,attempt_id:item.attempt_id,reservation:{...structuredClone(request.reservation),original_print_attempt:item.attempt_id,original_print_claimed_at:'2026-12-11T21:00:00Z'}}
      })
      if (lost) return {error:Error('Lost after commit')}
      if (malformed) permits.at(-1).reservation.payload.amount_cents++
      return {data:{granted:true,permits}}
    },
  }
}
function target() {
  const events = new EventTarget(), attributes = new Map()
  const value = {
    closed:false, attributes, prints:0,
    document:{documentElement:{setAttribute:(key,value)=>attributes.set(key,value),removeAttribute:key=>attributes.delete(key)}},
    addEventListener:events.addEventListener.bind(events),removeEventListener:events.removeEventListener.bind(events),
    dispatch:name=>events.dispatchEvent(new Event(name)),
    print() { this.dispatch('beforeprint'); this.prints++; this.snapshot?.(); this.dispatch('afterprint') },
    close() { this.closed=true },
  }
  return value
}

test('original permission is opaque, bound to one serial, active only synchronously during its one native call',async()=>{
  const request=staged(), db=server([request]), claims=await claimOriginalCheckPrints(db,[request]), claim=claims[0], win=target()
  assert.equal(isOriginalCheckPrintPermit({},claim.checkNumber),false)
  assert.equal(isOriginalCheckPrintPermit(claim.permit,claim.checkNumber),false)
  let mode='copy', copies=0
  win.snapshot=()=>{
    assert.equal(mode,'original')
    assert.equal(win.attributes.get('data-check-original-print-active'),'true')
    assert.equal(isOriginalCheckPrintPermit(claim.permit,claim.checkNumber),true)
    assert.equal(isOriginalCheckPrintPermit(claim.permit,claim.checkNumber+1),false)
  }
  printClaimedCheckOriginals(win,claims,{
    renderOriginal:()=>{mode='original';assert.equal(isOriginalCheckPrintPermit(claim.permit,claim.checkNumber),true)},
    renderCopy:()=>{mode='copy';copies++},
  })
  assert.equal(win.prints,1); assert.equal(copies,1);assert.equal(mode,'copy');assert.equal(win.attributes.size,0)
  assert.equal(isOriginalCheckPrintPermit(claim.permit,claim.checkNumber),false)
  assert.throws(()=>printClaimedCheckOriginals(win,claims,{renderOriginal(){},renderCopy(){}}),/fresh original/)
  await assert.rejects(claimOriginalCheckPrints(db,[request]),/already prepared/)
  const reopened=createCheckPrintRequest('manual',request.reservation)
  await assert.rejects(claimOriginalCheckPrints(db,[reopened]),/already prepared/)
  assert.equal(db.calls,1)
})

test('racing claims do not share a permission and a lost response cannot authorize retry or a rehydrated original',async()=>{
  const first=staged(), db=server([first])
  const result=await Promise.allSettled([claimOriginalCheckPrints(db,[first]),claimOriginalCheckPrints(db,[first])])
  assert.deepEqual(result.map(item=>item.status),['fulfilled','rejected']);assert.equal(db.calls,1)
  const request=staged(17002), lost=server([request],{lost:true})
  await assert.rejects(claimOriginalCheckPrints(lost,[request]),/Lost after commit/)
  await assert.rejects(claimOriginalCheckPrints(lost,[request]),/already prepared/)
  assert.equal(lost.calls,1);assert.equal(lost.consumed.size,1)
  const stale=createCheckPrintRequest('manual',request.reservation)
  await assert.rejects(claimOriginalCheckPrints(lost,[stale]),/No new original/)
})

test('batch verifies every frozen payload before returning any usable grant',async()=>{
  const requests=[staged(),staged(17002)],db=server(requests,{malformed:true})
  await assert.rejects(claimOriginalCheckPrints(db,requests),/details changed/)
  assert.equal(db.consumed.size,2)
  assert.ok(requests.every(item=>item.originalClaimAttempted))
  await assert.rejects(claimOriginalCheckPrints(db,requests),/already prepared/)
})

test('print exception, readonly change, repeated beforeprint and nested native calls fail closed',async()=>{
  for (const scenario of ['throw','readonly','beforeprint','nested']) {
    const request=staged(),claims=await claimOriginalCheckPrints(server([request]),[request]),win=target()
    let mode='copy',readonly=false
    const callbacks={renderOriginal:()=>{mode='original';if(scenario==='readonly')readonly=true},renderCopy:()=>{mode='copy'},isReadOnly:()=>readonly}
    win.print=function() {
      this.dispatch('beforeprint')
      if (scenario==='throw') throw Error('Native print failed')
      if (scenario==='beforeprint') {this.dispatch('beforeprint');assert.equal(mode,'copy')}
      if (scenario==='nested') assert.throws(()=>printClaimedCheckOriginals(win,claims,callbacks),/fresh original/)
    }
    if (['throw','readonly'].includes(scenario)) assert.throws(()=>printClaimedCheckOriginals(win,claims,callbacks),/failed|interrupted/)
    else printClaimedCheckOriginals(win,claims,callbacks)
    assert.equal(mode,'copy');assert.equal(win.attributes.size,0)
    assert.equal(isOriginalCheckPrintPermit(claims[0].permit,claims[0].checkNumber),false)
  }
})

test('a broken cleanup render removes the native gate and closes the child document',async()=>{
  const request=staged(),claims=await claimOriginalCheckPrints(server([request]),[request]),win=target()
  printClaimedCheckOriginals(win,claims,{renderOriginal(){},renderCopy(){throw Error('Unmounted')}})
  assert.equal(win.closed,true);assert.equal(win.attributes.size,0)
})

test('a silent or deferred PA print dialog spends the claim but cannot leave a printable original or mark it verified',async()=>{
  const request=createCheckPrintRequest('payroll',{request_id:crypto.randomUUID(),kind:'payroll',
    status:'printing',check_number:17002,payload:{tax_snapshot:{jurisdiction:'PA'}}})
  const client=server([request]),claims=await claimOriginalCheckPrints(client,[request]),win=target()
  const modes=[]
  win.print=()=>{}
  assert.throws(()=>printClaimedCheckOriginals(win,claims,{
    renderOriginal:()=>modes.push('original'),renderCopy:()=>modes.push('copy'),
  }),/did not report opening the print dialog/)
  win.dispatch('beforeprint')
  win.dispatch('afterprint')
  assert.deepEqual(modes,['original','copy'])
  assert.equal(win.attributes.size,0)
  assert.equal(Boolean(request.printDialogObserved),false)
  assert.equal(isOriginalCheckPrintPermit(claims[0].permit,17002),false)
  await assert.rejects(claimOriginalCheckPrints(client,[request]),/already prepared/)
  assert.equal(client.calls,1)
})
