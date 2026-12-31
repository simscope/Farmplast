import { getPayrollPaymentDate } from './payrollYtd.js'

const reservationFields = 'request_id,kind,check_number,status,payload,receipt,created_by,created_at,staged_at,completed_at,original_print_attempt,original_print_claimed_at'
const originalPermits = new WeakMap()
const originalWindows = new WeakSet()
const outcomeKey = requestId => `farmplast.check-print-outcome.v1.${requestId}`
function savedOutcome(requestId) {
  try {
    if (typeof localStorage === 'undefined') return null
    const value = localStorage.getItem(outcomeKey(requestId))
    return ['printed', 'canceled'].includes(value) ? value : null
  } catch { return null }
}
function recordOutcome(request, outcome) {
  if (typeof localStorage !== 'undefined') {
    try {
      const previous = localStorage.getItem(outcomeKey(request.requestId))
      if (['printed', 'canceled'].includes(previous) && previous !== outcome) {
        request.outcome = previous
        throw Error(`Another window already selected ${previous}. Retry that result for this same check.`)
      }
      request.outcome = outcome
      localStorage.setItem(outcomeKey(request.requestId), outcome)
    }
    catch (error) {
      if (error.message.startsWith('Another window')) throw error
      request.outcome ||= outcome
      throw Error('Unable to remember the print result. Keep this window open and retry the same result before closing it.')
    }
  } else request.outcome = outcome
}
const outcomeLock = (request, work) => typeof navigator !== 'undefined' && navigator.locks?.request
  ? navigator.locks.request(`farmplast.check-print.${request.requestId}`, work) : work()
function clearOutcome(request) {
  try { if (typeof localStorage !== 'undefined') localStorage.removeItem(outcomeKey(request.requestId)) }
  catch { /* A stale choice is safe: the server still verifies its terminal state. */ }
}
const reservationStates = new Set(['reserved', 'printing', 'confirmed', 'canceled'])
const kinds = new Set(['manual', 'payroll'])
const object = value => value !== null && typeof value === 'object' && !Array.isArray(value)
const one = value => Array.isArray(value) ? value.length === 1 ? value[0] : null : value
const stable = value => Array.isArray(value) ? value.map(stable) : object(value)
  ? Object.fromEntries(Object.keys(value).sort().map(key => [key, stable(value[key])])) : value
const same = (left, right) => JSON.stringify(stable(left)) === JSON.stringify(stable(right))
const checkAmounts = ['regular_hours', 'overtime_hours', 'regular_labor', 'overtime_labor', 'gross_pay', 'employee_tax', 'rent', 'electric', 'water', 'clean', 'transport', 'net_pay']
const paymentAmounts = ['total_labor', 'employee_tax', 'rent', 'electric', 'water', 'clean', 'transport', 'net_pay']
const differentAmounts = (row, payload, fields) => fields.some(key => !Object.hasOwn(row, key) || !Number.isFinite(Number(row[key])) || Number(row[key]) !== Number(payload[key] || 0))

function verifyReservation(row, request) {
  if (!object(row) || row.request_id !== request.requestId || row.kind !== request.kind ||
    !Number.isSafeInteger(row.check_number) || row.check_number < 1 || !reservationStates.has(row.status) ||
    (row.payload !== null && row.payload !== undefined && !object(row.payload)) ||
    (['printing', 'confirmed'].includes(row.status) && !object(row.payload))) {
    throw Error('The check number reservation could not be verified. Retry the same request before printing.')
  }
  if (request.reservation && row.check_number !== request.reservation.check_number) throw Error('The reserved check number changed. Do not print this check.')
  return row
}

function verifyReceipt(value, request) {
  const receipt = one(value), check = receipt?.check
  if (!object(receipt) || receipt.kind !== request.kind || !object(check) || !check.id ||
    !Number.isSafeInteger(check.check_number) || check.check_number !== request.reservation?.check_number ||
    !Array.isArray(receipt.payments)) throw Error('The printed check could not be verified. Retry saving the same check.')
  const payload = request.payload || request.reservation?.payload
  if (request.kind === 'manual') {
    if (check.request_id !== request.requestId || !payload || check.payee !== payload.payee ||
      check.pay_date !== payload.pay_date || Number(check.amount_cents) !== Number(payload.amount_cents) ||
      (check.memo || '') !== (payload.memo || '') || receipt.payments.length) throw Error('The saved manual check does not match the printed check. Retry saving the same check.')
  } else if (payload && (check.employee_id !== payload.employee_id ||
    check.pay_period_start !== payload.pay_period_start || check.pay_period_end !== payload.pay_period_end ||
    !['printed', 'paid'].includes(check.status) ||
    !same(check.tax_snapshot || null, payload.tax_snapshot || null) || getPayrollPaymentDate(check.printed_at) !== payload.pay_date ||
    differentAmounts(check, payload, checkAmounts))) {
    throw Error('The saved payroll check does not match the printed check. Retry saving the same check.')
  }
  if (request.kind === 'payroll') {
    const expected = payload?.payments
    const ids = new Set()
    if (!Array.isArray(expected) || receipt.payments.length !== expected.length ||
      new Set(receipt.payments.map(payment => payment?.employee_id)).size !== expected.length ||
      receipt.payments.some(payment => {
        const source = expected.find(item => item.employee_id === payment?.employee_id)
        if (!object(payment) || !payment.id || ids.has(payment.id) || !source) return true
        ids.add(payment.id)
        return payment.period_start !== payload.pay_period_start || payment.period_end !== payload.pay_period_end ||
          getPayrollPaymentDate(payment.paid_at) !== payload.pay_date || !same(payment.tax_snapshot || null, source.tax_snapshot || null) ||
          differentAmounts(payment, source, paymentAmounts)
      })) throw Error('The saved payroll payments do not match the printed check. Retry saving the same check.')
  }
  return receipt
}

function remember(request, row) {
  let receipt = null
  if (row.status === 'confirmed') receipt = verifyReceipt(row.receipt, { ...request, reservation:row, payload:row.payload })
  else if (row.receipt) throw Error('An unfinished check unexpectedly contained a saved receipt. Recover the same request before printing.')
  request.reservation = row
  if (row.payload) request.payload = row.payload
  request.receipt = receipt
  return row
}

// Calls for one request are serialized. A repeated click shares its pending
// operation; failures retain the UUID and frozen payload for an exact retry.
function operation(request, key, work) {
  if (request.inFlight && request.operation === key) return request.inFlight
  const previous = request.inFlight
  const promise = (async () => {
    if (previous) await previous.catch(() => {})
    return work()
  })()
  request.inFlight = promise
  request.operation = key
  return promise.finally(() => {
    if (request.inFlight === promise) { request.inFlight = null; request.operation = null }
  })
}

async function rpc(client, name, args) {
  const query = client.rpc(name, args)
  const result = await (query.abortSignal ? query.abortSignal(AbortSignal.timeout(30000)) : query)
  if (result.error) throw result.error
  return result.data
}

export function createCheckPrintRequest(kind, reservation = null, requestId = null) {
  if (!kinds.has(kind)) throw Error('Unknown check type.')
  const request = { requestId:reservation?.request_id || requestId || crypto.randomUUID(), kind,
    reservation:null, payload:null, receipt:null, outcome:null, inFlight:null, operation:null, originalClaimAttempted:false }
  request.outcome = savedOutcome(request.requestId)
  if (reservation) remember(request, verifyReservation(reservation, request))
  return request
}

export function reserveCheckNumber(client, request) {
  return operation(request, 'reserve', async () => {
    if (request.reservation?.status === 'canceled') throw Error('This reservation was canceled. Open a new check to reserve an available number.')
    if (request.reservation) return request.reservation
    const row = verifyReservation(one(await rpc(client, 'reserve_check_number', { p_request_id:request.requestId, p_kind:request.kind })), request)
    remember(request, row)
    if (row.status === 'canceled') throw Error('This reservation was canceled. Open a new check to reserve an available number.')
    return row
  })
}

export function stageCheckPrint(client, request, payload) {
  return operation(request, `stage:${JSON.stringify(stable(payload))}`, async () => {
    if (!object(payload)) throw Error('The check details are required before printing.')
    if (request.reservation?.status === 'canceled') throw Error('This number reservation was canceled and cannot be printed.')
    if (request.reservation?.status === 'confirmed') throw Error('This check was already saved. Print a non-negotiable copy of the saved check instead.')
    if (request.outcome) throw Error('Resolve the previous print result before printing this check again.')
    if (request.payload && !same(request.payload, payload)) throw Error('Resolve the previous print result before changing this check.')
    const firstAttempt = !request.payload
    request.payload ||= structuredClone(payload)
    let response
    try {
      response = await rpc(client, 'stage_check_print_v2', { p_request_id:request.requestId, p_payload:request.payload })
    } catch (error) {
      if (request.kind === 'payroll' && error.code === '23514' && error.message?.includes('Another print session has already reserved this payroll period')) {
        // This specific transaction was rolled back. An unknown response must
        // instead retain the frozen payload and require result recovery.
        if (firstAttempt && request.reservation?.status === 'reserved') request.payload = null
        throw Error('Another print session is handling this pay period. Check Printed checks and have the original operator resolve the attempt. If it was canceled, retry this draft. If saved, close this draft and reopen the saved check.')
      }
      if (request.kind === 'payroll' && error.code === '55000') {
        throw Object.assign(Error(error.message),{staleRequestId:request.requestId})
      }
      throw error
    }
    const row = verifyReservation(one(response), request)
    if (row.status !== 'printing' || !same(row.payload, request.payload)) throw Error('The prepared check details could not be verified. Recover the same request before printing.')
    return remember(request, row)
  })
}

// Never accept a recalculated amount, payee, date or pay stub for a replacement.
// Keep the request ID across a lost RPC response so retrying cannot allocate twice.
export function stagePayrollReissue(client, request, source, reason) {
  return operation(request, 'reissue', async () => {
    if (source?.kind !== 'payroll' || !source.payload?.display?.row ||
      !['printing','confirmed'].includes(source.status) || request.kind !== 'payroll' ||
      request.requestId === source.request_id || request.outcome || request.originalClaimAttempted) {
      throw Error('Reopen the original payroll check before replacing it.')
    }
    const row = verifyReservation(one(await rpc(client, 'reissue_payroll_check', {
      p_source_request_id:source.request_id, p_request_id:request.requestId, p_reason:reason,
    })), request)
    const predecessor = source.status === 'confirmed' ? source.receipt.check.id : source.reissue_check_id ?? null
    if (row.status !== 'printing' || row.check_number === source.check_number ||
      row.reissue_source_request_id !== source.request_id || row.reissue_source_number !== source.check_number ||
      (row.reissue_check_id ?? null) !== predecessor || row.reissue_reason !== reason || !same(row.payload,source.payload)) {
      throw Error('The replacement could not be verified. Review Printed checks before continuing.')
    }
    return remember(request,row)
  })
}

export function confirmCheckPrinted(client, request) {
  return operation(request, 'confirm', () => outcomeLock(request, async () => {
    if (request.outcome === 'canceled') throw Error('Cancellation was already selected. Retry canceling this check; its number stays protected.')
    if (request.reservation?.status === 'canceled') throw Error('This reservation was canceled. Its number cannot be saved by this request.')
    if (request.receipt) return verifyReceipt(request.receipt, request)
    if (request.reservation?.status !== 'printing' || !request.payload) throw Error('Recover the prepared check before confirming its printing.')
    recordOutcome(request, 'printed')
    const receipt = verifyReceipt(await rpc(client, 'confirm_check_printed', { p_request_id:request.requestId }), request)
    request.receipt = receipt
    request.reservation = { ...request.reservation, status:'confirmed', receipt }
    // Keep the printed choice for stale windows holding this UUID. They must
    // not replace it with cancellation after the successful response returns.
    return receipt
  }))
}

export function cancelCheckPrint(client, request) {
  return operation(request, 'cancel', () => outcomeLock(request, async () => {
    if (request.outcome === 'printed') throw Error('Printing was confirmed. Retry saving this printed check; its number cannot be released.')
    if (request.reservation?.status === 'confirmed' || request.receipt) throw Error('This printed check was saved. Its number cannot be released; use Void check if needed.')
    if (request.reservation?.status === 'canceled') return request.reservation
    recordOutcome(request, 'canceled')
    const row = verifyReservation(one(await rpc(client, 'cancel_check_print', { p_request_id:request.requestId })), request)
    if (row.status !== 'canceled') throw Error('Cancellation could not be verified. Retry canceling the same reservation.')
    remember(request, row)
    clearOutcome(request)
    return row
  }))
}

export async function loadPendingCheckPrints(client, { kind } = {}) {
  if (kind && !kinds.has(kind)) throw Error('Unknown check type.')
  let actor
  if (client.auth?.getSession) {
    const { data, error } = await client.auth.getSession()
    if (error) throw error
    actor = data?.session?.user?.id
    if (!actor) return []
  }
  const rows = []
  for (let offset = 0; ; offset += 500) {
    let query = client.from('check_print_reservations').select(reservationFields)
      .in('status', ['reserved', 'printing']).order('created_at', { ascending:true }).range(offset, offset + 499)
    if (kind) query = query.eq('kind', kind)
    if (actor) query = query.eq('created_by', actor)
    const result = await (query.abortSignal ? query.abortSignal(AbortSignal.timeout(30000)) : query)
    if (result.error) throw result.error
    for (const row of result.data || []) {
      const request = createCheckPrintRequest(row.kind, row)
      if (!['reserved', 'printing'].includes(row.status) || (kind && row.kind !== kind) || (actor && row.created_by !== actor)) throw Error('The unfinished check list could not be verified.')
      rows.push(request.reservation)
    }
    if (!result.data || result.data.length < 500) return rows
  }
}

// Only read a known UUID. Do not use the reserve RPC to look up a stale
// preview since that RPC can allocate a number if an ID is missing.
export async function readPayrollReservation(client, request) {
  if (request.kind !== 'payroll' || !request.reservation) throw Error('Select an existing payroll check.')
  const query = client.from('check_print_reservations').select(reservationFields)
    .eq('kind','payroll').eq('request_id',request.requestId).limit(1)
  const result = await (query.abortSignal ? query.abortSignal(AbortSignal.timeout(10000)) : query)
  if (result.error) throw result.error
  const row = verifyReservation(one(result.data),request)
  if (row.payload && request.payload && !same(row.payload,request.payload)) {
    throw Error('The check details changed. Review Printed checks before continuing.')
  }
  if (row.status === 'confirmed') verifyReceipt(row.receipt,{...request,payload:row.payload})
  if (row.status === 'canceled') clearOutcome(request)
  return row
}

// These opaque permissions exist only in the window that received the first
// successful server claim. Rehydrating a reservation never recreates one.
export function isOriginalCheckPrintPermit(permit, checkNumber) {
  const saved = permit && typeof permit === 'object' ? originalPermits.get(permit) : null
  return Boolean(saved?.active && saved.checkNumber === Number(checkNumber))
}

export async function claimOriginalCheckPrints(client, requests) {
  if (!Array.isArray(requests) || !requests.length || requests.length > 200 ||
    new Set(requests.map(request => request?.requestId)).size !== requests.length) {
    throw Error('Choose a valid batch of original checks.')
  }
  for (const request of requests) {
    if (!request?.requestId || request.reservation?.status !== 'printing' || !request.payload ||
      request.outcome || request.originalClaimAttempted || request.reservation.original_print_claimed_at) {
      throw Error('An original was already prepared for this check. Confirm its result or print a non-negotiable copy.')
    }
  }
  const attempts = requests.map(request => ({request_id:request.requestId, attempt_id:crypto.randomUUID()}))
  // Set this before the request: a lost HTTP reply must not cause a second
  // native print, and concurrent callers must not share a granted permission.
  requests.forEach(request => { request.originalClaimAttempted = true })
  const result = one(await rpc(client, 'claim_check_original_print_batch', {p_requests:attempts}))
  if (!object(result) || result.granted !== true || !Array.isArray(result.permits) || result.permits.length !== requests.length) {
    throw Error('No new original was authorized. Its number remains protected; review the existing print result.')
  }
  const verified = requests.map((request, index) => {
    const matches = result.permits.filter(value => value?.reservation?.request_id === request.requestId)
    if (matches.length !== 1) throw Error('The original check permissions could not be verified.')
    const value = matches[0], row = verifyReservation(value.reservation, request)
    if (value.granted !== true || value.attempt_id !== attempts[index].attempt_id ||
      row.original_print_attempt !== attempts[index].attempt_id || !row.original_print_claimed_at ||
      row.status !== 'printing' || !same(row.payload, request.payload)) {
      throw Error('The original check details changed. Do not print this check.')
    }
    return {request, row}
  })
  return verified.map(({request, row}) => {
    remember(request, row)
    const permit = Object.freeze({})
    originalPermits.set(permit, {request, checkNumber:row.check_number, active:false, used:false})
    return {requestId:request.requestId, checkNumber:row.check_number, reservation:row, permit}
  })
}

// Finish font loading and layout BEFORE entering this synchronous function.
// No await is allowed between making an original visible and invoking print.
export function printClaimedCheckOriginals(target, claims, {renderOriginal, renderCopy, isReadOnly = () => false}) {
  const metadata = claims.map(claim => originalPermits.get(claim?.permit))
  if (!target || target.closed || typeof target.print !== 'function' || !target.document?.documentElement ||
    !claims.length || metadata.some((saved, index) => !saved || saved.used || saved.active || saved.checkNumber !== claims[index].checkNumber) ||
    new Set(claims.map(claim => claim.permit)).size !== claims.length || originalWindows.has(target) || isReadOnly()) {
    throw Error('A fresh original check permission is required before printing.')
  }
  const html = target.document.documentElement
  let nativeCall = false, beforeSeen = false, cleaned = false
  const cleanup = () => {
    html.removeAttribute('data-check-original-print-active')
    metadata.forEach(saved => { saved.active = false })
    if (!cleaned) {
      cleaned = true
      try { renderCopy() }
      catch { if (typeof target.close === 'function' && target !== globalThis.window) target.close() }
    }
  }
  const beforePrint = () => {
    if (!nativeCall || beforeSeen || isReadOnly()) { cleanup(); return }
    beforeSeen = true
  }
  originalWindows.add(target)
  target.addEventListener?.('beforeprint', beforePrint)
  target.addEventListener?.('afterprint', cleanup)
  try {
    metadata.forEach(saved => { saved.active = true; saved.used = true })
    renderOriginal(claims)
    if (target.closed || cleaned || isReadOnly()) throw Error('The original print was interrupted. Review the saved print result.')
    nativeCall = true
    html.setAttribute('data-check-original-print-active', 'true')
    target.print()
    // A blocked or deferred native call may return without beforeprint.
    // The one-use claim remains consumed even if no dialog was observed.
    if (!beforeSeen && metadata.some(saved=>saved.request.kind === 'payroll')) {
      throw Error('The browser did not report opening the print dialog. Check the printer and queue before confirming or replacing any check.')
    }
    for (const saved of metadata) saved.request.printDialogObserved = beforeSeen
  } finally {
    nativeCall = false
    cleanup()
    target.removeEventListener?.('beforeprint', beforePrint)
    target.removeEventListener?.('afterprint', cleanup)
    originalWindows.delete(target)
  }
}
