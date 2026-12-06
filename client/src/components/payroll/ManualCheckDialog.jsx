import { cloneElement, useEffect, useRef, useState } from 'react'
import { createRoot } from 'react-dom/client'
import { flushSync } from 'react-dom'
import { Printer, X } from 'lucide-react'
import PayrollCheck from './PayrollCheck'
import ManualCheckHistory from './ManualCheckHistory'
import micrFontUrl from '../../assets/fonts/MICRE13B.ttf'
import { getPayrollPaymentDate } from '../../utils/payrollYtd'
import { getManualCheckErrors, parseManualCheckAmount } from '../../utils/manualCheck'
import { supabase } from '../../lib/supabase'
import { createManualCheckRequest, isManualCheckVoid, issueManualCheck, loadManualCheck, manualCheckForm, voidManualCheck } from '../../utils/manualCheckPersistence'

const inputClass = 'mt-1 w-full rounded-lg border border-slate-700 bg-[#08101c] px-3 py-2 text-sm text-white outline-none focus:border-cyan-500 [color-scheme:dark]'

const emptyForm = () => ({ payee:'', payDate:getPayrollPaymentDate(new Date()), amount:'', memo:'' })

export default function ManualCheckDialog({ onClose, pendingRequest, onRequestState }) {
  const [form, setForm] = useState(() => pendingRequest?.payload ? {
    payee:pendingRequest.payload.p_payee,payDate:pendingRequest.payload.p_pay_date,
    amount:`${Math.floor(pendingRequest.payload.p_amount_cents/100)}.${String(pendingRequest.payload.p_amount_cents%100).padStart(2,'0')}`,memo:pendingRequest.payload.p_memo,
  } : emptyForm())
  const [savedCheck, setSavedCheck] = useState(pendingRequest?.saved || null)
  const [pending, setPending] = useState(Boolean(pendingRequest?.payload && !pendingRequest.saved))
  const [historyVersion, setHistoryVersion] = useState(0)
  const [errors, setErrors] = useState([])
  const [printing, setPrinting] = useState(false)
  const [voidConfirm, setVoidConfirm] = useState(Boolean(pendingRequest?.voidPending))
  const [voidReason, setVoidReason] = useState(pendingRequest?.voidPending?.reason || '')
  const [voidUncertain, setVoidUncertain] = useState(Boolean(pendingRequest?.voidPending))
  const [voiding, setVoiding] = useState(false)
  const dialog = useRef(null)
  const payeeInput = useRef(null)
  const printButton = useRef(null)
  const restorePrintFocus = useRef(false)
  const busy = useRef(false)
  const request = useRef(pendingRequest || null)
  const amount = parseManualCheckAmount(form.amount)
  const voided = isManualCheckVoid(savedCheck)
  const voidRecord = Array.isArray(savedCheck?.void_record) ? savedCheck.void_record[0] : savedCheck?.void_record
  const working = printing || voiding
  const checkStatus = voided ? `VOID manual check #${savedCheck.check_number}`
    : voidUncertain ? `Void not confirmed for check #${savedCheck.check_number}`
    : savedCheck ? `Saved manual check #${savedCheck.check_number} — reprint`
    : pending ? 'Check creation not confirmed' : 'New manual check — not saved'
  const statusDescription = voided ? 'This check stays in history. Its number cannot be reused.'
    : voidUncertain ? 'Use Retry void to confirm the saved status before printing.'
    : savedCheck ? `All three copies use check #${savedCheck.check_number}. Reprinting keeps the same number and payment details. Cancelling the print dialog does not cancel this saved check.`
    : pending ? 'Use Retry print to recover the same check and number.'
    : 'No number has been issued. Create and print saves one new check and assigns its number to all three copies.'
  const unsaved = !savedCheck
  const update = (field, value) => { setForm(previous => ({...previous,[field]:value})); setErrors([]) }
  const check = <PayrollCheck manualFields={{payee:form.payee.trim(),memo:form.memo.trim(),amount}}
    checkNumber={savedCheck ? String(savedCheck.check_number) : ''} payDate={form.payDate} />

  useEffect(() => {
    const previous = document.activeElement
    if (payeeInput.current?.matches(':disabled')) {
      const target = printButton.current?.disabled ? dialog.current?.querySelector('button:enabled') : printButton.current
      target?.focus()
    }
    else payeeInput.current?.focus()
    return () => previous?.focus()
  }, [])

  useEffect(() => {
    if (!printing && restorePrintFocus.current) {
      restorePrintFocus.current = false
      printButton.current?.focus()
    }
  }, [printing])

  function closeDialog() {
    if ((!pending || savedCheck) && !voidUncertain) onRequestState(null)
    onClose()
  }

  function newCheck() {
    request.current = null; onRequestState(null)
    setSavedCheck(null); setPending(false); setForm(emptyForm()); setErrors([])
    setVoidConfirm(false); setVoidReason(''); setVoidUncertain(false)
  }

  function openSavedCheck(row) {
    if (!row) { newCheck(); return }
    request.current = createManualCheckRequest(row)
    setSavedCheck(row); setPending(false); setForm(manualCheckForm(row)); setErrors([])
    setVoidConfirm(false); setVoidReason(''); setVoidUncertain(false)
  }

  function rememberSavedCheck(row) {
    const currentRequest = request.current ||= createManualCheckRequest(row)
    currentRequest.saved = row
    setSavedCheck(row); setPending(false); setForm(manualCheckForm(row))
    onRequestState(currentRequest)
  }

  async function confirmVoid() {
    if (busy.current || !savedCheck || voided) return
    busy.current = true; setVoiding(true); setErrors([])
    const currentRequest = request.current ||= createManualCheckRequest(savedCheck)
    currentRequest.voidPending ||= { reason:voidReason.trim() }
    onRequestState(currentRequest)
    try {
      const event = await voidManualCheck(supabase, savedCheck.id, currentRequest.voidPending.reason)
      currentRequest.voidPending = null
      rememberSavedCheck({ ...savedCheck, void_record:event })
      setVoidConfirm(false); setVoidUncertain(false); setVoidReason('')
      setHistoryVersion(value => value + 1)
    } catch (error) {
      setVoidUncertain(true)
      setErrors([error.message || 'Unable to confirm the void.', 'Retry void to recover the same check status. Printing is unavailable until its status is confirmed.'])
    } finally { busy.current = false; setVoiding(false) }
  }

  function keyDown(event) {
    if (event.key === 'Escape' && !busy.current) { event.preventDefault(); closeDialog() }
    if (event.key !== 'Tab') return
    const controls = [...dialog.current.querySelectorAll('button:enabled, select:enabled, input:enabled:not([tabindex="-1"])')]
    const first = controls[0], last = controls.at(-1)
    if (event.shiftKey && document.activeElement === first) { event.preventDefault(); last?.focus() }
    else if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first?.focus() }
  }

  async function printCheck(event) {
    event.preventDefault()
    if (busy.current || voided || voidUncertain || voidConfirm) return
    const issues = getManualCheckErrors(form)
    if (issues.length) { setErrors(issues); return }
    const target = window.open('', '_blank')
    if (!target) { setErrors(['Allow pop-ups to open the check for printing.']); return }
    busy.current = true; restorePrintFocus.current = true; setPrinting(true); setErrors([])
    let root
    let closedPoll, preparationTimeout
    const preparationController = new AbortController()
    try {
      target.document.open()
      target.document.write('<!doctype html><html><head><meta charset="utf-8"><title>Manual check</title><style>@page{size:215.9mm 279.4mm;margin:0}html,body{margin:0;padding:0;background:white;color:black}#manual-check-print{width:215.9mm;margin:0;padding:0}</style></head><body><div id="manual-check-print"></div></body></html>')
      target.document.close()
      const base = target.document.createElement('base')
      base.href = document.baseURI
      target.document.head.prepend(base)
      root = createRoot(target.document.getElementById('manual-check-print'))
      flushSync(() => root.render(<p>Preparing check…</p>))
      target.addEventListener('pagehide', () => root.unmount(), {once:true})
      target.focus()
      // Load the bundled banking font before adding the check to the popup.
      // This avoids a relative CSS font load in an about:blank document.
      const prepared = (async () => {
        const response = await fetch(micrFontUrl,{signal:preparationController.signal})
        if (!response.ok) throw Error('Unable to load the check font. Try Print check again.')
        const font = await new FontFace('MICR E13B',await response.arrayBuffer(),{weight:'400'}).load()
        return font
      })()
      const closed = new Promise(resolve => { closedPoll = setInterval(()=>{ if(target.closed) resolve('closed') },100) })
      const timeout = new Promise((_,reject)=>{ preparationTimeout = setTimeout(()=>reject(Error('The check took too long to prepare. Try Print check again.')),20000) })
      const outcome = await Promise.race([prepared,closed,timeout])
      clearInterval(closedPoll); clearTimeout(preparationTimeout)
      if (outcome === 'closed' || target.closed) return
      // After the request starts, await its outcome even if the popup closes.
      // An uncertain response keeps this exact request available for retry.
      const currentRequest = request.current ||= createManualCheckRequest()
      if (!currentRequest.saved) setPending(true)
      const issuance = issueManualCheck(supabase,currentRequest,form)
      onRequestState(currentRequest)
      const issued = await issuance
      rememberSavedCheck(issued)
      // Re-read the status even for a cached reprint. Another administrator may
      // have voided the check since this dialog or history page was opened.
      const row = await loadManualCheck(supabase, issued.id)
      rememberSavedCheck(row)
      setHistoryVersion(value => value + 1)
      if (isManualCheckVoid(row)) {
        setErrors([`Check #${row.check_number} is VOID and cannot be printed as an active check.`])
        if (!target.closed) { root.unmount(); target.close() }
        return
      }
      if (!target.closed) {
        const snapshot = manualCheckForm(row)
        target.document.fonts.add(outcome)
        flushSync(() => root.render(cloneElement(check,{preloadedMicrFont:true,checkNumber:String(row.check_number),payDate:row.pay_date,
          manualFields:{payee:snapshot.payee,memo:snapshot.memo,amount:parseManualCheckAmount(snapshot.amount)}})))
        target.print()
      }
    } catch (error) {
      const uncertain = request.current?.payload && !request.current.saved
      setErrors([error.message || 'Unable to prepare the check for printing. Try again.',...(uncertain ? ['Retry print to recover the same check number.'] : [])])
      if (!target.closed) {
        root?.unmount(); target.close()
      }
    } finally { preparationController.abort(); clearInterval(closedPoll); clearTimeout(preparationTimeout); busy.current = false; setPrinting(false) }
  }

  return <div className="fixed inset-0 z-[1100] flex items-center justify-center bg-black/75 p-2 sm:p-4" onKeyDown={keyDown}>
    <section ref={dialog} role="dialog" aria-modal="true" aria-labelledby="manual-check-title" className="flex max-h-[96vh] w-full max-w-6xl flex-col overflow-hidden rounded-2xl border border-slate-700 bg-[#07111f] text-white shadow-2xl">
      <header className="flex shrink-0 items-start justify-between gap-3 border-b border-slate-800 px-4 py-3 sm:px-5">
        <div className="min-w-0"><h2 id="manual-check-title" className="text-lg font-bold">Blank check</h2>
          <div aria-label="Manual check status" aria-live="polite" className="mt-1">
            <p className={`text-sm font-semibold ${voided ? 'text-red-200' : unsaved ? 'text-amber-200' : 'text-cyan-200'}`}>{checkStatus}</p>
            <p className="mt-1 text-xs text-slate-300">{statusDescription}</p>
          </div>
        </div>
        <button type="button" aria-label="Close blank check" onClick={closeDialog} disabled={working} className="rounded-lg p-2 text-slate-300 hover:bg-slate-800 disabled:opacity-50"><X size={20}/></button>
      </header>
      <div className="overflow-y-auto">
        <ManualCheckHistory savedCheck={savedCheck} onSelect={openSavedCheck} disabled={working || pending || voidConfirm || voidUncertain} refreshKey={historyVersion} />
        {voidConfirm && <div className="border-b border-amber-500/30 bg-amber-500/5 p-4 sm:p-5" aria-label="Confirm manual check void">
          <p className="text-sm font-semibold text-amber-200">Void check #{savedCheck?.check_number}?</p>
          <p className="mt-1 text-xs text-slate-300">The check and its number stay in history. It cannot be reactivated or printed as an active check. This marks the check VOID in Farmplast and does not contact the bank.</p>
          <label className="mt-3 block text-xs text-slate-300">Void reason (optional)<input className={inputClass} value={voidReason} maxLength={140} disabled={voiding || voidUncertain} onChange={event => setVoidReason(event.target.value)} autoComplete="off" /></label>
          <div className="mt-3 flex flex-wrap justify-end gap-2">
            <button type="button" disabled={voiding || voidUncertain} onClick={() => { setVoidConfirm(false); setVoidReason(''); setErrors([]) }} className="rounded-lg border border-slate-600 px-4 py-2 text-sm disabled:opacity-50">Cancel void</button>
            <button type="button" disabled={voiding} onClick={confirmVoid} className="rounded-lg bg-red-700 px-4 py-2 text-sm font-semibold hover:bg-red-600 disabled:opacity-50">{voiding ? 'Voiding…' : voidUncertain ? 'Retry void' : 'Confirm void'}</button>
          </div>
        </div>}
        <form onSubmit={printCheck} noValidate className="border-b border-slate-800 p-4 sm:p-5">
          {voided && <div className="mb-3 rounded-lg border border-red-500/40 bg-red-500/10 p-3 text-sm text-red-200">
            <p className="font-bold">VOID — check #{savedCheck.check_number}</p>
            <p className="mt-1 text-xs">Voided {new Date(voidRecord.voided_at).toLocaleString('en-US', { timeZone:'America/New_York' })} (New York). The original check number stays in history.</p>
            {voidRecord.reason && <p className="mt-1 text-xs">Reason: {voidRecord.reason}</p>}
          </div>}
          <fieldset disabled={working || pending || Boolean(savedCheck)}>
          <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
            <label className="text-xs text-slate-300 sm:col-span-2">Pay to<input ref={payeeInput} className={inputClass} value={form.payee} onChange={event=>update('payee',event.target.value)} maxLength={100} autoComplete="off" /></label>
            <label className="text-xs text-slate-300">Check number<input className={inputClass} value={savedCheck ? String(savedCheck.check_number) : ''} placeholder="Assigned on creation" readOnly /></label>
            <label className="text-xs text-slate-300">Date<input className={inputClass} type="date" value={form.payDate} onChange={event=>update('payDate',event.target.value)} /></label>
            <label className="text-xs text-slate-300">Amount ($)<input className={inputClass} value={form.amount} onChange={event=>update('amount',event.target.value)} inputMode="decimal" placeholder="0.00" autoComplete="off" /></label>
            <label className="text-xs text-slate-300 sm:col-span-2 lg:col-span-3">Amount in words<input className={`${inputClass} text-cyan-100`} value={amount?.words || ''} readOnly tabIndex={-1} /></label>
            <label className="text-xs text-slate-300 sm:col-span-2 lg:col-span-4">Memo<input className={inputClass} value={form.memo} onChange={event=>update('memo',event.target.value)} maxLength={140} autoComplete="off" /></label>
          </div>
          </fieldset>
          <p className="mt-2 text-xs text-slate-400">{voided ? 'This check is VOID. Its number will never be reused.' : savedCheck ? `Saved check #${savedCheck.check_number}. Reprinting keeps the original details. Use Void check if it was created by mistake.` : pending ? 'Creation is not confirmed. Retry print recovers the same check and number. Closing this window does not cancel an already saved check.' : 'Create and print assigns a number from the same sequence as payroll checks. Closing an unused draft does not issue a check.'}</p>
          {errors.length > 0 && <ul role="alert" className="mt-3 list-inside list-disc rounded-lg border border-amber-500/30 bg-amber-500/10 p-3 text-sm text-amber-200">{errors.map(message=><li key={message}>{message}</li>)}</ul>}
          <div className="mt-4 flex flex-wrap justify-end gap-2">
            <button type="button" onClick={newCheck} title="Start an empty draft without creating a check or assigning a number" disabled={working || pending || voidConfirm || voidUncertain} className="mr-auto rounded-lg border border-cyan-600 px-4 py-2 text-sm text-cyan-200 disabled:opacity-50">New check</button>
            {savedCheck && !voided && !voidConfirm && <button type="button" onClick={() => { setVoidConfirm(true); setErrors([]) }} disabled={working || pending} className="rounded-lg border border-red-500/60 px-4 py-2 text-sm text-red-200 hover:bg-red-500/10 disabled:opacity-50">Void check</button>}
            <button type="button" onClick={closeDialog} disabled={working} className="rounded-lg border border-slate-700 px-4 py-2 text-sm hover:border-slate-500 disabled:opacity-50">Close</button>
            <button ref={printButton} type="submit" disabled={working || voided || voidConfirm || voidUncertain} className="inline-flex items-center gap-2 rounded-lg bg-cyan-600 px-4 py-2 text-sm font-semibold hover:bg-cyan-500 disabled:opacity-50"><Printer size={16}/>{printing ? 'Preparing…' : voided ? 'Voided check' : savedCheck ? `Reprint check #${savedCheck.check_number}` : pending ? 'Retry print' : 'Create and print'}</button>
          </div>
        </form>
        <div className="bg-slate-900 p-3 sm:p-5"><p className="mb-2 text-xs font-semibold text-slate-400">{unsaved ? pending ? 'Creation status not confirmed · use Retry print to recover the same check · 3 copies on one page' : 'Draft preview · no check number issued · 3 copies on one page' : `Check #${savedCheck.check_number} · 3 identical copies on one page`}</p>
          <div className="overflow-x-auto rounded-lg border border-slate-700 bg-slate-800 p-2">
            <div className="relative h-[279.4mm] w-[215.9mm] overflow-hidden bg-white">{check}{(voided || unsaved) && [0,1,2].map(copy => <div key={copy} style={{top:`${copy * 88.9}mm`,height:'88.9mm'}} className="pointer-events-none absolute inset-x-0 flex items-center justify-center" aria-label={voided ? 'VOID check preview' : 'Draft check preview'}><span className={`-rotate-12 border-8 px-10 py-2 text-8xl font-black tracking-widest ${voided ? 'border-red-700/70 text-red-700/70' : 'border-slate-500/30 text-slate-500/30'}`}>{voided ? 'VOID' : 'DRAFT'}</span></div>)}</div>
          </div>
        </div>
      </div>
    </section>
  </div>
}
