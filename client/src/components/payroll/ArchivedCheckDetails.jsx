import React, { useEffect, useRef, useState } from 'react'
import '../employeeResponsive.css'
import { createRoot } from 'react-dom/client'
import { flushSync } from 'react-dom'
import { Printer, X } from 'lucide-react'
import { supabase } from '../../lib/supabase'
import { getPayrollReserveReadOnly, usePayrollReserveReadOnly } from '../../context/usePayrollReserveReadOnly'
import { archivedCheckView } from '../../utils/archivedCheckDetails'
import { loadPrintedCheckDetails } from '../../utils/printedCheckArchive'
import { loadArchivedPayrollRestoration } from '../../utils/restoreArchivedPayroll'
import { loadManualCheck, isManualCheckVoid } from '../../utils/manualCheckPersistence'
import PayrollCheck from './PayrollCheck'
import CompanyPayrollCheck from './CompanyPayrollCheck'
import micrFontUrl from '../../assets/fonts/MICRE13B.ttf'
import './PayrollCheck.css'

const money = value => Number(value).toLocaleString('en-US', {style:'currency', currency:'USD'})

export function ArchivedCheckPreview({ view, preloadedMicrFont = false }) {
  const label = view.voided ? 'VOID' : view.pending ? 'PRINT RESULT PENDING' : view.draft ? 'DRAFT' : ''
  if (!view.payDate) return <p className="p-6 text-slate-200">The original check date is unavailable. Saved amounts are shown above.</p>
  return <div className="archived-check-preview" style={{position:'relative', width:'215.9mm', height:'279.4mm', background:'white', color:'black', overflow:'hidden'}}>
    {view.grouped
      ? <CompanyPayrollCheck {...view.bankProps} printMode="copy" preloadedMicrFont={preloadedMicrFont}/>
      : <PayrollCheck {...view.bankProps} printMode="copy" archiveLayout={view.archiveLayout} preloadedMicrFont={preloadedMicrFont}/>}
    {label && (view.kind === 'manual' ? [0, 1, 2] : [0]).map(copy => <div key={copy} aria-label={`${label} check preview`} style={{position:'absolute', top:`${copy * 88.9}mm`, left:0, right:0, height:view.kind === 'manual' ? '88.9mm' : '279.4mm', display:'flex', alignItems:'center', justifyContent:'center', pointerEvents:'none'}}>
      <span style={{transform:'rotate(-18deg)', border:`6px solid ${view.voided ? '#b91c1c' : '#64748b'}`, color:view.voided ? '#b91c1c' : '#64748b', opacity:0.65, fontSize:view.pending ? '35px' : '70px', fontWeight:900, padding:'8px 22px', letterSpacing:'3px'}}>{label}</span>
    </div>)}
  </div>
}

async function printFont(target, signal) {
  const response = await fetch(micrFontUrl, {signal})
  if (!response.ok) throw Error('Unable to load the check font. Try printing again.')
  const font = await new FontFace('MICR E13B', await response.arrayBuffer(), {weight:'400'}).load()
  if (!target.closed) target.document.fonts.add(font)
}

export default function ArchivedCheckDetails({ check, onClose, client = supabase }) {
  const readOnly = usePayrollReserveReadOnly()
  const [view, setView] = useState(null)
  const [error, setError] = useState('')
  const [loading, setLoading] = useState(true)
  const [printing, setPrinting] = useState(false)
  const [revision, setRevision] = useState(0)
  const dialog = useRef(null)
  const printBusy = useRef(false)
  const archiveId = check?.archive_id
  useEffect(() => {
    const controller = new AbortController()
    let active = true
    setLoading(true); setError(''); setView(null)
    loadPrintedCheckDetails(client, archiveId, {signal:controller.signal}).then(async detail => {
      if (detail.row.kind === 'payroll' && detail.check && !detail.reservation?.payload?.display?.row) {
        try { detail.restoration = await loadArchivedPayrollRestoration(client, detail.check.id, {signal:controller.signal}) }
        catch {
          if (controller.signal.aborted) return
          detail.restorationError = 'Historical details could not be loaded. Stored check amounts are shown.'
        }
      }
      if (active) setView(archivedCheckView(detail))
    }).catch(failure => { if (active) setError(failure.message || 'Unable to open this archived check.') })
      .finally(() => { if (active) setLoading(false) })
    return () => { active = false; controller.abort() }
  }, [client, archiveId, revision])
  useEffect(() => {
    const previous = document.activeElement
    dialog.current?.querySelector('button')?.focus()
    return () => previous?.isConnected && previous.focus?.()
  }, [])

  function keyDown(event) {
    if (event.key === 'Escape' && !printing) { event.preventDefault(); onClose(); return }
    if (event.key !== 'Tab') return
    const nodes = [...dialog.current.querySelectorAll('button:not([disabled]),a[href],input:not([disabled]),[tabindex="0"]')]
    const first = nodes[0], last = nodes.at(-1)
    if (event.shiftKey && document.activeElement === first) { event.preventDefault(); last?.focus() }
    else if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first?.focus() }
  }

  async function reprint() {
    if (readOnly || getPayrollReserveReadOnly() || printBusy.current || !view?.canPrint) return
    const target = window.open('', '_blank')
    if (!target) { setError('Allow pop-ups to reprint the check.'); return }
    printBusy.current = true; setPrinting(true); setError('')
    const controller = new AbortController()
    let root, timeout, closedPoll
    try {
      target.document.open()
      target.document.write('<!doctype html><html><head><meta charset="utf-8"><title>Saved check</title><style>@page{size:215.9mm 279.4mm;margin:0}html,body{margin:0;padding:0;background:white;color:black}</style></head><body><div id="archived-check-print">Preparing check...</div></body></html>')
      target.document.close()
      const base = target.document.createElement('base'); base.href = document.baseURI; target.document.head.prepend(base)
      root = createRoot(target.document.getElementById('archived-check-print'))
      const prepared = (async () => {
        await printFont(target, controller.signal)
        const detail = await loadPrintedCheckDetails(client, archiveId, {signal:controller.signal})
        // Retain the existing manual-check read and its independent VOID guard.
        if (detail.row.kind === 'manual') {
          detail.check = await loadManualCheck(client, detail.row.check_id, {signal:controller.signal})
          if (isManualCheckVoid(detail.check)) {
            detail.row = { ...detail.row, status:'void', can_confirm:false }
            setView(archivedCheckView(detail))
            throw Error('This check is voided and cannot be reprinted.')
          }
        }
        return archivedCheckView(detail)
      })()
      const limit = new Promise((_, reject) => { timeout = setTimeout(() => reject(Error('The check took too long to prepare. Try again.')), 20000) })
      const closed = new Promise((_, reject) => { closedPoll = setInterval(() => { if (target.closed) reject(Error('The print window was closed.')) }, 100) })
      const fresh = await Promise.race([prepared, limit, closed])
      setView(fresh)
      if (getPayrollReserveReadOnly()) throw Error('Payroll reserve is read only. Printing is unavailable until activation.')
      if (!fresh.canPrint || fresh.checkNumber !== view.checkNumber || fresh.amount !== view.amount || fresh.payDate !== view.payDate) throw Error('The check status changed. Review its current details before reprinting.')
      if (target.closed) return
      flushSync(() => root.render(<ArchivedCheckPreview view={fresh} preloadedMicrFont/>))
      if (getPayrollReserveReadOnly()) throw Error('Payroll reserve is read only. Printing is unavailable until activation.')
      target.focus(); target.print()
    } catch (failure) {
      setError(failure.message || 'Unable to reprint the check.')
      if (!target.closed) { root?.unmount(); target.close() }
    } finally {
      controller.abort(); clearTimeout(timeout); clearInterval(closedPoll)
      printBusy.current = false; setPrinting(false)
    }
  }

  return <div data-archived-check-dialog className="payroll-dialog-overlay fixed inset-0 z-[1200] flex items-center justify-center bg-black/80 p-2 sm:p-4" onKeyDown={keyDown}>
    <style>{'@media print{[data-archived-check-dialog]{display:none!important}}'}</style>
    <section ref={dialog} role="dialog" aria-modal="true" aria-labelledby="archived-check-title" className="payroll-dialog-frame flex max-h-[96vh] w-full max-w-6xl flex-col overflow-hidden rounded-2xl border border-slate-700 bg-[#07111f] text-white shadow-2xl">
      <header className="flex shrink-0 flex-wrap items-center justify-between gap-3 border-b border-slate-800 px-4 py-4">
        <div><h2 id="archived-check-title" className="text-lg font-bold">Check #{view?.checkNumber || check?.check_number}</h2>
          <p className="mt-1 text-xs text-slate-300">{view ? `${view.kind === 'manual' ? 'Manual check' : 'Payroll check'} · ${view.voided ? 'Voided' : ({printing:'Needs confirmation',printed:'Saved',void:'Voided',draft:'Draft',reprint:'Reprint'})[view.row.status] || view.row.status}` : 'Loading check details...'}</p>
        </div>
        <div className="flex gap-2">
          {view?.canPrint && <button type="button" disabled={readOnly || printing || loading} onClick={reprint} className="inline-flex items-center gap-2 rounded-lg bg-cyan-600 px-4 py-2 text-sm font-semibold disabled:opacity-50"><Printer size={16}/>{printing ? 'Preparing...' : 'Print copy'}</button>}
          <button type="button" aria-label="Close check" disabled={printing} onClick={onClose} className="rounded-lg border border-slate-600 px-3 py-2 text-sm disabled:opacity-50"><X size={18}/></button>
        </div>
      </header>
      <div className="payroll-dialog-body overflow-y-auto">
        {error && <p role="alert" className="border-b border-red-600/40 bg-red-950/30 px-4 py-3 text-sm text-red-200">{error}</p>}
        {loading && <p role="status" className="p-6 text-sm text-slate-300">Loading saved details...</p>}
        {!loading && !view && <button type="button" onClick={() => setRevision(value => value + 1)} className="m-4 rounded border border-slate-500 px-4 py-2 text-sm">Reload check</button>}
        {view && <>
          <p className="border-b border-slate-700 px-4 py-3 text-xs text-slate-300">Archive prints are non-negotiable copies. The original number, date and saved amounts are preserved.</p>
          <dl className="grid grid-cols-2 gap-3 border-b border-slate-700 px-4 py-4 text-sm sm:grid-cols-4">
            <div><dt className="text-xs text-slate-400">Payee</dt><dd className="mt-1 font-semibold">{view.payee}</dd></div>
            <div><dt className="text-xs text-slate-400">Check date</dt><dd className="mt-1">{view.payDate || 'Unavailable'}</dd></div>
            <div><dt className="text-xs text-slate-400">Amount</dt><dd className="mt-1 font-semibold">{money(view.amount)}</dd></div>
            <div><dt className="text-xs text-slate-400">Check number</dt><dd className="mt-1 font-semibold">{view.checkNumber}</dd></div>
          </dl>
          {view.pending && <p className="border-b border-amber-600/40 bg-amber-950/30 px-4 py-3 text-sm text-amber-100">The print result needs confirmation. Return to the check list to confirm printing and save the check. Its number and details stay reserved until confirmation.</p>}
          {view.voided && <p role="status" className="border-b border-red-600/40 bg-red-950/30 px-4 py-3 text-sm text-red-200">This check is voided. Its number stays in history and will not be reused.</p>}
          {view.kind === 'payroll' && !view.frozen && <div aria-label="Restored check details" className="border-b border-slate-700 px-4 py-3 text-xs text-slate-300">
            <p className="font-semibold">Restored view — original check amounts are preserved.</p>
            <p className="mt-1">Time report: {({snapshot:'saved snapshot',reconstructed:'reconstructed from saved time entries',unavailable:'historical details unavailable'})[view.restorationSections?.time?.source] || 'unavailable'}.</p>
            <p>Taxes: {view.restorationSections?.taxes?.source === 'snapshot' ? 'saved itemized snapshot' : 'recorded total only; the original itemized breakdown is unavailable'}.</p>
            <p>YTD: {view.restorationSections?.ytd?.source === 'ledger-reconstruction' ? 'reconstructed from saved payment history' : 'historical totals unavailable'}.</p>
            {view.restoration?.warnings?.map(warning => <p key={warning} className="mt-1 text-amber-200">{warning}</p>)}
            {view.detail.restorationError && <p className="mt-1 text-amber-200">{view.detail.restorationError}</p>}
          </div>}
          <p className="employee-scroll-hint">Swipe the check preview sideways to see the full page.</p>
          <div role="region" aria-label="Saved check preview" tabIndex={0} className="employee-scroll-region overflow-x-auto bg-slate-800 p-2 sm:p-4"><div className="mx-auto w-fit"><ArchivedCheckPreview view={view}/></div></div>
        </>}
      </div>
    </section>
  </div>
}
