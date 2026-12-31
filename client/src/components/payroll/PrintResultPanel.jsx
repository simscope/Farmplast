import { useState } from 'react'

const saveClass = 'rounded-lg bg-cyan-600 px-3 py-2 text-sm font-semibold text-white hover:bg-cyan-500 disabled:opacity-50'
const cancelClass = 'rounded-lg border border-amber-500/60 px-3 py-2 text-sm text-amber-100 hover:bg-amber-500/10 disabled:opacity-50'

export default function PrintResultPanel({ items = [], busy = false, error = '', onPrinted, onPrintedAndNew, onCanceled, onRefresh, renderReissue }) {
  const [verified, setVerified] = useState({})
  const [cancelBatch, setCancelBatch] = useState(null)
  if (!items.length) return null
  const batch = items.map(item=>item.requestId).join(',')
  const cannotSave = item => item.outcome === 'canceled' || item.canConfirm === false ||
    (item.reviewPaper && !verified[item.requestId])
  return <section aria-label="Confirm print result" className="no-print border-y border-amber-500/40 bg-slate-900 p-4 text-white sm:p-5">
    <h3 className="text-sm font-bold text-amber-100">Confirm the print result</h3>
    <p className="mt-1 text-xs text-slate-200">Save only checks that printed. Each number allows one original print attempt. Canceling permanently retires the number.</p>
    {renderReissue && <p className="mt-1 text-xs text-cyan-100">
      New printing is paused until you resolve these checks. If no usable original exists, check the print queue before choosing Reissue check for a new number.
    </p>}
    <div className="mt-3 space-y-3">
      {items.map(item => <div key={item.rowKey ?? item.requestId} className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-slate-600/60 bg-slate-950/30 p-3">
        <p className="min-w-0 text-sm"><strong>Check #{item.checkNumber}</strong>{item.label ? ` · ${item.label}` : ''}</p>
        {item.reviewPaper && <div className="w-full text-sm text-amber-100">
          <p>This window could not verify the previous print. Check the paper and print queue.</p>
          <label className="mt-2 flex items-center gap-2">
            <input type="checkbox" checked={Boolean(verified[item.requestId])} disabled={busy}
              onChange={event=>setVerified({...verified,[item.requestId]:event.target.checked})}/>
            I have the printed original for check #{item.checkNumber}.
          </label>
        </div>}
        {onRefresh && item.canConfirm === false && <p className="w-full text-sm text-amber-100">No original print attempt was verified. Refresh the status before deciding what to do.</p>}
        <div className="flex flex-wrap gap-2">
          <button type="button" className={saveClass} disabled={busy || cannotSave(item)} onClick={() => onPrinted([item.requestId])}>Printed — save</button>
          {onPrintedAndNew && items.length === 1 && (
            <button type="button" className={saveClass} disabled={busy || cannotSave(item)} onClick={onPrintedAndNew}>Printed — save &amp; new check</button>
          )}
          <button type="button" className={cancelClass} disabled={busy || item.outcome === 'printed'} onClick={() => onCanceled([item.requestId])}>Canceled — keep number</button>
          {onRefresh && <button type="button" className="px-2 text-sm text-cyan-100 underline" disabled={busy} onClick={()=>onRefresh(item)}>Refresh status</button>}
        </div>
        {renderReissue?.(item)}
      </div>)}
    </div>
    {items.length > 1 && <div className="mt-3 flex flex-wrap justify-end gap-2">
      <button type="button" className={saveClass} disabled={busy || items.some(cannotSave)} onClick={() => onPrinted(items.map(item => item.requestId))}>All printed — save all</button>
      <button type="button" className={cancelClass} disabled={busy || items.some(item => item.outcome === 'printed')} onClick={() => setCancelBatch(batch)}>All canceled — keep numbers</button>
      {cancelBatch === batch && <div className="w-full rounded-lg border border-amber-500 p-3 text-sm text-amber-100">
        <p>Cancel all {items.length} checks in this list? Verify that none were issued or can still print. These numbers cannot be used again.</p>
        <div className="mt-2 flex gap-2">
          <button type="button" disabled={busy} className="px-3" onClick={()=>setCancelBatch(null)}>Go back</button>
          <button type="button" disabled={busy || items.some(item=>item.outcome === 'printed')} className={cancelClass}
            onClick={()=>{setCancelBatch(null);onCanceled(items.map(item => item.requestId))}}>Confirm cancellation of {items.length} checks</button>
        </div>
      </div>}
    </div>}
    {error && <p role="alert" className="mt-3 text-sm text-amber-100">{error}</p>}
  </section>
}
