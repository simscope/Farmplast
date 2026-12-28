import { useEffect, useState } from 'react'

export const workers = item => item.grouped_company ? item.grouped_items : [item]
export const isNew = item => !item.recordedCheck && !item.printRequest?.payload

async function fetchHistory(client,ids,signal) {
  const results = new Map()
  for (let i=0; i<ids.length; i+=500) {
    const batch = ids.slice(i,i+500)
    const query = client.rpc('get_payroll_preview_history',{p_employee_ids:batch})
    const {data,error} = await (query.abortSignal ? query.abortSignal(signal) : query)
    if (error || !Array.isArray(data)) throw Error('Check history unavailable')
    for (const row of data) {
      const entry = results.get(row.employee_id) || {}
      const status = row.time_source === 'attempted' ? 'attempt' : 'printed'
      if (!batch.includes(row.employee_id) || entry[status] ||
        !['printed','confirmed','recorded','attempted'].includes(row.time_source) ||
        !Number.isSafeInteger(row.check_number) || !Number.isFinite(Date.parse(row.printed_at)) ||
        !row.period_start || !row.period_end || row.check_amount == null || !Number.isFinite(Number(row.check_amount)) ||
        (row.is_grouped && (row.employee_amount == null || !Number.isFinite(Number(row.employee_amount))))) {
        throw Error('Invalid check history')
      }
      entry[status] = row
      results.set(row.employee_id,entry)
    }
  }
  return results
}

// Keep this screen-only lookup separate from the frozen print payload. Editing
// a date or amount must not cause new queries or modify the previous check.
export function useLastPayrollChecks(client,rows,skip) {
  const key = skip ? '' : [...new Set(rows.filter(isNew).flatMap(workers).map(row=>row.employee.id))].sort().join(',')
  const [history,setHistory] = useState(null)
  const [revision,setRevision] = useState(0)
  useEffect(()=>{
    if (!key) return
    const controller = new AbortController()
    const signal = AbortSignal.any([controller.signal,AbortSignal.timeout(6000)])
    fetchHistory(client,key.split(','),signal).then(data=>{
      if (!controller.signal.aborted) setHistory({key,revision,data})
    }).catch(()=>{
      if (!controller.signal.aborted) setHistory({key,revision,error:true})
    })
    return ()=>controller.abort()
  },[client,key,revision])
  if (!key) return null
  const retry = ()=>setRevision(value=>value+1)
  if (history?.key !== key || history.revision !== revision) return {loading:true,retry}
  return {...history,retry}
}
