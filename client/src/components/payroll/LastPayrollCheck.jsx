import { isNew, workers } from './useLastPayrollChecks'
import { History } from 'lucide-react'

const amount = new Intl.NumberFormat('en-US', {style:'currency',currency:'USD'})
const printTime = new Intl.DateTimeFormat('en-US', {
  timeZone:'America/New_York', month:'2-digit',day:'2-digit',year:'numeric',
  hour:'numeric',minute:'2-digit',hour12:true,
})
const day = value => value.replace(/^(\d{4})-(\d{2})-(\d{2})$/, '$2/$3/$1')

export default function LastPayrollCheck({ item, history, getFullName }) {
  if (!history || !isNew(item)) return null
  return <div className="no-print min-w-0 border-t border-slate-700 pt-3 text-sm md:col-span-3" aria-live="polite">
    {history.loading ? <p className="text-xs text-slate-300">Loading previous check…</p>
      : history.error ? <p className="text-sm text-amber-200">Previous check unavailable.
        <button type="button" onClick={history.retry} className="ml-2 font-semibold underline">Retry</button></p>
      : <div className="divide-y divide-slate-700">
        {workers(item).map(worker=>{
          const id = worker.employee.id
          const check = history.data.get(id)
          return <div key={id} data-last-payroll-check={id} className="py-2 first:pt-0 last:pb-0">
            {item.grouped_company && <p className="mb-1.5 font-semibold">{worker.fullName || getFullName(worker.employee)}</p>}
            {check ? <dl className="grid grid-cols-2 gap-x-4 gap-y-2 tabular-nums sm:grid-cols-[1fr_1.3fr_1fr_1.4fr]">
              <div><dt className="flex items-center gap-1 text-xs text-cyan-200"><History size={14}/>Last printed check</dt>
                <dd className="mt-1 font-semibold text-cyan-100">#{check.check_number}</dd></div>
              <div><dt className="text-xs text-slate-300">{check.time_source === 'recorded' ? 'Recorded' : check.time_source === 'confirmed' ? 'Print confirmed' : 'Printed'} (ET)</dt>
                <dd className="mt-1"><time dateTime={check.printed_at}>{printTime.format(new Date(check.printed_at))}</time></dd></div>
              <div><dt className="text-xs text-slate-300">{check.is_grouped ? 'Company check' : 'Amount'}</dt>
                <dd className="mt-1 font-semibold">{amount.format(check.check_amount)}</dd>
                {check.is_grouped && <dd className="mt-1 text-xs text-slate-300">Share {amount.format(check.employee_amount)}</dd>}</div>
              <div><dt className="text-xs text-slate-300">Pay period</dt>
                <dd className="mt-1">{day(check.period_start)} – {day(check.period_end)}</dd></div>
            </dl> : <p className="text-xs text-slate-300">No previously printed check</p>}
          </div>
        })}
      </div>}
  </div>
}
