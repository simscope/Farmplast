import test from 'node:test'
import assert from 'node:assert/strict'
import { PostgrestClient } from '@supabase/postgrest-js'
import { confirmArchivedCheckPrinted, loadPrintedCheckDetails, loadPrintedChecks, recoverArchivedCheckPrint } from '../src/utils/printedCheckArchive.js'

const firstId = '10000000-0000-4000-8000-000000000001'
const secondId = '20000000-0000-4000-8000-000000000002'
const payload = { payee:'Synthetic Vendor', pay_date:'2026-12-05', amount_cents:12345, memo:'Frozen memo' }
function archiveRow(overrides = {}) {
  return { archive_id:`manual:${firstId}`, kind:'manual', source:'issued', check_id:firstId, request_id:secondId, check_number:17001,
    payee:payload.payee, company:'FARMPLAST LLC', pay_date:payload.pay_date, period_start:null, period_end:null, amount:123.45,
    created_at:'2026-12-05T17:00:00Z', status:'printed', can_confirm:false, created_by:firstId, confirmed_by:firstId, confirmed_at:'2026-12-05T18:00:00Z', ...overrides }
}
function pendingRow(overrides = {}) {
  return archiveRow({ archive_id:`reservation:${secondId}`, source:'reservation', check_id:null, status:'printing', can_confirm:true, ...overrides })
}
function reservation(overrides = {}) {
  return { request_id:secondId, kind:'manual', check_number:17001, status:'printing', payload:structuredClone(payload), receipt:null,
    created_by:firstId, created_at:'2026-12-05T17:00:00Z', staged_at:'2026-12-05T17:01:00Z', completed_at:null, ...overrides }
}
const check = () => ({ id:firstId, request_id:secondId, check_number:17001, ...payload })
const detail = () => ({ row:pendingRow(), check:null, reservation:reservation(), employee:null, payments:[] })
function clientWithFetch(respond) {
  const calls = []
  const client = new PostgrestClient('https://synthetic.invalid/rest/v1', { fetch:async (url, options) => {
    const call = { url:new URL(url), body:JSON.parse(options.body || '{}'), options }; calls.push(call)
    return respond(call)
  } })
  return { client, calls }
}
const json = data => new Response(JSON.stringify(data), { headers:{ 'content-type':'application/json' } })

test('archive server pagination includes saved and pending checks of both kinds without loading payloads', async () => {
  const rows = [archiveRow(), archiveRow({ kind:'payroll', check_id:crypto.randomUUID(), request_id:null, check_number:17002 })]
  rows.forEach(row => { row.archive_id = `payroll:${row.check_id}` })
  rows[0].archive_id = `manual:${rows[0].check_id}`
  rows.push(pendingRow())
  const { client, calls } = clientWithFetch(() => json({ rows, count:1030 }))
  assert.deepEqual(await loadPrintedChecks(client, { page:40 }), { rows, count:1030 })
  assert.equal(calls[0].url.pathname, '/rest/v1/rpc/list_printed_checks')
  assert.equal(calls[0].options.method, 'POST')
  assert.deepEqual(calls[0].body, { p_search:'', p_status:'all', p_offset:1000, p_limit:25 })
  assert.equal(calls.length, 1)
  assert.ok(rows.every(row => !('payload' in row)))
})
test('name/company and exact number search are passed as RPC values, with literal punctuation preserved', async () => {
  const { client, calls } = clientWithFetch(() => json({ rows:[], count:0 }))
  await loadPrintedChecks(client, { search:'  Vendor %,_.(PA)  ', status:'printing', page:0 })
  await loadPrintedChecks(client, { search:' #0017001 ' })
  assert.deepEqual(calls[0].body, { p_search:'Vendor %,_.(PA)', p_status:'printing', p_offset:0, p_limit:25 })
  assert.equal(calls[1].body.p_search, '#0017001')
  assert.deepEqual(await loadPrintedChecks(client, { search:'99999999999999999999' }), { rows:[], count:0 })
  assert.equal(calls.length, 2)
  for (const args of [{ page:-1 }, { page:1.5 }, { pageSize:101 }, { status:'canceled' }, { page:Number.MAX_SAFE_INTEGER }]) {
    await assert.rejects(loadPrintedChecks(client, args), /Invalid/)
  }
  assert.equal(calls.length, 2)
})
test('malformed list responses, wrong status results, and duplicate rows are rejected', async () => {
  for (const data of [{ rows:[], count:-1 }, { rows:[], count:'1' }, { rows:[archiveRow(), archiveRow()], count:2 },
    { rows:[archiveRow({ check_number:0 })], count:1 }, { rows:[archiveRow({ status:'void', can_confirm:true })], count:1 },
    { rows:[archiveRow({ archive_id:`manual:${secondId}` })], count:1 }, { rows:[archiveRow()], count:0 },
    ...['void', 'draft', 'reprint'].map(status => ({ rows:[archiveRow({ status })], count:1 }))]) {
    const { client } = clientWithFetch(() => json(data))
    await assert.rejects(loadPrintedChecks(client), /verified/)
  }
  const { client } = clientWithFetch(() => json({ rows:[archiveRow()], count:1 }))
  await assert.rejects(loadPrintedChecks(client, { status:'printing' }), /verified/)
})
test('archive reads propagate AbortSignal so stale searches can be canceled', async () => {
  const controller = new AbortController()
  const { client, calls } = clientWithFetch(call => {
    assert.equal(call.options.signal, controller.signal)
    return new Promise((resolve, reject) => call.options.signal.addEventListener('abort', () => reject(new DOMException('Aborted', 'AbortError')), { once:true }))
  })
  const pending = loadPrintedChecks(client, { signal:controller.signal })
  await new Promise(resolve => setTimeout(resolve, 0)); controller.abort()
  await assert.rejects(pending, error => /Abort/i.test(error.message))
  assert.equal(calls.length, 1)
})
test('fresh details restore the full frozen reservation only for the requested identity', async () => {
  const data = detail(), { client, calls } = clientWithFetch(() => json(data))
  assert.deepEqual(await loadPrintedCheckDetails(client, data.row.archive_id), data)
  assert.deepEqual(calls[0].body, { p_archive_id:`reservation:${secondId}` })
  assert.equal(calls[0].url.pathname, '/rest/v1/rpc/get_printed_check_details')
  data.reservation.check_number = 17002
  await assert.rejects(loadPrintedCheckDetails(client, data.row.archive_id), /verified/)
  await assert.rejects(loadPrintedCheckDetails(client, '../manual_checks'), /Select/)
})
test('only the explicit archive confirmation RPC saves an already printed pending check, including another administrator owner', async () => {
  const data = detail(), receipt = { kind:'manual', check:check(), payments:[] }, calls = []
  const client = { async rpc(name, args) {
    calls.push({ name, args })
    if (name === 'get_printed_check_details') return { data:structuredClone(data) }
    assert.equal(name, 'confirm_archived_check_printed')
    assert.deepEqual(args, { p_request_id:secondId })
    return { data:receipt }
  } }
  const { request } = await recoverArchivedCheckPrint(client, data.row)
  assert.equal(calls.length, 1); assert.equal(request.reservation.created_by, firstId)
  assert.deepEqual(await confirmArchivedCheckPrinted(client, request), receipt)
  assert.equal(request.outcome, 'printed')
  assert.deepEqual(calls.map(call => call.name), ['get_printed_check_details', 'confirm_archived_check_printed'])
})
test('a lost save response recovers the same committed receipt without another mutation, number, or duplicate row', async () => {
  const data = detail(), calls = [], receipt = { kind:'manual', check:check(), payments:[] }
  let posted = 0
  const client = { async rpc(name, args) {
    calls.push({ name, args })
    if (name === 'get_printed_check_details') return { data:structuredClone(data) }
    assert.equal(name, 'confirm_archived_check_printed'); posted++
    data.reservation = reservation({ status:'confirmed', receipt })
    data.row = archiveRow(); data.check = check()
    return { error:Error('Lost response after commit') }
  } }
  const first = await recoverArchivedCheckPrint(client, pendingRow())
  await assert.rejects(confirmArchivedCheckPrinted(client, first.request), /Lost response/)
  assert.equal(first.request.outcome, 'printed')
  const retry = await recoverArchivedCheckPrint(client, pendingRow(), first.request)
  assert.equal(retry.request, first.request)
  assert.deepEqual(await confirmArchivedCheckPrinted(client, retry.request), receipt)
  assert.equal(posted, 1)
  assert.equal(calls.filter(call => call.name === 'get_printed_check_details').length, 2)
  assert.ok(calls.every(call => !/reserve|stage|create|issue|cancel/.test(call.name)))
})
test('changed frozen payloads, VOID, and canceled reservations cannot be confirmed from a stale archive entry', async () => {
  const data = detail(), calls = [], client = { async rpc(name) { calls.push(name); return { data:structuredClone(data) } } }
  const { request } = await recoverArchivedCheckPrint(client, data.row)
  data.reservation.payload.memo = 'Changed memo'
  await assert.rejects(recoverArchivedCheckPrint(client, data.row, request), /changed/)
  data.reservation = reservation({ status:'canceled' }); data.row = pendingRow({ can_confirm:false })
  await assert.rejects(recoverArchivedCheckPrint(client, data.row, request), /verified|no longer needs/)
  const receipt = { kind:'manual', check:check(), payments:[] }
  data.row = archiveRow({ status:'void' }); data.check = check(); data.reservation = reservation({ status:'confirmed', receipt })
  await assert.rejects(recoverArchivedCheckPrint(client, pendingRow(), request), /no longer needs/)
  await assert.rejects(recoverArchivedCheckPrint(client, archiveRow({ request_id:null })), /no pending/)
  assert.ok(calls.every(name => name === 'get_printed_check_details'))
})
