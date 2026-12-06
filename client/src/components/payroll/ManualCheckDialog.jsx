import { cloneElement, useEffect, useRef, useState } from 'react'
import { createRoot } from 'react-dom/client'
import { flushSync } from 'react-dom'
import { Printer, X } from 'lucide-react'
import PayrollCheck from './PayrollCheck'
import micrFontUrl from '../../assets/fonts/MICRE13B.ttf'
import { getPayrollPaymentDate } from '../../utils/payrollYtd'
import { getManualCheckErrors, parseManualCheckAmount } from '../../utils/manualCheck'
import { supabase } from '../../lib/supabase'
import { createManualCheckRequest, issueManualCheck, loadManualChecks, manualCheckForm } from '../../utils/manualCheckPersistence'

const inputClass = 'mt-1 w-full rounded-lg border border-slate-700 bg-[#08101c] px-3 py-2 text-sm text-white outline-none focus:border-cyan-500 [color-scheme:dark]'

const emptyForm = () => ({ payee:'', payDate:getPayrollPaymentDate(new Date()), amount:'', memo:'' })

export default function ManualCheckDialog({ onClose, pendingRequest, onRequestState }) {
  const [form, setForm] = useState(() => pendingRequest?.payload ? {
    payee:pendingRequest.payload.p_payee,payDate:pendingRequest.payload.p_pay_date,
    amount:`${Math.floor(pendingRequest.payload.p_amount_cents/100)}.${String(pendingRequest.payload.p_amount_cents%100).padStart(2,'0')}`,memo:pendingRequest.payload.p_memo,
  } : emptyForm())
  const [savedCheck, setSavedCheck] = useState(pendingRequest?.saved || null)
  const [pending, setPending] = useState(Boolean(pendingRequest?.payload && !pendingRequest.saved))
  const [recentChecks, setRecentChecks] = useState([])
  const [historyError, setHistoryError] = useState('')
  const [errors, setErrors] = useState([])
  const [printing, setPrinting] = useState(false)
  const dialog = useRef(null)
  const payeeInput = useRef(null)
  const printButton = useRef(null)
  const restorePrintFocus = useRef(false)
  const busy = useRef(false)
  const request = useRef(pendingRequest || null)
  const amount = parseManualCheckAmount(form.amount)
  const update = (field, value) => { setForm(previous => ({...previous,[field]:value})); setErrors([]) }
  const check = <PayrollCheck manualFields={{payee:form.payee.trim(),memo:form.memo.trim(),amount}}
    checkNumber={savedCheck ? String(savedCheck.check_number) : ''} payDate={form.payDate} showEmployeeCopy={false} showEmployerCopy={false} />

  useEffect(() => {
    const previous = document.activeElement
    if (payeeInput.current?.matches(':disabled')) printButton.current?.focus()
    else payeeInput.current?.focus()
    return () => previous?.focus()
  }, [])

  useEffect(() => {
    let active = true
    loadManualChecks(supabase).then(rows=>{if(active)setRecentChecks(rows)})
      .catch(error=>{if(active)setHistoryError(`Saved checks could not be loaded. ${error.message}`)})
    return () => { active = false }
  }, [])

  useEffect(() => {
    if (!printing && restorePrintFocus.current) {
      restorePrintFocus.current = false
      printButton.current?.focus()
    }
  }, [printing])

  function closeDialog() {
    if (!pending || savedCheck) onRequestState(null)
    onClose()
  }

  function newCheck() {
    request.current = null; onRequestState(null)
    setSavedCheck(null); setPending(false); setForm(emptyForm()); setErrors([])
  }

  function openSavedCheck(id) {
    if (!id) { newCheck(); return }
    const row = recentChecks.find(check=>check.id===id)
    if (!row) return
    request.current = createManualCheckRequest(row)
    setSavedCheck(row); setPending(false); setForm(manualCheckForm(row)); setErrors([])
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
    if (busy.current) return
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
      const row = await issuance
      setSavedCheck(row); setPending(false); setForm(manualCheckForm(row))
      setRecentChecks(previous=>[row,...previous.filter(check=>check.id!==row.id)].sort((a,b)=>b.check_number-a.check_number).slice(0,20))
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
      <header className="flex items-center justify-between gap-3 border-b border-slate-800 px-4 py-3 sm:px-5">
        <div><h2 id="manual-check-title" className="text-lg font-bold">Blank check</h2><p className="text-xs text-slate-400">Enter the check details. The amount in words updates automatically.</p></div>
        <button type="button" aria-label="Close blank check" onClick={closeDialog} disabled={printing} className="rounded-lg p-2 text-slate-300 hover:bg-slate-800 disabled:opacity-50"><X size={20}/></button>
      </header>
      <div className="overflow-y-auto">
        <form onSubmit={printCheck} noValidate className="border-b border-slate-800 p-4 sm:p-5">
          <label className="mb-3 block text-xs text-slate-300">Saved manual checks
            <select aria-label="Saved manual checks" className={inputClass} value={savedCheck?.id || ''} disabled={printing || pending} onChange={event=>openSavedCheck(event.target.value)}>
              <option value="">New check</option>
              {recentChecks.map(row=><option key={row.id} value={row.id}>#{row.check_number} · {row.pay_date} · {row.payee} · ${(Number(row.amount_cents)/100).toFixed(2)}</option>)}
            </select>
          </label>
          {historyError && <p className="mb-3 text-xs text-amber-200">{historyError}</p>}
          <fieldset disabled={printing || pending || Boolean(savedCheck)}>
          <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
            <label className="text-xs text-slate-300 sm:col-span-2">Pay to<input ref={payeeInput} className={inputClass} value={form.payee} onChange={event=>update('payee',event.target.value)} maxLength={100} autoComplete="off" /></label>
            <label className="text-xs text-slate-300">Check number<input className={inputClass} value={savedCheck ? String(savedCheck.check_number) : ''} placeholder="Automatic" readOnly /></label>
            <label className="text-xs text-slate-300">Date<input className={inputClass} type="date" value={form.payDate} onChange={event=>update('payDate',event.target.value)} /></label>
            <label className="text-xs text-slate-300">Amount ($)<input className={inputClass} value={form.amount} onChange={event=>update('amount',event.target.value)} inputMode="decimal" placeholder="0.00" autoComplete="off" /></label>
            <label className="text-xs text-slate-300 sm:col-span-2 lg:col-span-3">Amount in words<input className={`${inputClass} text-cyan-100`} value={amount?.words || ''} readOnly tabIndex={-1} /></label>
            <label className="text-xs text-slate-300 sm:col-span-2 lg:col-span-4">Memo<input className={inputClass} value={form.memo} onChange={event=>update('memo',event.target.value)} maxLength={140} autoComplete="off" /></label>
          </div>
          </fieldset>
          <p className="mt-2 text-xs text-slate-400">{savedCheck ? `Saved check #${savedCheck.check_number}. Reprinting keeps this number and the original payment details.` : 'The check number is assigned automatically from the shared check sequence when you print.'}</p>
          {errors.length > 0 && <ul role="alert" className="mt-3 list-inside list-disc rounded-lg border border-amber-500/30 bg-amber-500/10 p-3 text-sm text-amber-200">{errors.map(message=><li key={message}>{message}</li>)}</ul>}
          <div className="mt-4 flex justify-end gap-2">
            <button type="button" onClick={newCheck} disabled={printing || pending} className="mr-auto rounded-lg border border-cyan-600 px-4 py-2 text-sm text-cyan-200 disabled:opacity-50">New check</button>
            <button type="button" onClick={closeDialog} disabled={printing} className="rounded-lg border border-slate-700 px-4 py-2 text-sm hover:border-slate-500 disabled:opacity-50">Close</button>
            <button ref={printButton} type="submit" disabled={printing} className="inline-flex items-center gap-2 rounded-lg bg-cyan-600 px-4 py-2 text-sm font-semibold hover:bg-cyan-500 disabled:opacity-50"><Printer size={16}/>{printing ? 'Preparing…' : savedCheck ? 'Print again' : pending ? 'Retry print' : 'Print check'}</button>
          </div>
        </form>
        <div className="bg-slate-900 p-3 sm:p-5"><p className="mb-2 text-xs font-semibold text-slate-400">Check preview</p>
          <div className="overflow-x-auto rounded-lg border border-slate-700 bg-slate-800 p-2">
            <div className="h-[88.9mm] w-[215.9mm] overflow-hidden bg-white">{check}</div>
          </div>
        </div>
      </div>
    </section>
  </div>
}
