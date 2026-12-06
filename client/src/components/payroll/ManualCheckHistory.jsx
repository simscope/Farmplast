import { useEffect, useState } from 'react'
import { supabase } from '../../lib/supabase'
import { isManualCheckVoid, loadManualChecks } from '../../utils/manualCheckPersistence'

const pageSize = 25
const inputClass = 'mt-1 w-full rounded-lg border border-slate-700 bg-[#08101c] px-3 py-2 text-sm text-white outline-none focus:border-cyan-500 [color-scheme:dark]'
const buttonClass = 'rounded-lg border border-slate-700 px-3 py-1.5 text-xs hover:border-slate-500 disabled:opacity-50'
const checkLabel = row => `${isManualCheckVoid(row) ? 'VOID · ' : ''}#${row.check_number} · ${row.pay_date} · ${row.payee} · $${(Number(row.amount_cents) / 100).toFixed(2)}`

export default function ManualCheckHistory({ savedCheck, onSelect, disabled, refreshKey }) {
  const [search, setSearch] = useState('')
  const [query, setQuery] = useState({ search:'', page:0 })
  const [retry, setRetry] = useState(0)
  const [history, setHistory] = useState({ key:null, rows:[], count:0, error:'' })
  const { search:searchTerm, page } = query
  const key = JSON.stringify([searchTerm, page, refreshKey, retry])
  const loading = history.key !== key || search.trim() !== searchTerm
  const rows = history.key === key ? history.rows : []
  const count = history.key === key ? history.count : 0
  const error = history.key === key ? history.error : ''
  const selectedOutsidePage = savedCheck && !rows.some(row => row.id === savedCheck.id)

  useEffect(() => {
    const timer = setTimeout(() => setQuery(previous => previous.search === search.trim() ? previous : { search:search.trim(), page:0 }), 250)
    return () => clearTimeout(timer)
  }, [search])

  useEffect(() => {
    const controller = new AbortController()
    let active = true
    loadManualChecks(supabase, { search:searchTerm, page, pageSize, signal:controller.signal })
      .then(result => { if (active) setHistory({ key, ...result, error:'' }) })
      .catch(failure => { if (active) setHistory({ key, rows:[], count:0, error:failure.message || 'Please try again.' }) })
    return () => { active = false; controller.abort() }
  }, [key, searchTerm, page])

  function selectCheck(id) {
    if (!id) onSelect(null)
    else if (id === savedCheck?.id) onSelect(savedCheck)
    else {
      const row = rows.find(check => check.id === id)
      if (row) onSelect(row)
    }
  }

  return <div className="border-b border-slate-800 p-4 sm:px-5" aria-label="Manual check history">
    <div className="mb-3 flex items-center justify-between gap-3">
      <p className="text-sm font-semibold">Saved manual checks</p>
      {search && <button type="button" aria-label="Clear check search" disabled={disabled} className={buttonClass} onClick={() => { setSearch(''); setQuery({ search:'', page:0 }) }}>Clear search</button>}
    </div>
    <label className="block text-xs text-slate-300">Search manual checks
      <input type="search" className={inputClass} placeholder="Check number or payee name" value={search} disabled={disabled}
        onChange={event => setSearch(event.target.value)} autoComplete="off" aria-describedby="manual-check-search-help" />
    </label>
    <p id="manual-check-search-help" className="mt-1 text-xs text-slate-400">Search all saved checks by full check number or any part of the payee name.</p>
    <label className="mt-3 block text-xs text-slate-300">Saved manual checks
      <select aria-label="Saved manual checks" className={inputClass} value={savedCheck?.id || ''} disabled={disabled || loading || Boolean(error)} onChange={event => selectCheck(event.target.value)}>
        <option value="">New check — empty draft</option>
        {selectedOutsidePage && <option value={savedCheck.id}>{checkLabel(savedCheck)} (selected)</option>}
        {rows.map(row => <option key={row.id} value={row.id}>{checkLabel(row)}</option>)}
      </select>
    </label>
    <p className="mt-1 text-xs text-slate-400">Choose a saved check to reprint its original number. New check starts an empty draft.</p>
    {error ? <div className="mt-2 flex flex-wrap items-center gap-2 text-xs text-amber-200" role="alert">
      <span>Saved checks could not be loaded. {error}</span>
      <button type="button" disabled={disabled} className={buttonClass} onClick={() => setRetry(value => value + 1)}>Retry loading saved checks</button>
    </div> : <div className="mt-2 flex flex-wrap items-center justify-between gap-2">
      <p role="status" className="text-xs text-slate-400">{loading ? 'Loading saved checks…' : count ? `${page * pageSize + 1}–${Math.min((page + 1) * pageSize, count)} of ${count.toLocaleString()} checks` : searchTerm ? 'No manual checks found.' : 'No saved manual checks yet.'}</p>
      <div className="flex gap-2">
        <button type="button" aria-label="Previous saved checks" disabled={disabled || loading || page === 0} className={buttonClass} onClick={() => setQuery(previous => ({ ...previous, page:previous.page - 1 }))}>Previous</button>
        <button type="button" aria-label="Next saved checks" disabled={disabled || loading || (page + 1) * pageSize >= count} className={buttonClass} onClick={() => setQuery(previous => ({ ...previous, page:previous.page + 1 }))}>Next</button>
      </div>
    </div>}
  </div>
}
