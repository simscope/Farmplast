import { useEffect, useRef, useState } from 'react'
import '../employeeResponsive.css'
import { Check, Eye, RefreshCw, Search, X } from 'lucide-react'
import { supabase } from '../../lib/supabase'
import { confirmArchivedCheckPrinted, loadPrintedChecks, recoverArchivedCheckPrint } from '../../utils/printedCheckArchive'
import { getPayrollReserveReadOnly, usePayrollReserveReadOnly } from '../../context/usePayrollReserveReadOnly'

const pageSize = 25
const controlClass = 'w-full rounded-lg border border-slate-700 bg-[#08101c] px-3 py-2 text-sm text-white outline-none focus:border-cyan-500 [color-scheme:dark] disabled:opacity-50'
const buttonClass = 'rounded-lg border border-slate-700 px-3 py-2 text-xs text-slate-200 hover:border-slate-500 disabled:opacity-50'
const statusLabels = { printing:'Needs confirmation', printed:'Saved', draft:'Legacy draft', void:'VOID', reprint:'Reprint' }
const statusClass = { printing:'border-amber-500/40 bg-amber-500/10 text-amber-200', printed:'border-emerald-500/30 bg-emerald-500/10 text-emerald-200',
  draft:'border-slate-600 bg-slate-800 text-slate-300', void:'border-red-500/40 bg-red-500/10 text-red-200', reprint:'border-cyan-500/30 bg-cyan-500/10 text-cyan-200' }
const dateLabel = value => value ? `${value.slice(5, 7)}/${value.slice(8, 10)}/${value.slice(0, 4)}` : '—'
const money = new Intl.NumberFormat('en-US', { style:'currency', currency:'USD' })

export default function PrintedChecksDialog({ onClose, onOpenCheck, onSaved, refreshKey = 0, active = true, client = supabase }) {
  const readOnly = usePayrollReserveReadOnly()
  const [search, setSearch] = useState('')
  const [query, setQuery] = useState({ search:'', status:'all', page:0 })
  const [refresh, setRefresh] = useState(0)
  const [history, setHistory] = useState({ key:null, rows:[], count:0, error:'' })
  const [saving, setSaving] = useState(null)
  const [opening, setOpening] = useState(null)
  const [actionError, setActionError] = useState('')
  const [notice, setNotice] = useState('')
  const dialog = useRef(null), searchInput = useRef(null), busy = useRef(false), requests = useRef(new Map())
  const { search:searchTerm, status, page } = query
  const key = JSON.stringify([searchTerm, status, page, refresh, refreshKey])
  const loading = history.key !== key || search.trim() !== searchTerm
  const rows = history.key === key ? history.rows : []
  const count = history.key === key ? history.count : 0
  const error = history.key === key ? history.error : ''
  const working = Boolean(saving || opening)


  useEffect(() => {
    const previous = document.activeElement
    return () => previous?.focus()
  }, [])
  useEffect(() => { if (active) searchInput.current?.focus() }, [active])
  useEffect(() => {
    const timer = setTimeout(() => setQuery(previous => previous.search === search.trim() ? previous : { ...previous, search:search.trim(), page:0 }), 250)
    return () => clearTimeout(timer)
  }, [search])
  useEffect(() => {
    const controller = new AbortController()
    let active = true
    loadPrintedChecks(client, { search:searchTerm, status, page, pageSize, signal:controller.signal }).then(result => {
      if (!active) return
      if (page > 0 && page * pageSize >= result.count) {
        setQuery(previous => ({ ...previous, page:Math.max(0, Math.ceil(result.count / pageSize) - 1) }))
      }
      setHistory({ key, ...result, error:'' })
    }).catch(failure => {
      if (active) setHistory({ key, rows:[], count:0, error:failure.message || 'Please try again.' })
    })
    return () => { active = false; controller.abort() }
  }, [client, key, searchTerm, status, page])

  async function confirmPrinted(row) {
    if (readOnly || getPayrollReserveReadOnly() || busy.current || !row.can_confirm) return
    busy.current = true; setSaving(row.archive_id); setActionError(''); setNotice('')
    try {
      const previous = requests.current.get(row.request_id)
      const { request } = await recoverArchivedCheckPrint(client, row, previous)
      requests.current.set(row.request_id, request)
      if (getPayrollReserveReadOnly()) return
      const receipt = await confirmArchivedCheckPrinted(client, request)
      setNotice(`Check #${receipt.check.check_number} saved.`)
      setRefresh(value => value + 1)
      // Updating dashboard totals is separate from the completed financial
      // transaction. A background refresh must never repeat that transaction.
      if (onSaved) {
        Promise.resolve().then(() => onSaved(receipt)).catch(() => {
          setNotice(previous => previous === `Check #${receipt.check.check_number} saved.`
            ? `Check #${receipt.check.check_number} saved. Reload the page to refresh its totals.` : previous)
        })
      }
    } catch (failure) {
      setActionError(`${failure.message || 'Unable to confirm printing.'} Retry confirming this same check to keep its original number.`)
    } finally { busy.current = false; setSaving(null) }
  }
  async function openCheck(row) {
    if (busy.current || !onOpenCheck) return
    busy.current = true; setOpening(row.archive_id); setActionError('')
    try { await onOpenCheck(row) }
    catch (failure) { setActionError(failure.message || 'Unable to open this check. Please try again.') }
    finally { busy.current = false; setOpening(null) }
  }
  function closeDialog() { if (!busy.current) onClose() }
  function keyDown(event) {
    if (event.key === 'Escape') { event.preventDefault(); closeDialog(); return }
    if (event.key !== 'Tab') return
    const controls = [...dialog.current.querySelectorAll('button:enabled,select:enabled,input:enabled')]
    const first = controls[0], last = controls.at(-1)
    if (event.shiftKey && document.activeElement === first) { event.preventDefault(); last?.focus() }
    else if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first?.focus() }
  }

  return <div className="payroll-dialog-overlay no-print fixed inset-0 z-[1100] flex items-center justify-center bg-black/75 p-2 sm:p-4" onKeyDown={keyDown}>
    <section ref={dialog} role="dialog" aria-modal="true" aria-labelledby="printed-checks-title" className="payroll-dialog-frame flex max-h-[94vh] w-full max-w-6xl flex-col overflow-hidden rounded-2xl border border-slate-700 bg-[#07111f] text-white shadow-2xl">
      <header className="flex shrink-0 items-start justify-between gap-3 border-b border-slate-800 p-4 sm:px-5">
        <div><h2 id="printed-checks-title" className="text-lg font-bold">Printed checks</h2><p className="mt-1 text-xs text-slate-300">Saved payroll and manual checks, plus checks awaiting print confirmation. Confirm a check that already printed to save it.</p></div>
        <button type="button" aria-label="Close printed checks" className="rounded-lg p-2 text-slate-300 hover:bg-slate-800 disabled:opacity-50" disabled={working} onClick={closeDialog}><X size={20}/></button>
      </header>
      <div className="shrink-0 border-b border-slate-800 p-4 sm:px-5">
        <div className="grid items-end gap-3 sm:grid-cols-[minmax(0,1fr)_220px_auto]">
          <label className="text-xs text-slate-300">Search checks<div className="relative mt-1"><Search size={16} className="pointer-events-none absolute left-3 top-2.5 text-slate-500"/><input ref={searchInput} type="search" aria-label="Search checks" value={search} disabled={working} onChange={event => { setSearch(event.target.value); setActionError('') }} placeholder="Check number, name or company" autoComplete="off" className={`${controlClass} pl-9`} /></div></label>
          <label className="text-xs text-slate-300">Check status<select aria-label="Check status" value={status} disabled={working} onChange={event => { setQuery(previous => ({ ...previous, status:event.target.value, page:0 })); setActionError('') }} className={`${controlClass} mt-1`}>
            <option value="all">All printed checks</option><option value="printing">Needs confirmation</option><option value="printed">Saved checks</option>
          </select></label>
          <button type="button" onClick={() => { setRefresh(value => value + 1); setActionError('') }} disabled={working} className={`${buttonClass} inline-flex items-center justify-center gap-2`}><RefreshCw size={14}/>Refresh</button>
        </div>
        <p className="mt-2 text-xs text-slate-400">Search by exact check number or any part of a name or company. Showing 25 checks per page.</p>
        {notice && <p role="status" className="mt-3 rounded-lg border border-emerald-500/30 bg-emerald-500/10 p-3 text-sm text-emerald-200">{notice}</p>}
        {actionError && <p role="alert" className="mt-3 rounded-lg border border-amber-500/30 bg-amber-500/10 p-3 text-sm text-amber-200">{actionError}</p>}
      </div>
      <div className="payroll-dialog-body min-h-0 overflow-auto" aria-busy={loading}>
        {error ? <div role="alert" className="p-5 text-sm text-amber-200">Unable to load printed checks. {error}<button type="button" className={`${buttonClass} ml-3`} onClick={() => setRefresh(value => value + 1)}>Retry loading</button></div>
          : loading ? <p role="status" className="p-5 text-sm text-slate-300">Loading checks…</p>
            : !rows.length ? <p className="p-5 text-sm text-slate-300">{searchTerm || status !== 'all' ? 'No matching checks found.' : 'No printed checks yet.'}</p>
              : <table aria-label="Printed checks list" className="printed-checks-list w-full min-w-[850px] border-collapse text-left text-sm">
                <thead className="sticky top-0 bg-slate-900 text-xs text-slate-400"><tr>{['Date', 'Check number', 'Payee / company', 'Amount', 'Type', 'Status', 'Actions'].map(label => <th key={label} className="border-b border-slate-700 px-4 py-3 font-semibold">{label}</th>)}</tr></thead>
                <tbody>{rows.map(row => <tr key={row.archive_id} data-archive-id={row.archive_id} className="border-b border-slate-800 align-top hover:bg-slate-800/30">
                  <td data-label="Date" className="whitespace-nowrap px-4 py-3 text-slate-300">{dateLabel(row.pay_date)}{row.period_start && <p className="mt-1 text-[10px] text-slate-500">{dateLabel(row.period_start)}–{dateLabel(row.period_end)}</p>}</td>
                  <td data-label="Check number" className="px-4 py-3 font-semibold text-cyan-100">#{row.check_number}</td>
                  <td data-label="Payee / company" className="max-w-[260px] px-4 py-3"><p className="break-words font-medium">{row.payee || '—'}</p><p className="mt-1 break-words text-xs text-slate-400">{row.company || '—'}</p></td>
                  <td data-label="Amount" className="whitespace-nowrap px-4 py-3 font-semibold tabular-nums">{money.format(Number(row.amount))}</td>
                  <td data-label="Type" className="px-4 py-3 text-xs text-slate-300">{row.kind === 'manual' ? 'Manual' : 'Payroll'}</td>
                  <td data-label="Status" className="px-4 py-3"><span className={`inline-block rounded-md border px-2 py-1 text-xs ${statusClass[row.status]}`}>{statusLabels[row.status]}</span></td>
                  <td data-label="Actions" className="px-4 py-3"><div className="flex flex-col items-stretch gap-2">
                    <button type="button" aria-label={`Open check #${row.check_number}`} onClick={() => openCheck(row)} disabled={working || !onOpenCheck} className={`${buttonClass} inline-flex items-center justify-center gap-2`}><Eye size={14}/>{opening === row.archive_id ? 'Opening…' : 'Open'}</button>
                    {row.can_confirm && <button type="button" aria-label={`Printed — save check #${row.check_number}`} onClick={() => confirmPrinted(row)} disabled={working || readOnly} className="inline-flex items-center justify-center gap-2 rounded-lg bg-cyan-600 px-3 py-2 text-xs font-semibold text-white hover:bg-cyan-500 disabled:opacity-50"><Check size={14}/>{saving === row.archive_id ? 'Saving…' : 'Printed — save'}</button>}
                  </div></td>
                </tr>)}</tbody>
              </table>}
      </div>
      <footer className="flex shrink-0 flex-wrap items-center justify-between gap-3 border-t border-slate-800 px-4 py-3 sm:px-5">
        <p role="status" aria-label="Check pages" className="text-xs text-slate-400">{loading ? 'Loading…' : count ? `${page * pageSize + 1}–${Math.min((page + 1) * pageSize, count)} of ${count.toLocaleString('en-US')}` : '0 checks'}</p>
        <div className="flex gap-2"><button type="button" aria-label="Previous check page" disabled={working || loading || page === 0} onClick={() => setQuery(previous => ({ ...previous, page:previous.page - 1 }))} className={buttonClass}>Previous</button><button type="button" aria-label="Next check page" disabled={working || loading || (page + 1) * pageSize >= count} onClick={() => setQuery(previous => ({ ...previous, page:previous.page + 1 }))} className={buttonClass}>Next</button><button type="button" disabled={working} onClick={closeDialog} className={buttonClass}>Close</button></div>
      </footer>
    </section>
  </div>
}
