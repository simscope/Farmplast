const saveClass = 'rounded-lg bg-cyan-600 px-3 py-2 text-sm font-semibold text-white hover:bg-cyan-500 disabled:opacity-50'
const cancelClass = 'rounded-lg border border-amber-500/60 px-3 py-2 text-sm text-amber-100 hover:bg-amber-500/10 disabled:opacity-50'

export default function PrintResultPanel({ items = [], busy = false, error = '', onPrinted, onCanceled, renderReissue }) {
  if (!items.length) return null
  return <section aria-label="Confirm print result" className="no-print border-y border-amber-500/40 bg-amber-500/10 p-4 text-white sm:p-5">
    <h3 className="text-sm font-bold text-amber-100">Confirm the print result</h3>
    <p className="mt-1 text-xs text-slate-200">Save only checks that printed. Each number allows one original print attempt. Canceling retains the number permanently; it will never be issued again.</p>
    <div className="mt-3 space-y-3">
      {items.map(item => <div key={item.rowKey ?? item.requestId} className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-slate-600/60 bg-slate-950/30 p-3">
        <p className="min-w-0 text-sm"><strong>Check #{item.checkNumber}</strong>{item.label ? ` · ${item.label}` : ''}</p>
        <div className="flex flex-wrap gap-2">
          <button type="button" className={saveClass} disabled={busy || item.outcome === 'canceled' || item.canConfirm === false} onClick={() => onPrinted([item.requestId])}>Printed — save</button>
          <button type="button" className={cancelClass} disabled={busy || item.outcome === 'printed'} onClick={() => onCanceled([item.requestId])}>Canceled — keep number</button>
        </div>
        {renderReissue?.(item)}
      </div>)}
    </div>
    {items.length > 1 && <div className="mt-3 flex flex-wrap justify-end gap-2">
      <button type="button" className={saveClass} disabled={busy || items.some(item => item.outcome === 'canceled' || item.canConfirm === false)} onClick={() => onPrinted(items.map(item => item.requestId))}>All printed — save all</button>
      <button type="button" className={cancelClass} disabled={busy || items.some(item => item.outcome === 'printed')} onClick={() => onCanceled(items.map(item => item.requestId))}>All canceled — keep numbers</button>
    </div>}
    {error && <p role="alert" className="mt-3 text-sm text-amber-100">{error}</p>}
  </section>
}
