import { isNew, workers } from './useLastPayrollChecks'
import { Clock, History } from 'lucide-react'

const amount = new Intl.NumberFormat('en-US', {style:'currency',currency:'USD'})
const printTime = new Intl.DateTimeFormat('en-US', {
  timeZone:'America/New_York', month:'2-digit',day:'2-digit',year:'numeric',
  hour:'numeric',minute:'2-digit',hour12:true,
})
const day = value => value.replace(/^(\d{4})-(\d{2})-(\d{2})$/, '$2/$3/$1')

const timeLabel = {printed:'Printed',confirmed:'Print confirmed',recorded:'Recorded',attempted:'Attempted'}

function CheckSummary({ check }) {
  const attempted = check.time_source === 'attempted'
  return <dl data-unconfirmed-payroll-check={attempted || undefined}
    className="grid grid-cols-2 gap-x-3 gap-y-2 tabular-nums sm:grid-cols-[1fr_1.2fr_0.9fr_1.4fr]">
    <div>
      <dt className={`flex items-center gap-1 text-xs ${attempted ? 'text-amber-200' : 'text-cyan-200'}`}>
        {attempted ? <><Clock size={14}/>Print not confirmed</> : <><History size={14}/>Last printed check</>}
      </dt>
      <dd className={`mt-1 font-semibold ${attempted ? 'text-amber-100' : 'text-cyan-100'}`}>#{check.check_number}</dd>
    </div>
    <div>
      <dt className="text-xs text-slate-300">{timeLabel[check.time_source]} (ET)</dt>
      <dd className="mt-1"><time dateTime={check.printed_at}>{printTime.format(new Date(check.printed_at))}</time></dd>
    </div>
    <div>
      <dt className="text-xs text-slate-300">{check.is_grouped ? 'Company check' : 'Amount'}</dt>
      <dd className="mt-1 font-semibold">{amount.format(check.check_amount)}</dd>
      {check.is_grouped && <dd className="mt-0.5 text-xs text-slate-300">Share {amount.format(check.employee_amount)}</dd>}
    </div>
    <div>
      <dt className="text-xs text-slate-300">Pay period</dt>
      <dd className="mt-1">{day(check.period_start)} – {day(check.period_end)}</dd>
    </div>
  </dl>
}

export default function LastPayrollCheck({ item, history, getFullName }) {
  if (!history || !isNew(item)) return null
  return <div className="no-print min-w-0 border-t border-slate-700 pt-3 text-sm md:col-span-3" aria-live="polite">
    {history.loading ? <p className="text-xs text-slate-300">Loading previous check…</p>
      : history.error ? <p className="text-sm text-amber-200">Previous check unavailable.
        <button type="button" onClick={history.retry} className="ml-2 font-semibold underline">Retry</button></p>
      : <div className="divide-y divide-slate-700">
        {workers(item).map(worker=>{
          const id = worker.employee.id
          const {printed,attempt} = history.data.get(id) || {}
          return <div key={id} data-last-payroll-check={id} className="space-y-2 py-2 first:pt-0 last:pb-0">
            {item.grouped_company && <p className="font-semibold">{worker.fullName || getFullName(worker.employee)}</p>}
            {printed ? <CheckSummary check={printed}/> : <p className="text-xs text-slate-300">
              {attempt ? 'No confirmed check' : 'No previously printed check'}
            </p>}
            {attempt && <div className="border-t border-amber-500/30 pt-2"><CheckSummary check={attempt}/></div>}
          </div>
        })}
      </div>}
  </div>
}
