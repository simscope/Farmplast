import { getPayrollPaymentDate } from './payrollYtd.js'
import { assertPaCheckAmount, assertPaPayrollReady } from './payrollTaxSnapshot.js'
import { revalidateRecordedPayrollRow } from './savedPayrollChecks.js'
import { getPrintRowKey, mapPayrollRowToCheckTotals } from './payrollPrint.js'
import {
  cancelCheckPrint, confirmCheckPrinted, createCheckPrintRequest, loadPendingCheckPrints,
  reserveCheckNumber, stageCheckPrint,
} from './checkPrintReservations.js'

const deductions = ['rent','electric','water','clean','transport']
const cash = value => Math.round((Number(value || 0) + Number.EPSILON) * 100) / 100
const sources = item => item.grouped_company ? item.grouped_items || [] : [item]
const owner = item => sources(item)[0]?.employee?.id
const requestKey = (week,item) => JSON.stringify([week.startText,week.endText,sources(item).map(source=>source.employee.id).sort()])
const number = item => item.recordedCheck?.check_number || item.printRequest?.reservation?.check_number || item.print_check_number

async function journalFor(client, storage) {
  const session = client.auth?.getSession ? await client.auth.getSession() : null
  const key = `farmplast.payroll-print-requests.v1:${session?.data?.session?.user?.id || 'local'}`
  let values = {}
  try { values = JSON.parse(storage?.getItem(key) || '{}') } catch { /* Storage is optional; server reservations remain recoverable. */ }
  return { values, save() { try { storage?.setItem(key,JSON.stringify(values)) } catch { /* A blocked browser store must not alter server state. */ } } }
}

function displayRow(item) {
  const row = { ...item }
  delete row.printRequest
  return JSON.parse(JSON.stringify(row))
}

export function reservationPayloadToPayrollRow(reservation) {
  const payload = reservation?.payload
  if (reservation.kind !== 'payroll' || !payload?.display?.row) throw Error('This pending check needs review before printing.')
  return {
    ...payload.display.row,
    paymentDate:payload.pay_date,
    print_check_number:reservation.check_number,
    printRequest:createCheckPrintRequest('payroll',reservation),
  }
}

function recordedPayrollRow(item, receipt) {
  return { ...item, recordedCheck:receipt.check, recordedPaymentDate:item.paymentDate,
    print_check_number:receipt.check.check_number, printRequest:null }
}

// A replacement carries its own frozen print request. Only an unfinished
// source hands off its journal entry to the new result buttons.
export function adoptPayrollReissue(week, item, reservation, { journal, receipt, printDialogObserved } = {}) {
  const payload = reservation?.payload
  if (!payload || payload.pay_period_start !== week.startText || payload.pay_period_end !== week.endText ||
    Number(number(item)) === reservation.check_number) throw Error('The replacement check does not match this payroll period.')
  const replacement = reservationPayloadToPayrollRow(reservation)
  if (item.recordedCheck) {
    if (!receipt?.check || receipt.check.check_number !== reservation.check_number ||
      receipt.check.employee_id !== item.recordedCheck.employee_id) throw Error('The replacement receipt could not be verified.')
    return recordedPayrollRow(replacement,receipt)
  }
  const key = requestKey(week,item)
  if (!item.printRequest || reservation.status !== 'printing' ||
    reservation.reissue_source_request_id !== item.printRequest.requestId || key !== requestKey(week,replacement)) {
    throw Error('The replacement does not match the unfinished check.')
  }
  replacement.printRequest.printDialogObserved = printDialogObserved
  if (journal) {
    journal.values[key] = {requestId:replacement.printRequest.requestId,outcome:replacement.printRequest.outcome}
    journal.save()
  }
  return replacement
}

// A canceled or confirmed number may have been resolved in another window.
// Keep the local copy and session journal aligned without allocating a number.
export function reconcilePayrollRow(week,item,reservation,journal) {
  const request = item.printRequest
  if (request?.requestId !== reservation.request_id || reservation.check_number !== number(item)) {
    throw Error('This print request changed. Review Printed checks before continuing.')
  }
  if (reservation.status === 'reserved') return item
  const key = requestKey(week,item)
  if (reservation.status === 'canceled' || reservation.status === 'confirmed') {
    if (journal && journal.values[key]?.requestId === request.requestId) {
      delete journal.values[key]
      journal.save()
    }
    if (reservation.status === 'canceled') return null
    return recordedPayrollRow(reservationPayloadToPayrollRow(reservation),reservation.receipt)
  }
  const recovered = reservationPayloadToPayrollRow(reservation)
  recovered.printRequest.outcome ||= request.outcome
  recovered.printRequest.printDialogObserved = request.printDialogObserved
  return recovered
}

// Use the same net and YTD values in the live preview, frozen check and payment.
// An operator's change to take-home pay is neither a tax nor a reimbursement.
export function payrollAmountTotals(totals, amount) {
  const netPay = cash(amount)
  const deltaCents = Math.round(netPay * 100) - Math.round(Number(totals.netPay) * 100)
  if (!deltaCents) return totals
  const adjusted = {
    ...totals, netPay,
    ytdNetPay: cash(Number(totals.ytdNetPay ?? totals.netPay) + deltaCents / 100),
  }
  if (totals.taxSnapshot?.jurisdiction === 'PA') {
    const snapshot = { ...totals.taxSnapshot, netPay }
    const cents = Math.round((snapshot.netAdjustment ?? 0) * 100) + deltaCents
    if (cents) snapshot.netAdjustment = cents / 100
    else delete snapshot.netAdjustment
    adjusted.taxSnapshot = snapshot
  }
  return adjusted
}

export function payrollPrintPayload(item, week, paymentDate = item.paymentDate, printedAmount) {
  const date = getPayrollPaymentDate(paymentDate)
  const totals = mapPayrollRowToCheckTotals(item)
  const components = sources(item)
  if (!date || !owner(item) || !components.length) throw Error('Choose a valid check date and employee.')
  const amount = printedAmount === undefined || printedAmount === '' ? Number(totals.netPay) : Number(printedAmount)
  if (!Number.isFinite(amount) || amount < 0 || cash(amount) !== amount) throw Error('Enter a valid check amount with up to two decimal places.')
  components.forEach(source=>assertPaPayrollReady(mapPayrollRowToCheckTotals(source)))
  if (item.grouped_company && cash(amount) !== cash(totals.netPay)) throw Error('A company check must match the combined employee payments. Update its employee amounts before printing.')
  if (amount !== cash(totals.netPay) && (item.recordedCheck || totals.taxMeta?.recorded || item.printRequest?.payload)) {
    throw Error('The amount on an already prepared or saved check cannot change.')
  }
  if (totals.taxSnapshot?.jurisdiction === 'PA') assertPaCheckAmount(totals,totals.taxSnapshot.netPay)
  const frozenTotals = payrollAmountTotals(totals,amount)
  assertPaCheckAmount(frozenTotals,amount)
  const frozen = {
    ...item,paymentDate:date,netPay:amount,checkTotals:frozenTotals,totals:frozenTotals,
    ...(item.grouped_company ? {grouped_items:components.map(source=>({...source,paymentDate:date}))} : {}),
  }
  const payments = components.map(source=>{
    const value = item.grouped_company ? mapPayrollRowToCheckTotals(source) : frozenTotals
    return {
      employee_id:source.employee.id,total_labor:cash(value.totalLabor),employee_tax:cash(value.employeeTaxNum),
      ...Object.fromEntries(deductions.map(key=>[key,cash(value[`${key}Num`])])),
      net_pay:cash(item.grouped_company ? value.netPay : amount),tax_snapshot:structuredClone(value.taxSnapshot || null),
    }
  })
  return {
    employee_id:owner(item),pay_period_start:week.startText,pay_period_end:week.endText,pay_date:date,
    regular_hours:Number(totals.mainHours ?? totals.taxableHours ?? 0),overtime_hours:Number(totals.overtimeHours || 0),
    regular_labor:cash(totals.mainLabor ?? totals.taxableLabor),overtime_labor:cash(totals.overtimeLabor),
    gross_pay:cash(totals.totalLabor),employee_tax:cash(totals.employeeTaxNum),
    ...Object.fromEntries(deductions.map(key=>[key,cash(totals[`${key}Num`])])),
    net_pay:cash(amount),tax_snapshot:structuredClone(frozenTotals.taxSnapshot || null),payments,display:{row:displayRow(frozen)},
  }
}

// Reservations exist outside payroll history. Reopening a prepared attempt
// recovers its exact printed payload instead of allocating a second number.
export async function preparePayrollReservations(client, week, rows, { storage } = {}) {
  const pending = await loadPendingCheckPrints(client,{kind:'payroll'})
  const journal = await journalFor(client,storage)
  const used = new Set()
  const prepared = []
  let currentRequestRow = null
  try {
  for (const item of rows) {
    if (item.recordedCheck) { prepared.push(item); continue }
    const key = requestKey(week,item)
    const exact = pending.find(row=>!used.has(row.request_id) && row.status === 'printing' &&
      row.payload?.employee_id === owner(item) && row.payload.pay_period_start === week.startText && row.payload.pay_period_end === week.endText &&
      JSON.stringify((row.payload.payments || []).map(payment=>payment.employee_id).sort()) === JSON.stringify(sources(item).map(source=>source.employee.id).sort()))
    const remembered = journal.values[key]
    const rememberedId = typeof remembered === 'string' ? remembered : remembered?.requestId
    const previous = exact || pending.find(row=>row.request_id === rememberedId && !used.has(row.request_id))
    const request = previous ? createCheckPrintRequest('payroll',previous) : createCheckPrintRequest('payroll')
    if (!previous && rememberedId) request.requestId = rememberedId
    if (rememberedId === request.requestId && typeof remembered === 'object') request.outcome ||= remembered.outcome || null
    journal.values[key] = {requestId:request.requestId,outcome:request.outcome}; journal.save()
    currentRequestRow={...item,printRequest:request}
    let reservation
    try { reservation = previous || await reserveCheckNumber(client,request) } catch (error) {
      if (request.reservation?.status !== 'canceled') throw error
      delete journal.values[key]; journal.save()
      throw Error('This attempt was canceled. Reopen the preview to reserve an available number.')
    }
    if (reservation.status === 'confirmed' && reservation.receipt?.check) {
      const recovered = reservationPayloadToPayrollRow(reservation)
      currentRequestRow=null
      prepared.push(recordedPayrollRow(recovered,reservation.receipt))
      delete journal.values[key]; journal.save()
      continue
    }
    if (!['reserved','printing'].includes(reservation.status)) {
      delete journal.values[key]; journal.save()
      throw Error('This draft was already resolved. Reopen the check to load its saved status.')
    }
    used.add(reservation.request_id)
    currentRequestRow=null
    prepared.push(reservation.status === 'printing' ? {...reservationPayloadToPayrollRow(reservation),printRequest:request} : {
      ...item,printRequest:request,print_check_number:reservation.check_number,
    })
  }
  } catch (error) {
    error.preparedRows = [...prepared,...(currentRequestRow ? [currentRequestRow] : []),...rows.slice(prepared.length+(currentRequestRow ? 1 : 0))]
    error.journal = journal
    error.otherPending = pending.filter(row=>!used.has(row.request_id))
    throw error
  }
  return {rows:prepared,otherPending:pending.filter(row=>!used.has(row.request_id)),journal}
}

export async function stagePayrollRows(client, week, rows, edits = {}) {
  for (const item of rows) {
    if (item.recordedCheck) { await revalidateRecordedPayrollRow(client,week,item); continue }
    if (!item.printRequest?.reservation || item.printRequest.reservation.status !== 'reserved') throw Error('Resolve the previous print result before printing again.')
    payrollPrintPayload(item,week,item.paymentDate,edits[getPrintRowKey(item)]?.amount)
  }
  const staged = []
  for (const item of rows) {
    if (item.recordedCheck) { staged.push(item); continue }
    const payload = payrollPrintPayload(item,week,item.paymentDate,edits[getPrintRowKey(item)]?.amount)
    const reservation = await stageCheckPrint(client,item.printRequest,payload)
    staged.push({...reservationPayloadToPayrollRow(reservation),printRequest:item.printRequest})
  }
  return staged
}

export async function resolvePayrollReservation(client, week, item, printed, journal) {
  const request = item.printRequest
  const key = requestKey(week,item)
  if (printed && request.reservation?.status !== 'printing' && !request.receipt) throw Error('Recover the prepared check before confirming its printing.')
  if (request.outcome && request.outcome !== (printed ? 'printed' : 'canceled')) throw Error('Retry the previously selected print result for this check.')
  if (journal) { journal.values[key] = {requestId:request.requestId,outcome:printed ? 'printed' : 'canceled'}; journal.save() }
  let resolved = null
  if (printed) {
    const receipt = await confirmCheckPrinted(client,request)
    resolved = recordedPayrollRow(item,receipt)
  } else await cancelCheckPrint(client,request)
  if (journal) { delete journal.values[key]; journal.save() }
  return resolved
}

export async function cancelUnprintedPayrollReservations(client, rows, journal, week) {
  for (const item of rows) {
    const request = item.printRequest
    if (!request) continue
    if (!request.reservation) await reserveCheckNumber(client,request)
    if (request.reservation?.status === 'printing') throw Error('Confirm whether the check printed before closing.')
    if (request.reservation?.status === 'reserved') await cancelCheckPrint(client,request)
    if (journal && week) { delete journal.values[requestKey(week,item)]; journal.save() }
  }
}

export const payrollPrintNumber = number
