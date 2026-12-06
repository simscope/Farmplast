import test from 'node:test'
import assert from 'node:assert/strict'
import { PostgrestClient } from '@supabase/postgrest-js'
import { cancelCheckPrint, confirmCheckPrinted, createCheckPrintRequest, loadPendingCheckPrints, reserveCheckNumber, stageCheckPrint } from '../src/utils/checkPrintReservations.js'

const manual = { payee:'Synthetic Payee', pay_date:'2026-12-05', amount_cents:12345, memo:'Synthetic memo' }
const owner = '10000000-0000-4000-8000-000000000001'
const clone = value => structuredClone(value)
function database() {
  let next = 17000
  const rows = new Map(), checks = [], calls = [], free = []
  let lose, reject
  const db = {
    rows, checks, calls, free,
    lose(name) { lose = name }, reject(name) { reject = name },
    async rpc(name, args) {
      calls.push({ name, args:clone(args) })
      if (reject === name) { reject = null; return { error:Error('Rejected before mutation') } }
      let row = rows.get(args.p_request_id)
      if (name === 'reserve_check_number') {
        if (!row) {
          row = { request_id:args.p_request_id, kind:args.p_kind, check_number:free.shift() || ++next,
            status:'reserved', payload:null, receipt:null, created_by:owner, created_at:'2026-12-05T18:00:00Z' }
          rows.set(row.request_id, row)
        }
      } else if (name === 'stage_check_print') {
        if (!row || !['reserved', 'printing'].includes(row.status)) return { error:Error('Reservation cannot be staged') }
        if (row.payload && JSON.stringify(row.payload) !== JSON.stringify(args.p_payload)) return { error:Error('Frozen details differ') }
        row.status = 'printing'; row.payload = clone(args.p_payload)
      } else if (name === 'confirm_check_printed') {
        if (!row || !['printing', 'confirmed'].includes(row.status)) return { error:Error('Reservation is not printing') }
        if (row.status !== 'confirmed') {
          const check = { id:crypto.randomUUID(), request_id:row.request_id, check_number:row.check_number, ...clone(row.payload) }
          checks.push(check); row.status = 'confirmed'; row.receipt = { kind:row.kind, check, payments:[] }
        }
      } else if (name === 'cancel_check_print') {
        if (!row || row.status === 'confirmed') return { error:Error('Cannot release an issued check') }
        if (row.status !== 'canceled') { row.status = 'canceled'; free.push(row.check_number); free.sort((a, b) => a - b) }
      } else throw Error(`Unexpected RPC ${name}`)
      if (lose === name) { lose = null; return { error:Error('Response lost after commit') } }
      return { data:clone(name === 'confirm_check_printed' ? row.receipt : row), error:null }
    },
  }
  return db
}
async function prepared(db, kind = 'manual', payload = manual) {
  const request = createCheckPrintRequest(kind)
  await reserveCheckNumber(db, request); await stageCheckPrint(db, request, payload)
  return request
}

test('opening reserves one number across concurrent clicks without posting a check', async () => {
  const db = database(), request = createCheckPrintRequest('manual')
  const [a, b] = await Promise.all([reserveCheckNumber(db, request), reserveCheckNumber(db, request)])
  assert.equal(a.check_number, 17001); assert.deepEqual(a, b)
  assert.equal(db.calls.length, 1); assert.equal(db.checks.length, 0)
  assert.deepEqual(db.calls[0].args, { p_request_id:request.requestId, p_kind:'manual' })
  assert.equal((await reserveCheckNumber(db, request)).check_number, 17001)
  assert.equal(db.calls.length, 1)
})
test('different windows get distinct numbers and only explicit cancellation releases a number globally', async () => {
  const db = database(), first = createCheckPrintRequest('manual'), second = createCheckPrintRequest('payroll')
  await Promise.all([reserveCheckNumber(db, first), reserveCheckNumber(db, second)])
  assert.notEqual(first.reservation.check_number, second.reservation.check_number)
  await cancelCheckPrint(db, first)
  const third = createCheckPrintRequest('payroll')
  assert.equal((await reserveCheckNumber(db, third)).check_number, first.reservation.check_number)
  assert.equal(db.checks.length, 0)
  await assert.rejects(reserveCheckNumber(db, first), /was canceled/)
  const stale = createCheckPrintRequest('manual'); stale.requestId = first.requestId
  await assert.rejects(reserveCheckNumber(db, stale), /was canceled/)
  await assert.rejects(confirmCheckPrinted(db, stale), /was canceled/)
})
test('stage freezes details, repeated clicks share the same snapshot, changed details are rejected', async () => {
  const db = database(), request = createCheckPrintRequest('manual')
  await reserveCheckNumber(db, request)
  const payload = clone(manual)
  const [a, b] = await Promise.all([stageCheckPrint(db, request, payload), stageCheckPrint(db, request, payload)])
  assert.deepEqual(a, b); assert.equal(a.status, 'printing'); assert.equal(db.checks.length, 0)
  assert.equal(db.calls.filter(call => call.name === 'stage_check_print').length, 1)
  payload.amount_cents = 1
  assert.equal(request.payload.amount_cents, manual.amount_cents)
  await assert.rejects(stageCheckPrint(db, request, payload), /before changing/)
  await stageCheckPrint(db, request, manual)
  assert.equal(db.checks.length, 0)
})
test('concurrent staging with different payloads cannot silently accept the first details for the second call', async () => {
  const db = database(), request = createCheckPrintRequest('manual')
  await reserveCheckNumber(db, request)
  const outcomes = await Promise.allSettled([stageCheckPrint(db, request, manual), stageCheckPrint(db, request, { ...manual, amount_cents:5 })])
  assert.equal(outcomes[0].status, 'fulfilled'); assert.equal(outcomes[1].status, 'rejected')
  assert.match(outcomes[1].reason.message, /before changing/)
})
test('only a confirmed printed result posts a check; retry/reprint never posts another or frees an issued number', async () => {
  const db = database(), request = await prepared(db)
  const [a, b] = await Promise.all([confirmCheckPrinted(db, request), confirmCheckPrinted(db, request)])
  assert.deepEqual(a, b); assert.equal(db.checks.length, 1); assert.equal(a.check.check_number, 17001)
  assert.equal(db.calls.filter(call => call.name === 'confirm_check_printed').length, 1)
  await assert.rejects(cancelCheckPrint(db, request), /cannot be released/)
  assert.deepEqual(await confirmCheckPrinted(db, request), a)
  const restored = createCheckPrintRequest('manual', clone(request.reservation))
  assert.deepEqual(await confirmCheckPrinted(db, restored), a)
  const next = createCheckPrintRequest('manual'); await reserveCheckNumber(db, next)
  assert.equal(next.reservation.check_number, 17002)
})
test('lost reserve, stage, and confirm responses recover the same UUID and never issue twice', async () => {
  const db = database(), request = createCheckPrintRequest('manual')
  db.lose('reserve_check_number'); await assert.rejects(reserveCheckNumber(db, request), /lost/)
  await reserveCheckNumber(db, request); assert.equal(request.reservation.check_number, 17001)
  db.lose('stage_check_print'); await assert.rejects(stageCheckPrint(db, request, manual), /lost/)
  assert.equal(request.reservation.status, 'reserved')
  await assert.rejects(confirmCheckPrinted(db, request), /Recover the prepared/)
  assert.equal(request.outcome, null)
  await stageCheckPrint(db, request, manual)
  db.lose('confirm_check_printed'); await assert.rejects(confirmCheckPrinted(db, request), /lost/)
  assert.equal(request.outcome, 'printed'); assert.equal(db.checks.length, 1)
  await assert.rejects(cancelCheckPrint(db, request), /cannot be released/)
  const receipt = await confirmCheckPrinted(db, request)
  assert.equal(receipt.check.check_number, 17001); assert.equal(db.checks.length, 1)
})
test('a deterministic stage failure cannot lock an unprinted number into Printed', async () => {
  const db = database(), request = createCheckPrintRequest('manual')
  await reserveCheckNumber(db, request); db.reject('stage_check_print')
  await assert.rejects(stageCheckPrint(db, request, manual), /Rejected/)
  await assert.rejects(confirmCheckPrinted(db, request), /Recover/)
  assert.equal(request.outcome, null)
  await cancelCheckPrint(db, request)
  assert.deepEqual(db.free, [17001]); assert.equal(db.checks.length, 0)
})
test('lost cancellation response is retried as cancellation and stale confirmations stay impossible', async () => {
  const db = database(), request = await prepared(db)
  db.lose('cancel_check_print'); await assert.rejects(cancelCheckPrint(db, request), /lost/)
  assert.equal(request.outcome, 'canceled'); await assert.rejects(confirmCheckPrinted(db, request), /Cancellation was already/)
  await cancelCheckPrint(db, request); assert.equal(request.reservation.status, 'canceled')
  assert.deepEqual(db.free, [17001]); assert.equal(db.checks.length, 0)
})
test('chosen print outcome survives a page reload after an unknown response', async () => {
  const prior = Object.getOwnPropertyDescriptor(globalThis, 'localStorage'), values = new Map()
  Object.defineProperty(globalThis, 'localStorage', { configurable:true, value:{ getItem:key => values.get(key) || null, setItem:(key, value) => values.set(key, value), removeItem:key => values.delete(key) } })
  try {
    const db = database(), request = await prepared(db)
    db.reject('confirm_check_printed'); await assert.rejects(confirmCheckPrinted(db, request), /Rejected/)
    const restored = createCheckPrintRequest('manual', clone(db.rows.get(request.requestId)))
    assert.equal(restored.outcome, 'printed')
    await assert.rejects(cancelCheckPrint(db, restored), /cannot be released/)
    await confirmCheckPrinted(db, restored); assert.equal(values.get(`farmplast.check-print-outcome.v1.${request.requestId}`), 'printed'); assert.equal(db.checks.length, 1)
  } finally { if (prior) Object.defineProperty(globalThis, 'localStorage', prior); else delete globalThis.localStorage }
})
test('a stale request in another window cannot overwrite an already chosen Printed outcome', async () => {
  const prior = Object.getOwnPropertyDescriptor(globalThis, 'localStorage'), values = new Map()
  Object.defineProperty(globalThis, 'localStorage', { configurable:true, value:{ getItem:key => values.get(key) || null, setItem:(key, value) => values.set(key, value), removeItem:key => values.delete(key) } })
  try {
    const db = database(), first = await prepared(db)
    const second = createCheckPrintRequest('manual', clone(first.reservation))
    db.reject('confirm_check_printed'); await assert.rejects(confirmCheckPrinted(db, first), /Rejected/)
    await assert.rejects(cancelCheckPrint(db, second), /Another window already selected printed/)
    assert.equal(second.outcome, 'printed'); assert.equal(db.calls.filter(call => call.name === 'cancel_check_print').length, 0)
    await confirmCheckPrinted(db, first)
    const stale = createCheckPrintRequest('manual', { ...clone(first.reservation), status:'printing', receipt:null })
    stale.outcome = null
    await assert.rejects(cancelCheckPrint(db, stale), /Another window already selected printed/)
    assert.equal(db.checks.length, 1); assert.deepEqual(db.free, [])
  } finally { if (prior) Object.defineProperty(globalThis, 'localStorage', prior); else delete globalThis.localStorage }
})
test('disabled storage does not crash opening, but prevents an unremembered result from mutating the backend', async () => {
  const prior = Object.getOwnPropertyDescriptor(globalThis, 'localStorage')
  Object.defineProperty(globalThis, 'localStorage', { configurable:true, value:{ getItem() { throw Error('Storage disabled') }, setItem() { throw Error('Storage disabled') } } })
  try {
    const db = database(), request = await prepared(db)
    await assert.rejects(confirmCheckPrinted(db, request), /Unable to remember/)
    assert.equal(request.outcome, 'printed'); assert.equal(db.checks.length, 0)
    await assert.rejects(cancelCheckPrint(db, request), /cannot be released/)
    assert.equal(db.calls.filter(call => call.name === 'confirm_check_printed').length, 0)
  } finally { if (prior) Object.defineProperty(globalThis, 'localStorage', prior); else delete globalThis.localStorage }
})
test('malformed reservations and receipts cannot become saved checks, including recovered terminal rows', async () => {
  const db = database(), request = await prepared(db)
  const malformed = { rpc:async () => ({ data:{ kind:'manual', check:{ id:'wrong', request_id:request.requestId, check_number:17001, ...manual, amount_cents:9 }, payments:[] } }) }
  await assert.rejects(confirmCheckPrinted(malformed, request), /does not match/)
  assert.equal(request.receipt, null)
  assert.throws(() => createCheckPrintRequest('manual', { ...request.reservation, status:'confirmed', receipt:{ kind:'manual', check:{ id:'wrong', check_number:17001 }, payments:[] } }), /does not match/)
  const next = createCheckPrintRequest('manual')
  await assert.rejects(reserveCheckNumber({ rpc:async () => ({ data:{ request_id:next.requestId, kind:'manual', check_number:0, status:'reserved' } }) }, next), /could not be verified/)
  assert.equal(next.reservation, null)
})

const payrollPayload = () => ({ employee_id:owner, pay_period_start:'2026-11-23', pay_period_end:'2026-11-29', pay_date:'2026-12-05', regular_hours:40, overtime_hours:0, regular_labor:500, overtime_labor:0, gross_pay:500,
  employee_tax:50, rent:0, electric:0, water:0, clean:0, transport:0, net_pay:450, tax_snapshot:{ version:1 },
  payments:[{ employee_id:owner, total_labor:500, employee_tax:50, rent:0, electric:0, water:0, clean:0, transport:0, net_pay:450, tax_snapshot:{ version:1 } }] })
function payrollReceipt(request) {
  const payload = request.payload
  return { kind:'payroll', check:{ id:'check-id', check_number:17001, ...clone(payload), status:'printed', printed_at:'2026-12-05T17:00:00Z' },
    payments:payload.payments.map((source, i) => ({ id:`payment-${i}`, ...clone(source), period_start:payload.pay_period_start, period_end:payload.pay_period_end, paid_at:'2026-12-05T17:00:00Z' })) }
}
test('payroll receipt verifies employee payments, amounts, IDs, selected pay date, and tax snapshots', async () => {
  const db = database(), request = await prepared(db, 'payroll', payrollPayload())
  const receipt = payrollReceipt(request)
  for (const change of [r => { r.payments = [] }, r => { r.payments[0].id = '' }, r => { r.payments[0].employee_id = 'someone-else' }, r => { r.payments[0].net_pay = 1 },
    r => { r.payments[0].period_end = '2026-11-28' }, r => { r.payments[0].paid_at = '2027-01-01T17:00:00Z' }, r => { r.payments[0].tax_snapshot = {} }, r => { delete r.payments[0].rent },
    r => { r.check.tax_snapshot = {} }, r => { r.check.printed_at = '2027-01-01T17:00:00Z' }]) {
    const invalid = clone(receipt); change(invalid)
    await assert.rejects(confirmCheckPrinted({ rpc:async () => ({ data:invalid }) }, request), /does not match|do not match/)
    assert.equal(request.receipt, null)
  }
  assert.deepEqual(await confirmCheckPrinted({ rpc:async () => ({ data:receipt }) }, request), receipt)
})
test('recovery queries only own unfinished checks and paginates beyond the API page', async () => {
  const rows = Array.from({ length:503 }, (_, i) => ({ request_id:crypto.randomUUID(), kind:'manual', check_number:18000+i, status:i % 2 ? 'printing' : 'reserved', payload:i % 2 ? manual : null, receipt:null, created_by:owner }))
  const calls = []
  const client = new PostgrestClient('https://synthetic.invalid/rest/v1', { fetch:async url => {
    const parsed = new URL(url); calls.push(parsed)
    const offset = Number(parsed.searchParams.get('offset'))
    return new Response(JSON.stringify(rows.slice(offset, offset + 500)), { headers:{ 'content-type':'application/json' } })
  } })
  client.auth = { getSession:async () => ({ data:{ session:{ user:{ id:owner } } } }) }
  assert.deepEqual(await loadPendingCheckPrints(client, { kind:'manual' }), rows)
  assert.equal(calls.length, 2); assert.equal(calls[1].searchParams.get('offset'), '500')
  assert.equal(calls[0].pathname, '/rest/v1/check_print_reservations')
  assert.equal(calls[0].searchParams.get('status'), 'in.(reserved,printing)')
  assert.equal(calls[0].searchParams.get('kind'), 'eq.manual'); assert.equal(calls[0].searchParams.get('created_by'), `eq.${owner}`)
  client.auth.getSession = async () => ({ data:{ session:null } })
  assert.deepEqual(await loadPendingCheckPrints(client), []); assert.equal(calls.length, 2)
})
