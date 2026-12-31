import { cloneElement, useEffect, useRef, useState } from 'react'
import '../employeeResponsive.css'
import { createRoot } from 'react-dom/client'
import { flushSync } from 'react-dom'
import { Plus, Printer, X } from 'lucide-react'
import PayrollCheck from './PayrollCheck'
import ManualCheckHistory from './ManualCheckHistory'
import ManualPayeeInput from './ManualPayeeInput'
import PrintResultPanel from './PrintResultPanel'
import CheckTextSizeToggle from './CheckTextSizeToggle'
import { prepareMicrFont } from '../../utils/prepareMicrFont'
import { getPayrollPaymentDate } from '../../utils/payrollYtd'
import { getManualCheckErrors, parseManualCheckAmount } from '../../utils/manualCheck'
import { supabase } from '../../lib/supabase'
import { isManualCheckVoid, loadManualCheck, manualCheckForm, voidManualCheck } from '../../utils/manualCheckPersistence'
import { cancelCheckPrint, claimOriginalCheckPrints, confirmCheckPrinted, createCheckPrintRequest, loadPendingCheckPrints, printClaimedCheckOriginals, reserveCheckNumber, stageCheckPrint } from '../../utils/checkPrintReservations'
import { getPayrollReserveReadOnly, usePayrollReserveReadOnly } from '../../context/usePayrollReserveReadOnly'

const inputClass = 'mt-1 w-full rounded-lg border border-slate-700 bg-[#08101c] px-3 py-2 text-sm text-white outline-none focus:border-cyan-500 [color-scheme:dark]'
const journalKey = 'farmplast.manual-check-print.v1'
const emptyForm = () => ({ payee:'', payDate:getPayrollPaymentDate(new Date()), amount:'', memo:'' })
const payloadForm = payload => payload ? manualCheckForm(payload) : emptyForm()
function readJournal() {
  let raw
  try { raw = sessionStorage.getItem(journalKey) || 'null' } catch { return null }
  try {
    const value = JSON.parse(raw)
    return value && /^[\da-f]{8}-[\da-f]{4}-[\da-f]{4}-[\da-f]{4}-[\da-f]{12}$/i.test(value.requestId) ? value : null
  } catch {
    // A partially written journal can still identify its server reservation.
    const requestId = raw.match(/[\da-f]{8}-[\da-f]{4}-[\da-f]{4}-[\da-f]{4}-[\da-f]{12}/i)?.[0]
    return requestId ? { requestId } : null
  }
}
function journal(current) {
  try {
    if (current && !['confirmed', 'canceled'].includes(current.reservation?.status)) sessionStorage.setItem(journalKey, JSON.stringify({ requestId:current.requestId, outcome:current.outcome }))
    else sessionStorage.removeItem(journalKey)
  } catch { /* Server pending recovery remains available if tab storage is disabled. */ }
}

// A closed or backgrounded popup may never run its next animation frame.
// Release the form in that case without claiming an original.
function waitForPrintLayout(target) {
  return new Promise((resolve, reject) => {
    function finish(error) {
      clearTimeout(timer)
      target.removeEventListener('pagehide', interrupted)
      if (error) reject(error)
      else resolve()
    }
    const interrupted = () => finish(Error('The print window closed or stopped responding before printing.'))
    const timer = setTimeout(interrupted, 10000)
    target.addEventListener('pagehide', interrupted, { once:true })
    target.requestAnimationFrame(() => target.requestAnimationFrame(() => finish()))
  })
}

// Print dialogs may leave the copy tab in front of the result controls.
// Returning to the form never records or discards the print result.
function showReturnToForm(target, saved) {
  if (target.closed) return
  const doc = target.document
  const style = doc.createElement('style')
  style.textContent = '@media print { #return-to-manual { display:none!important } }'
  doc.head.append(style)
  const bar = doc.createElement('div')
  bar.id = 'return-to-manual'
  bar.style.cssText = 'position:sticky;top:0;z-index:10;display:flex;align-items:center;flex-wrap:wrap;gap:12px;background:#07111f;color:white;padding:14px 20px;font:14px Arial,sans-serif'
  const button = doc.createElement('button')
  button.type = 'button'
  button.textContent = 'Return to Blank check'
  button.style.cssText = 'border:0;border-radius:8px;background:#0891b2;color:white;padding:10px 16px;font-weight:bold;cursor:pointer'
  button.onclick = () => { window.focus(); target.close() }
  bar.append(button, saved ? 'Return to start a new check.' : 'Confirm the print result in Blank check before starting a new check.')
  doc.body.prepend(bar)
  window.focus()
}

export default function ManualCheckDialog({ employees = [], onClose, pendingRequest, onRequestState }) {
  const readOnly = usePayrollReserveReadOnly()
  const suppliedRequest = pendingRequest?.request || (pendingRequest?.kind === 'manual' ? pendingRequest : null)
  const suppliedSaved = pendingRequest?.saved || suppliedRequest?.receipt?.check || null
  const [form, setForm] = useState(() => suppliedSaved ? manualCheckForm(suppliedSaved) : payloadForm(suppliedRequest?.payload))
  const [savedCheck, setSavedCheck] = useState(suppliedSaved)
  const [reservation, setReservation] = useState(suppliedRequest?.reservation || null)
  const [requestView, setRequestView] = useState(() => suppliedRequest ? { requestId:suppliedRequest.requestId, outcome:suppliedRequest.outcome } : null)
  const [reserving, setReserving] = useState(!suppliedSaved)
  const [initializationVersion, setInitializationVersion] = useState(0)
  const [awaitingResult, setAwaitingResult] = useState(suppliedRequest?.reservation?.status === 'printing')
  const [frozen, setFrozen] = useState(Boolean(suppliedRequest?.payload))
  const [otherReservations, setOtherReservations] = useState([])
  const [historyVersion, setHistoryVersion] = useState(0)
  const [draftVersion, setDraftVersion] = useState(0)
  const [lastSavedNumber, setLastSavedNumber] = useState(null)
  const [errors, setErrors] = useState([])
  const [printing, setPrinting] = useState(false)
  const [largeCheckText, setLargeCheckText] = useState(false)
  const [settling, setSettling] = useState(false)
  const [voidConfirm, setVoidConfirm] = useState(Boolean(pendingRequest?.voidPending))
  const [voidReason, setVoidReason] = useState(pendingRequest?.voidPending?.reason || '')
  const [voidUncertain, setVoidUncertain] = useState(Boolean(pendingRequest?.voidPending))
  const [voiding, setVoiding] = useState(false)
  const dialog = useRef(null), payeeInput = useRef(null), printButton = useRef(null), printTarget = useRef(null)
  const newButton = useRef(null)
  const restorePrintFocus = useRef(true), busy = useRef(false), request = useRef(suppliedRequest)
  const initial = useRef({ request:suppliedRequest, saved:suppliedSaved }), initialization = useRef(null)
  const callbacks = useRef({ onClose, onRequestState })
  const amount = parseManualCheckAmount(form.amount), voided = isManualCheckVoid(savedCheck)
  const voidRecord = Array.isArray(savedCheck?.void_record) ? savedCheck.void_record[0] : savedCheck?.void_record
  const working = printing || voiding || settling || (!readOnly && reserving)
  const number = savedCheck?.check_number || reservation?.check_number || '', unsaved = !savedCheck
  const checkStatus = readOnly && !savedCheck ? 'Payroll reserve — read only' : voided ? `VOID manual check #${number}` : voidUncertain ? `Void not confirmed for check #${number}`
    : savedCheck ? `Saved manual check #${number} — copy only` : awaitingResult ? `Check #${number} — confirm the print result`
    : number ? `New manual check #${number} — reserved, not saved` : 'Reserving a check number…'
  const statusDescription = readOnly ? 'Check numbers and pending print results stay unchanged while the reserve is read only.' : voided ? 'This check stays in history. Its number cannot be reused.'
    : voidUncertain ? 'Use Retry void to confirm the saved status before printing.'
    : savedCheck ? 'Choose New check for a blank form. Copies keep the saved number and are not negotiable.'
    : awaitingResult ? 'To start another check after a successful print, choose Printed — save & new check. Closing leaves the result pending.'
    : 'Print one original and two non-negotiable copies, then confirm the result. This number is permanently retained, including after cancellation.'
  const update = (field, value) => { if (readOnly) return; setForm(previous => ({ ...previous, [field]:value })); setErrors([]) }
  const draftPreview = unsaved && !awaitingResult
  const check = <PayrollCheck largeCheckText={largeCheckText} manualFields={{ payee:form.payee.trim(), memo:form.memo.trim(), amount }} checkNumber={String(number)} payDate={form.payDate} printMode={draftPreview ? 'draft' : 'copy'} />

  useEffect(() => { callbacks.current = { onClose, onRequestState } }, [onClose, onRequestState])
  useEffect(() => { const previous = document.activeElement; return () => previous?.focus() }, [])
  useEffect(() => {
    if (!working && (restorePrintFocus.current || !savedCheck)) {
      restorePrintFocus.current = false
      const target = readOnly ? dialog.current?.querySelector('button:enabled') : awaitingResult ? dialog.current?.querySelector('[aria-label="Confirm print result"] button:enabled')
        : savedCheck ? newButton.current : !payeeInput.current?.matches(':disabled') ? payeeInput.current : printButton.current
      target?.focus()
    }
  }, [working, awaitingResult, savedCheck, readOnly, draftVersion])
  useEffect(() => {
    if (readOnly || getPayrollReserveReadOnly() || initial.current.saved) return
    let active = true
    // Replayed effects share initialization, so StrictMode cannot reserve twice.
    initialization.current ||= (async () => {
      let current = initial.current.request
      const pending = await loadPendingCheckPrints(supabase, { kind:'manual' })
      if (getPayrollReserveReadOnly()) return null
      // A deferred result may have been settled in the archive or another tab.
      // Refresh the same request before displaying its available actions.
      if (!current || current.reservation?.status === 'printing') {
        const remembered = current || readJournal()
        if (remembered) {
          // Retain this identity even if a terminal response fails verification.
          current = createCheckPrintRequest('manual', null, remembered.requestId)
          current.outcome ||= remembered.outcome
          if (!remembered.reservation) request.current = current
          let row = pending.find(item => item.request_id === remembered.requestId)
          if (!row) {
            const result = await supabase.from('check_print_reservations').select('*').eq('request_id', remembered.requestId).maybeSingle().abortSignal(AbortSignal.timeout(30000))
            if (result.error) throw result.error
            row = result.data
          }
          if (remembered.reservation && (row?.request_id !== remembered.requestId || row.kind !== 'manual' ||
            row.check_number !== remembered.reservation.check_number || row.status === 'reserved')) {
            throw Error('Unable to verify this unfinished check. Close and reopen Blank check to retry.')
          }
          if (row?.kind === 'manual' && row.status !== 'canceled') current = createCheckPrintRequest('manual', row)
          else if (row) current = null
          if (current && remembered.outcome) current.outcome ||= remembered.outcome
        }
      }
      if (getPayrollReserveReadOnly()) return null
      current ||= createCheckPrintRequest('manual')
      request.current = current; journal(current); callbacks.current.onRequestState({ request:current, saved:null })
      const row = await reserveCheckNumber(supabase, current)
      journal(current)
      return { current, row, pending:pending.filter(item => item.request_id !== current.requestId) }
    })()
    initialization.current.then(result => {
      if (!result) { initialization.current = null; return }
      if (!active) return
      const { current, row, pending } = result
      setReservation(row); setRequestView({ requestId:current.requestId, outcome:current.outcome }); setOtherReservations(pending)
      setFrozen(Boolean(row.payload)); setAwaitingResult(row.status === 'printing' || Boolean(current.outcome && row.status !== 'confirmed'))
      if (row.status === 'confirmed' && row.receipt?.check) {
        const saved = { ...row.receipt.check, void_record:null }
        setSavedCheck(saved); setForm(manualCheckForm(saved)); callbacks.current.onRequestState({ request:current, saved })
      } else if (row.payload) setForm(payloadForm(row.payload))
    }).catch(error => { if (active) setErrors([error.message || 'Unable to reserve a check number.']) })
      .finally(() => { if (active) setReserving(false) })
    return () => { active = false }
  }, [initializationVersion, readOnly])

  function publish(saved = savedCheck, voidPending = null) {
    const current = request.current
    journal(current); setRequestView(current ? { requestId:current.requestId, outcome:current.outcome } : null)
    callbacks.current.onRequestState({ request:current, saved, voidPending })
  }
  function rememberSavedCheck(row) { setSavedCheck(row); setAwaitingResult(false); setForm(manualCheckForm(row)); publish(row) }
  function closePrintPreview() {
    const target = printTarget.current
    printTarget.current = null
    if (target && !target.closed) target.close()
  }
  async function releaseUnprinted() {
    if (getPayrollReserveReadOnly()) return
    const current = request.current
    if (!current || ['confirmed', 'canceled'].includes(current.reservation?.status)) return
    if (awaitingResult || current.reservation?.status === 'printing' || current.outcome === 'printed') throw Error('Confirm whether this check printed before opening another check.')
    if (!current.reservation) await reserveCheckNumber(supabase, current)
    if (getPayrollReserveReadOnly()) return
    await cancelCheckPrint(supabase, current); setReservation(current.reservation); journal(current)
  }
  async function closeDialog() {
    if (readOnly || getPayrollReserveReadOnly()) { if (!busy.current && !printing && !voiding && !settling) callbacks.current.onClose(); return }
    if (busy.current || working) return
    if (awaitingResult || request.current?.reservation?.status === 'printing') {
      // Dismiss only. The user must explicitly confirm or cancel the attempt.
      publish(null)
      closePrintPreview()
      callbacks.current.onClose()
      return
    }
    busy.current = true; setSettling(true); setErrors([])
    try {
      if (voidUncertain) publish(savedCheck, { reason:voidReason.trim() })
      else { await releaseUnprinted(); callbacks.current.onRequestState(null) }
      callbacks.current.onClose()
    } catch (error) { setErrors([error.message || 'Unable to cancel this reservation. Retry closing the same check.']); publish() }
    finally { busy.current = false; setSettling(false) }
  }
  // Called under the existing busy lock. A failed reservation must retry its
  // own UUID and must never turn a confirmed check back into a pending one.
  async function startBlank(saved = null) {
    if (getPayrollReserveReadOnly()) return
    closePrintPreview()
    const current = request.current
    const unused = current?.reservation?.status === 'reserved' && !current.payload && !current.originalClaimAttempted && !current.outcome
    const next = unused ? current : createCheckPrintRequest('manual')
    request.current = next
    initial.current = {request:next, saved:null}
    initialization.current = null
    restorePrintFocus.current = true
    setLastSavedNumber(saved?.check_number || null)
    setAwaitingResult(false); setLargeCheckText(false)
    setSavedCheck(null); setReservation(next.reservation); setFrozen(false); setForm(emptyForm())
    setVoidConfirm(false); setVoidReason(''); setVoidUncertain(false)
    setDraftVersion(value => value + 1)
    publish(null)
    try {
      const row = await reserveCheckNumber(supabase, next)
      setReservation(row); publish(null)
    } catch (error) {
      setErrors([error.message || 'Unable to reserve the next number. Use Retry reservation.'])
    }
  }
  async function newCheck() {
    if (readOnly || getPayrollReserveReadOnly() || busy.current || working || awaitingResult || voidConfirm || voidUncertain || !number) return
    busy.current = true; setReserving(true); setErrors([])
    try {
      const current = request.current
      if (current?.reservation?.status === 'printing' || (current?.payload && current.reservation?.status !== 'confirmed')) {
        throw Error('Resolve the previous print result before starting another check.')
      }
      await startBlank()
    } catch (error) { setErrors([error.message || 'Unable to reserve a check number.']) }
    finally { busy.current = false; setReserving(false) }
  }
  async function retryReservation() {
    if (readOnly || getPayrollReserveReadOnly() || busy.current || working) return
    if (!request.current) { initialization.current = null; setReserving(true); setInitializationVersion(value => value + 1); return }
    busy.current = true; setReserving(true); setErrors([])
    try {
      const row = await reserveCheckNumber(supabase, request.current)
      setReservation(row); setFrozen(Boolean(row.payload))
      if (row.status === 'confirmed') rememberSavedCheck({ ...request.current.receipt.check, void_record:null })
      else {
        setAwaitingResult(row.status === 'printing' || Boolean(request.current.outcome))
        if (row.payload) setForm(payloadForm(row.payload))
        publish(null)
      }
    } catch (error) { setErrors([error.message || 'Unable to reserve a check number.']) }
    finally { busy.current = false; setReserving(false) }
  }
  async function openSavedCheck(row) {
    if (readOnly || getPayrollReserveReadOnly()) return
    if (!row) { await newCheck(); return }
    if (busy.current || working || awaitingResult) return
    busy.current = true; setSettling(true); setErrors([])
    try {
      await releaseUnprinted()
      if (getPayrollReserveReadOnly()) return
      request.current = null; setReservation(null); setFrozen(false)
      setVoidConfirm(false); setVoidReason(''); setVoidUncertain(false); rememberSavedCheck(row)
    } catch (error) { setErrors([error.message || 'Unable to open the saved check.']) }
    finally { busy.current = false; setSettling(false) }
  }
  async function recoverReservation(id) {
    if (readOnly || getPayrollReserveReadOnly()) return
    const row = otherReservations.find(item => item.request_id === id)
    if (!row || busy.current || working || awaitingResult) return
    busy.current = true; setSettling(true); setErrors([])
    try {
      await releaseUnprinted()
      if (getPayrollReserveReadOnly()) return
      request.current = createCheckPrintRequest('manual', row)
      setSavedCheck(null); setReservation(row); setForm(payloadForm(row.payload)); setFrozen(Boolean(row.payload))
      setAwaitingResult(row.status === 'printing' || Boolean(request.current.outcome))
      setOtherReservations(previous => previous.filter(item => item.request_id !== id)); publish(null)
    } catch (error) { setErrors([error.message || 'Unable to recover this check.']) }
    finally { busy.current = false; setSettling(false) }
  }
  async function settlePrint(printed, startNext = false) {
    if (readOnly || getPayrollReserveReadOnly() || busy.current || working || !request.current) return
    busy.current = true; setSettling(true); setErrors([])
    try {
      closePrintPreview()
      if (printed) {
        const receipt = await confirmCheckPrinted(supabase, request.current)
        const saved = { ...receipt.check, void_record:null }
        restorePrintFocus.current = true
        setReservation(request.current.reservation); rememberSavedCheck(saved); setHistoryVersion(value => value + 1)
        if (startNext) await startBlank(saved)
      } else {
        await cancelCheckPrint(supabase, request.current); journal(null); callbacks.current.onRequestState(null); callbacks.current.onClose()
      }
    } catch (error) { setErrors([error.message || 'Unable to confirm the print result. Retry the same choice.']); publish(null) }
    finally { busy.current = false; setSettling(false) }
  }
  async function confirmVoid() {
    if (readOnly || getPayrollReserveReadOnly() || busy.current || !savedCheck || voided) return
    busy.current = true; setVoiding(true); setErrors([])
    const reason = voidReason.trim(); publish(savedCheck, { reason })
    try {
      const event = await voidManualCheck(supabase, savedCheck.id, reason)
      rememberSavedCheck({ ...savedCheck, void_record:event }); setVoidConfirm(false); setVoidUncertain(false); setVoidReason(''); setHistoryVersion(value => value + 1)
    } catch (error) {
      setVoidUncertain(true); setErrors([error.message || 'Unable to confirm the void.', 'Retry void to recover the same check status. Printing is unavailable until its status is confirmed.'])
    } finally { busy.current = false; setVoiding(false) }
  }
  function keyDown(event) {
    if (event.key === 'Escape' && !busy.current) { event.preventDefault(); closeDialog() }
    if (event.key !== 'Tab') return
    const controls = [...dialog.current.querySelectorAll('button:enabled, select:enabled, input:enabled:not([tabindex="-1"])')], first = controls[0], last = controls.at(-1)
    if (event.shiftKey && document.activeElement === first) { event.preventDefault(); last?.focus() }
    else if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first?.focus() }
  }
  async function printCheck(event) {
    event.preventDefault()
    if (readOnly || getPayrollReserveReadOnly() || busy.current || working || awaitingResult || voided || voidUncertain || voidConfirm || !number) return
    const issues = getManualCheckErrors(form)
    if (issues.length) { setErrors(issues); return }
    const target = window.open('', '_blank')
    if (!target) { setErrors(['Allow pop-ups to open the check for printing.']); return }
    printTarget.current = target
    busy.current = true; restorePrintFocus.current = true; setPrinting(true); setErrors([])
    let root
    try {
      target.document.open(); target.document.write('<!doctype html><html><head><meta charset="utf-8"><title>Manual check</title><style>@page{size:215.9mm 279.4mm;margin:0}html,body{margin:0;padding:0;background:white;color:black}#manual-check-print{width:215.9mm;margin:0;padding:0}</style></head><body><div id="manual-check-print"></div></body></html>'); target.document.close()
      const base = target.document.createElement('base'); base.href = document.baseURI; target.document.head.prepend(base)
      root = createRoot(target.document.getElementById('manual-check-print')); flushSync(() => root.render(<p>Preparing check…</p>))
      target.addEventListener('pagehide', () => {
        if (printTarget.current === target) printTarget.current = null
        root.unmount()
      }, { once:true }); target.focus()
      if (!savedCheck) await prepareMicrFont(target)
      if (target.closed) return
      if (getPayrollReserveReadOnly()) throw Error('Payroll reserve is read only. Printing is unavailable until activation.')
      let snapshot, printedNumber = number, current
      if (savedCheck) {
        const row = await loadManualCheck(supabase, savedCheck.id); rememberSavedCheck(row)
        if (isManualCheckVoid(row)) throw Error(`Check #${row.check_number} is VOID and cannot be printed as an active check.`)
        snapshot = manualCheckForm(row); printedNumber = row.check_number
      } else {
        current = request.current
        if (!current || current.reservation?.status !== 'reserved' || current.originalClaimAttempted || current.reservation.original_print_claimed_at) {
          setAwaitingResult(Boolean(current?.payload)); publish(null)
          throw Error('An original was already prepared for this check. Confirm its print result; only non-negotiable copies can be printed again.')
        }
        const payload = { payee:form.payee.trim(), pay_date:form.payDate, amount_cents:amount.cents, memo:form.memo.trim() }
        setFrozen(true); publish(null)
        const row = await stageCheckPrint(supabase, current, payload)
        setReservation(row); snapshot = payloadForm(row.payload); printedNumber = row.check_number
        setAwaitingResult(true); publish(null)
      }
      if (getPayrollReserveReadOnly()) throw Error('Payroll reserve is read only. Printing is unavailable until activation.')
      if (target.closed) return
      const renderCheck = (printMode = 'copy', originalPrintPermit) => {
        if (target.closed) return
        flushSync(() => root.render(cloneElement(check, { checkNumber:String(printedNumber), payDate:snapshot.payDate,
          printMode, originalPrintPermit, manualFields:{ payee:snapshot.payee, memo:snapshot.memo, amount:parseManualCheckAmount(snapshot.amount) } })))
      }
      renderCheck()
      await waitForPrintLayout(target)
      if (getPayrollReserveReadOnly()) throw Error('Payroll reserve is read only. Printing is unavailable until activation.')
      if (target.closed) return
      if (savedCheck) target.print()
      else {
        const claims = await claimOriginalCheckPrints(supabase, [current])
        setReservation(current.reservation); publish(null)
        printClaimedCheckOriginals(target, claims, {
          renderOriginal: granted => renderCheck('original', granted[0].permit),
          renderCopy: () => renderCheck(),
          isReadOnly:getPayrollReserveReadOnly,
        })
      }
      showReturnToForm(target, Boolean(savedCheck))
    } catch (error) {
      setErrors([error.message || 'Unable to prepare the check for printing. Try again.'])
      if (!target.closed) { root?.unmount(); target.close() }
    } finally { busy.current = false; setPrinting(false) }
  }

  return <div className="payroll-dialog-overlay no-print fixed inset-0 z-[1100] flex items-center justify-center bg-black/75 p-2 sm:p-4" onKeyDown={keyDown}>
    <style>{'@media print{[data-manual-check-preview]{display:none!important}}'}</style>
    <section ref={dialog} role="dialog" aria-modal="true" aria-labelledby="manual-check-title" className="payroll-dialog-frame flex max-h-[96vh] w-full max-w-6xl flex-col overflow-hidden rounded-2xl border border-slate-700 bg-[#07111f] text-white shadow-2xl">
      <header className="flex shrink-0 items-start justify-between gap-3 border-b border-slate-800 px-4 py-3 sm:px-5">
        <div className="min-w-0"><h2 id="manual-check-title" className="text-lg font-bold">Blank check</h2><div aria-label="Manual check status" aria-live="polite" className="mt-1"><p className={`text-sm font-semibold ${voided ? 'text-red-200' : unsaved ? 'text-amber-200' : 'text-cyan-200'}`}>{checkStatus}</p><p className="mt-1 text-xs text-slate-300">{statusDescription}</p></div></div>
        <div className="flex shrink-0 items-center gap-2">
          <button ref={newButton} type="button" onClick={newCheck} disabled={readOnly || working || awaitingResult || voidConfirm || voidUncertain || !number}
            className="inline-flex items-center gap-1.5 rounded-lg bg-cyan-600 px-3 py-2 text-sm font-semibold text-white hover:bg-cyan-500 disabled:opacity-50">
            <Plus size={16}/> New check
          </button>
          <button type="button" aria-label="Close blank check" onClick={closeDialog} disabled={working} className="rounded-lg p-2 text-slate-300 hover:bg-slate-800 disabled:opacity-50"><X size={20}/></button>
        </div>
      </header>
      <div className="payroll-dialog-body overflow-y-auto">
        {awaitingResult && requestView && <PrintResultPanel items={[{ requestId:requestView.requestId, checkNumber:number, label:form.payee, outcome:requestView.outcome, canConfirm:Boolean(reservation?.original_print_claimed_at) }]} busy={working || readOnly} error={errors.join(' ')} onPrinted={() => settlePrint(true)} onPrintedAndNew={() => settlePrint(true,true)} onCanceled={() => settlePrint(false)} />}
        {lastSavedNumber && unsaved && !awaitingResult && <p role="status" className="bg-emerald-950 px-5 py-2 text-sm text-emerald-100">Check #{lastSavedNumber} saved.</p>}
        {otherReservations.length > 0 && <label className="block border-b border-slate-800 p-4 text-xs text-slate-300">Recover another unfinished manual check<select aria-label="Unfinished manual checks" className={inputClass} disabled={readOnly || working || awaitingResult} value="" onChange={event => recoverReservation(event.target.value)}><option value="">Choose an unfinished check…</option>{otherReservations.map(row => <option key={row.request_id} value={row.request_id}>#{row.check_number} · {row.payload?.payee || 'Unused draft'} · {row.status === 'printing' ? 'Print result needed' : 'Reserved'}</option>)}</select></label>}
        <ManualCheckHistory key={draftVersion} savedCheck={savedCheck} onSelect={openSavedCheck} disabled={readOnly || working || awaitingResult || voidConfirm || voidUncertain} refreshKey={historyVersion} />
        {voidConfirm && <div className="border-b border-amber-500/30 bg-amber-500/5 p-4 sm:p-5" aria-label="Confirm manual check void">
          <p className="text-sm font-semibold text-amber-200">Void check #{number}?</p><p className="mt-1 text-xs text-slate-300">The check and its number stay in history. It cannot be reactivated or printed as an active check. This marks the check VOID in Farmplast and does not contact the bank.</p>
          <label className="mt-3 block text-xs text-slate-300">Void reason (optional)<input className={inputClass} value={voidReason} maxLength={140} disabled={readOnly || voiding || voidUncertain} onChange={event => setVoidReason(event.target.value)} autoComplete="off" /></label>
          <div className="mt-3 flex flex-wrap justify-end gap-2"><button type="button" disabled={readOnly || voiding || voidUncertain} onClick={() => { setVoidConfirm(false); setVoidReason(''); setErrors([]) }} className="rounded-lg border border-slate-600 px-4 py-2 text-sm disabled:opacity-50">Cancel void</button><button type="button" disabled={readOnly || voiding} onClick={confirmVoid} className="rounded-lg bg-red-700 px-4 py-2 text-sm font-semibold hover:bg-red-600 disabled:opacity-50">{voiding ? 'Voiding…' : voidUncertain ? 'Retry void' : 'Confirm void'}</button></div>
        </div>}
        <form onSubmit={printCheck} noValidate className="border-b border-slate-800 p-4 sm:p-5">
          {voided && <div className="mb-3 rounded-lg border border-red-500/40 bg-red-500/10 p-3 text-sm text-red-200"><p className="font-bold">VOID — check #{number}</p><p className="mt-1 text-xs">Voided {new Date(voidRecord.voided_at).toLocaleString('en-US', { timeZone:'America/New_York' })} (New York). The original check number stays in history.</p>{voidRecord.reason && <p className="mt-1 text-xs">Reason: {voidRecord.reason}</p>}</div>}
          <fieldset disabled={readOnly || working || awaitingResult || frozen || Boolean(savedCheck)}><div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
            <ManualPayeeInput key={draftVersion} inputRef={payeeInput} inputClass={inputClass} employees={employees}
              value={form.payee} onChange={value => update('payee',value)}
              disabled={readOnly || working || awaitingResult || frozen || Boolean(savedCheck)} />
            <label className="text-xs text-slate-300">Check number<input className={inputClass} value={String(number)} placeholder="Reserving…" readOnly /></label>
            <label className="text-xs text-slate-300">Date<input className={inputClass} type="date" value={form.payDate} onChange={event => update('payDate', event.target.value)} /></label>
            <label className="text-xs text-slate-300">Amount ($)<input className={inputClass} value={form.amount} onChange={event => update('amount', event.target.value)} inputMode="decimal" placeholder="0.00" autoComplete="off" /></label>
            <label className="text-xs text-slate-300 sm:col-span-2 lg:col-span-3">Amount in words<input className={`${inputClass} text-cyan-100`} value={amount?.words || ''} readOnly tabIndex={-1} /></label>
            <label className="text-xs text-slate-300 sm:col-span-2 lg:col-span-4">Memo<input className={inputClass} value={form.memo} onChange={event => update('memo', event.target.value)} maxLength={140} autoComplete="off" /></label>
          </div></fieldset>
          <p className="mt-2 text-xs text-slate-400">{readOnly ? 'Printing and check changes are unavailable while this reserve is read only.' : voided ? 'This check is VOID. Its number will never be reused.' : savedCheck ? `Saved check #${number}. Only non-negotiable copies can be printed again. Use Void check if it was created by mistake.` : awaitingResult ? 'Confirm the print result above. This number stays protected even if printing was canceled.' : `Check #${number || '…'} is reserved. Print one original and two non-negotiable copies, then choose Printed — save or Canceled — keep number unused.`}</p>
          {!readOnly && !savedCheck && !awaitingResult && <p className="mt-1 text-xs text-slate-300">Choose US Letter, 100% scale (Actual size), and one copy.</p>}
          {!awaitingResult && errors.length > 0 && <ul role="alert" className="mt-3 list-inside list-disc rounded-lg border border-amber-500/30 bg-amber-500/10 p-3 text-sm text-amber-200">{errors.map(message => <li key={message}>{message}</li>)}</ul>}
          <div className="mt-4 flex flex-wrap items-center justify-end gap-2">
            <CheckTextSizeToggle checked={largeCheckText} onChange={setLargeCheckText} disabled={working || awaitingResult || voidConfirm || voidUncertain} />
            {!number && !reserving && <button type="button" onClick={retryReservation} disabled={readOnly || working} className="rounded-lg border border-amber-500/60 px-4 py-2 text-sm text-amber-100 disabled:opacity-50">Retry reservation</button>}
            {savedCheck && !voided && !voidConfirm && <button type="button" onClick={() => { if (!readOnly) { setVoidConfirm(true); setErrors([]) } }} disabled={readOnly || working} className="rounded-lg border border-red-500/60 px-4 py-2 text-sm text-red-200 hover:bg-red-500/10 disabled:opacity-50">Void check</button>}
            <button type="button" onClick={closeDialog} disabled={working} className="rounded-lg border border-slate-700 px-4 py-2 text-sm hover:border-slate-500 disabled:opacity-50">Close</button>
            <button ref={printButton} type="submit" disabled={readOnly || working || awaitingResult || !number || voided || voidConfirm || voidUncertain} className="inline-flex items-center gap-2 rounded-lg bg-cyan-600 px-4 py-2 text-sm font-semibold hover:bg-cyan-500 disabled:opacity-50"><Printer size={16}/>{printing ? 'Preparing…' : voided ? 'Voided check' : savedCheck ? `Print copy #${number}` : `Print check #${number || '…'}`}</button>
          </div>
        </form>
        <div data-manual-check-preview className="bg-slate-900 p-3 sm:p-5"><p className="mb-2 text-xs font-semibold text-slate-400">{draftPreview ? `Reserved check #${number || '…'} · preview only · printing creates one original and two non-negotiable copies` : `Check #${number} · 3 non-negotiable copies on one page`}</p>
          <div className="overflow-x-auto rounded-lg border border-slate-700 bg-slate-800 p-2"><div className="relative h-[279.4mm] w-[215.9mm] overflow-hidden bg-white">{check}{(voided || draftPreview) && [0, 1, 2].map(copy => <div key={copy} style={{ top:`${copy * 88.9}mm`, height:'88.9mm' }} className="pointer-events-none absolute inset-x-0 flex items-center justify-center" aria-label={voided ? 'VOID check preview' : 'Draft check preview'}><span className={`-rotate-12 border-8 px-10 py-2 text-8xl font-black tracking-widest ${voided ? 'border-red-700/70 text-red-700/70' : 'border-slate-500/30 text-slate-500/30'}`}>{voided ? 'VOID' : 'DRAFT'}</span></div>)}</div></div>
        </div>
      </div>
    </section>
  </div>
}
