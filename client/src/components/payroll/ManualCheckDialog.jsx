import { cloneElement, useEffect, useRef, useState } from 'react'
import { createRoot } from 'react-dom/client'
import { flushSync } from 'react-dom'
import { Printer, X } from 'lucide-react'
import PayrollCheck from './PayrollCheck'
import micrFontUrl from '../../assets/fonts/MICRE13B.ttf'
import { getPayrollPaymentDate } from '../../utils/payrollYtd'
import { getManualCheckErrors, parseManualCheckAmount } from '../../utils/manualCheck'

const inputClass = 'mt-1 w-full rounded-lg border border-slate-700 bg-[#08101c] px-3 py-2 text-sm text-white outline-none focus:border-cyan-500 [color-scheme:dark]'

export default function ManualCheckDialog({ onClose }) {
  const [form, setForm] = useState(() => ({ payee:'', checkNumber:'', payDate:getPayrollPaymentDate(new Date()), amount:'', memo:'' }))
  const [errors, setErrors] = useState([])
  const [printing, setPrinting] = useState(false)
  const dialog = useRef(null)
  const payeeInput = useRef(null)
  const printButton = useRef(null)
  const restorePrintFocus = useRef(false)
  const busy = useRef(false)
  const amount = parseManualCheckAmount(form.amount)
  const update = (field, value) => { setForm(previous => ({...previous,[field]:value})); setErrors([]) }
  const check = <PayrollCheck manualFields={{payee:form.payee.trim(),memo:form.memo.trim(),amount}}
    checkNumber={form.checkNumber.trim()} payDate={form.payDate} showEmployeeCopy={false} showEmployerCopy={false} />

  useEffect(() => {
    const previous = document.activeElement
    payeeInput.current?.focus()
    return () => previous?.focus()
  }, [])

  useEffect(() => {
    if (!printing && restorePrintFocus.current) {
      restorePrintFocus.current = false
      printButton.current?.focus()
    }
  }, [printing])

  function keyDown(event) {
    if (event.key === 'Escape' && !busy.current) { event.preventDefault(); onClose() }
    if (event.key !== 'Tab') return
    const controls = [...dialog.current.querySelectorAll('button:enabled, input:enabled:not([tabindex="-1"])')]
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
        if (target.closed) return 'closed'
        target.document.fonts.add(font)
        flushSync(() => root.render(cloneElement(check,{preloadedMicrFont:true})))
        return 'prepared'
      })()
      const closed = new Promise(resolve => { closedPoll = setInterval(()=>{ if(target.closed) resolve('closed') },100) })
      const timeout = new Promise((_,reject)=>{ preparationTimeout = setTimeout(()=>reject(Error('The check took too long to prepare. Try Print check again.')),20000) })
      const outcome = await Promise.race([prepared,closed,timeout])
      if (outcome === 'prepared' && !target.closed) target.print()
    } catch (error) {
      if (!target.closed) {
        setErrors([error.message || 'Unable to prepare the check for printing. Try again.'])
        root?.unmount(); target.close()
      }
    } finally { preparationController.abort(); clearInterval(closedPoll); clearTimeout(preparationTimeout); busy.current = false; setPrinting(false) }
  }

  return <div className="fixed inset-0 z-[1100] flex items-center justify-center bg-black/75 p-2 sm:p-4" onKeyDown={keyDown}>
    <section ref={dialog} role="dialog" aria-modal="true" aria-labelledby="manual-check-title" className="flex max-h-[96vh] w-full max-w-6xl flex-col overflow-hidden rounded-2xl border border-slate-700 bg-[#07111f] text-white shadow-2xl">
      <header className="flex items-center justify-between gap-3 border-b border-slate-800 px-4 py-3 sm:px-5">
        <div><h2 id="manual-check-title" className="text-lg font-bold">Blank check</h2><p className="text-xs text-slate-400">Enter the check details. The amount in words updates automatically.</p></div>
        <button type="button" aria-label="Close blank check" onClick={onClose} disabled={printing} className="rounded-lg p-2 text-slate-300 hover:bg-slate-800 disabled:opacity-50"><X size={20}/></button>
      </header>
      <div className="overflow-y-auto">
        <form onSubmit={printCheck} noValidate className="border-b border-slate-800 p-4 sm:p-5">
          <fieldset disabled={printing}>
          <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
            <label className="text-xs text-slate-300 sm:col-span-2">Pay to<input ref={payeeInput} className={inputClass} value={form.payee} onChange={event=>update('payee',event.target.value)} maxLength={100} autoComplete="off" /></label>
            <label className="text-xs text-slate-300">Check number<input className={inputClass} value={form.checkNumber} onChange={event=>update('checkNumber',event.target.value)} inputMode="numeric" maxLength={12} autoComplete="off" /></label>
            <label className="text-xs text-slate-300">Date<input className={inputClass} type="date" value={form.payDate} onChange={event=>update('payDate',event.target.value)} /></label>
            <label className="text-xs text-slate-300">Amount ($)<input className={inputClass} value={form.amount} onChange={event=>update('amount',event.target.value)} inputMode="decimal" placeholder="0.00" autoComplete="off" /></label>
            <label className="text-xs text-slate-300 sm:col-span-2 lg:col-span-3">Amount in words<input className={`${inputClass} text-cyan-100`} value={amount?.words || ''} readOnly tabIndex={-1} /></label>
            <label className="text-xs text-slate-300 sm:col-span-2 lg:col-span-4">Memo<input className={inputClass} value={form.memo} onChange={event=>update('memo',event.target.value)} maxLength={140} autoComplete="off" /></label>
          </div>
          {errors.length > 0 && <ul role="alert" className="mt-3 list-inside list-disc rounded-lg border border-amber-500/30 bg-amber-500/10 p-3 text-sm text-amber-200">{errors.map(message=><li key={message}>{message}</li>)}</ul>}
          <div className="mt-4 flex justify-end gap-2">
            <button type="button" onClick={onClose} disabled={printing} className="rounded-lg border border-slate-700 px-4 py-2 text-sm hover:border-slate-500 disabled:opacity-50">Close</button>
            <button ref={printButton} type="submit" disabled={printing} className="inline-flex items-center gap-2 rounded-lg bg-cyan-600 px-4 py-2 text-sm font-semibold hover:bg-cyan-500 disabled:opacity-50"><Printer size={16}/>{printing ? 'Preparing…' : 'Print check'}</button>
          </div>
          </fieldset>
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
