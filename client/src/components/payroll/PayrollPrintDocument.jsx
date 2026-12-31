import React, { useCallback, useEffect, useRef, useState } from 'react'
import {usePayrollReserveReadOnly, getPayrollReserveReadOnly} from '../../context/usePayrollReserveReadOnly'
import { flushSync } from 'react-dom'
import { Printer, X } from 'lucide-react'
import PayrollCheck from './PayrollCheck'
import { prepareMicrFont } from '../../utils/prepareMicrFont'
import { validPrimaryVersion } from '../../utils/frontendFailover'
import CompanyPayrollCheck from './CompanyPayrollCheck'
import { getPayrollPaymentDate } from '../../utils/payrollYtd'
import { assertPaPayrollReady } from '../../utils/payrollTaxSnapshot'
import {
  getPrintRowKey,
  mapPayrollRowToCheckTotals,
} from '../../utils/payrollPrint'
import PrintResultPanel from './PrintResultPanel'
import PayrollReissue from './PayrollReissue'
import LastPayrollCheck from './LastPayrollCheck'
import { useLastPayrollChecks } from './useLastPayrollChecks'
import CheckTextSizeToggle from './CheckTextSizeToggle'
import { adoptPayrollReissue, preparePayrollReservations, stagePayrollRows, resolvePayrollReservation, cancelUnprintedPayrollReservations, reconcilePayrollRow, payrollAmountTotals } from '../../utils/payrollPrintReservations'
import { createCheckPrintRequest, confirmCheckPrinted, cancelCheckPrint, claimOriginalCheckPrints, printClaimedCheckOriginals, readPayrollReservation } from '../../utils/checkPrintReservations'

function resultControls(request) {
  const canConfirm = Boolean(request.reservation?.original_print_claimed_at)
  return {
    requestId:request.requestId,
    outcome:request.outcome,
    canConfirm,
    reviewPaper:canConfirm && !request.outcome && !request.printDialogObserved,
  }
}

// The popup inherits the running dashboard bundle. Never reload it automatically:
// a number may already be reserved, or a print may be awaiting confirmation.
function PreviewVersionNotice() {
  const [stale, setStale] = useState(false)
  useEffect(() => {
    const current = import.meta.env.VITE_FARMPLAST_RELEASE_COMMIT
    if (!current) return
    const controller = new AbortController()
    const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(4000)])
    fetch('/version.json', { cache:'no-store', redirect:'error', signal })
      .then(async response => {
        const version = await response.json()
        if (!signal.aborted && validPrimaryVersion(response, version) && version.applicationCommit !== current) setStale(true)
      })
      .catch(() => {}) // A failed version check must never interrupt a print.
    return () => controller.abort()
  }, [])
  return stale && <p role="status" className="mx-auto mt-2 max-w-[215.9mm] text-sm text-amber-200">
    Farmplast has been updated. Finish any open checks, then refresh the main Farmplast tab before starting another check.
  </p>
}

function recordedDate(item) {
  if (item.recordedCheck) return getPayrollPaymentDate(item.paymentDate)
  const taxMeta = mapPayrollRowToCheckTotals(item).taxMeta
  return taxMeta?.jurisdiction === 'PA' && taxMeta.recorded
    ? getPayrollPaymentDate(taxMeta.paymentDate)
    : null
}

function assignedNumber(item) {
  const number = Number(item.print_check_number)
  return Number.isSafeInteger(number) && number > 0 ? number : null
}

function paReadinessErrors(item) {
  const errors = []
  const sourceRows = item.grouped_company ? [item, ...(item.grouped_items || [])] : [item]
  for (const source of sourceRows) {
    try {
      assertPaPayrollReady(mapPayrollRowToCheckTotals(source))
    } catch (error) {
      errors.push(error.message)
    }
  }
  return [...new Set(errors)]
}

function paTaxWarnings(item) {
  const sourceRows = item.grouped_company ? [item, ...(item.grouped_items || [])] : [item]
  return [...new Set(sourceRows.flatMap(source => {
    const taxMeta = mapPayrollRowToCheckTotals(source).taxMeta
    return taxMeta?.jurisdiction === 'PA' ? taxMeta.warnings || [] : []
  }))]
}

export default function PayrollPrintDocument({
  rows: initialRows, week, defaultPayDate, getFullName, printWindow,
  recalculateRow, client, onSaved, onClose,
}) {
  const reserveReadOnly = usePayrollReserveReadOnly()
  const [rows, setRows] = useState(initialRows)
  const [edits, setEdits] = useState({})
  const [loading, setLoading] = useState(true)
  const [printing, setPrinting] = useState(false)
  const [largeCheckText, setLargeCheckText] = useState(false)
  const [originalClaims, setOriginalClaims] = useState([])
  const [error, setError] = useState('')
  const [otherPending, setOtherPending] = useState([])
  const [preparation, setPreparation] = useState(0)
  const preparationRef = useRef(null)
  const journalRef = useRef(null)
  const busyRef = useRef(false)
  const reissueBusyChanged = useCallback(busy => {
    busyRef.current = busy
    setPrinting(busy)
    if (busy) setError('')
  }, [])
  useEffect(() => {
    if (reserveReadOnly) { setLoading(false); return }
    let active = true
    preparationRef.current ||= preparePayrollReservations(client,week,initialRows,{storage:(printWindow || window).sessionStorage})
    preparationRef.current.then(result => {
      if (!active) return
      journalRef.current = result.journal
      setRows(result.rows)
      setOtherPending(result.otherPending.map(reservation => ({reservation,request:createCheckPrintRequest('payroll',reservation)})))
      setError('')
    }).catch(err => { if (active) { setError(err.message || 'Could not reserve check numbers.'); if(err.preparedRows) setRows(err.preparedRows); if(err.otherPending) setOtherPending(err.otherPending.map(reservation=>({reservation,request:createCheckPrintRequest('payroll',reservation)}))); journalRef.current=err.journal || journalRef.current; preparationRef.current = null } })
      .finally(() => { if (active) setLoading(false) })
    return () => { active = false }
  }, [client,week,initialRows,preparation,printWindow,reserveReadOnly])
  const displayedRows = rows
  const lastChecks = useLastPayrollChecks(client,rows,reserveReadOnly || loading)
  const pendingRows = rows.filter(item => item.printRequest && (item.printRequest.payload || item.printRequest.reservation?.status === 'printing'))
  const locked = reserveReadOnly || loading || printing || pendingRows.length > 0
  const dates = rows.map(item => recordedDate(item) ?? edits[getPrintRowKey(item)]?.payDate ?? item.paymentDate ?? defaultPayDate)
  const editableRows = rows.filter(item => !item.recordedCheck && !item.printRequest?.payload)
  const commonDates = editableRows.map(item => edits[getPrintRowKey(item)]?.payDate ?? item.paymentDate ?? defaultPayDate)
  const commonDate = commonDates.every(date => date === commonDates[0]) ? commonDates[0] || '' : ''
  const datesValid = dates.every(date => Boolean(getPayrollPaymentDate(date)))
  const rowErrors = new Map(rows.map(item => [getPrintRowKey(item),paReadinessErrors(item)]))
  const paRowsReady = [...rowErrors.values()].every(errors => errors.length === 0)
  const hasRecordedRows = rows.some(item => item.recordedCheck)
  const allRecorded = rows.length > 0 && rows.every(item => item.recordedCheck)
  const allNumbered = rows.every(item => assignedNumber(item) !== null)
  const savedCount = rows.filter(item => item.recordedCheck).length
  const newCount = rows.length - savedCount
  useEffect(() => {
    const target = printWindow || window
    function beforeUnload(event) {
      if (loading || rows.some(item => item.printRequest)) { event.preventDefault(); event.returnValue = '' }
    }
    function blockCanceledStock() {
      rows.forEach(item=>{
        const id=item.printRequest?.requestId
        if (!id) return
        let canceled=item.printRequest.outcome==='canceled'
        try { canceled ||= localStorage.getItem(`farmplast.check-print-outcome.v1.${id}`)==='canceled' } catch { /* Same-window state still protects cancellation. */ }
        if (canceled) target.document.querySelector(`[data-print-request-id="${id}"]`)?.setAttribute('data-native-print-ready','false')
      })
    }
    target.addEventListener?.('beforeprint',blockCanceledStock)
    target.addEventListener?.('storage',blockCanceledStock)
    target.addEventListener?.('beforeunload',beforeUnload)
    return () => {target.removeEventListener?.('beforeunload',beforeUnload);target.removeEventListener?.('beforeprint',blockCanceledStock);target.removeEventListener?.('storage',blockCanceledStock)}
  }, [rows,printWindow,loading])

  function updateDates(value, rowKey) {
    if (locked) return
    const affected = item => !item.recordedCheck && (!rowKey || getPrintRowKey(item) === rowKey)
    if (getPayrollPaymentDate(value)) setRows(previous => previous.map(item => affected(item)
      ? {...(recalculateRow ? recalculateRow(item,value) : item),paymentDate:value,printRequest:item.printRequest,print_check_number:assignedNumber(item)} : item))
    setEdits(previous => {
      const next = {...previous}
      rows.filter(affected).forEach(item => { const key=getPrintRowKey(item); next[key]={...next[key],payDate:value} })
      return next
    })
  }

  async function handlePrint() {
    if (getPayrollReserveReadOnly() || busyRef.current || loading || lastChecks?.loading || pendingRows.length || !rows.length || !datesValid || !paRowsReady || !allNumbered) return
    busyRef.current=true; setPrinting(true); setError('')
    const target=printWindow || window
    try {
      if (newCount > 0) await prepareMicrFont(target)
      if (target.closed) return
      if (getPayrollReserveReadOnly()) return
      const datedRows=rows.map((item,index)=>({...item,paymentDate:dates[index]}))
      const staged=await stagePayrollRows(client,week,datedRows,edits)
      if (target.closed) return
      flushSync(() => setRows(staged))
      await new Promise(resolve=>target.requestAnimationFrame(()=>target.requestAnimationFrame(resolve)))
      if (target.closed || getPayrollReserveReadOnly()) return
      const requests = staged.filter(item=>!item.recordedCheck).map(item=>item.printRequest)
      if (!requests.length) { target.print(); return }
      const claims = await claimOriginalCheckPrints(client,requests)
      printClaimedCheckOriginals(target,claims,{
        renderOriginal:values=>flushSync(()=>setOriginalClaims(values)),
        renderCopy:()=>flushSync(()=>setOriginalClaims([])),
        isReadOnly:getPayrollReserveReadOnly,
      })
    } catch (err) {
      // Shared requests retain both the frozen payload and UUID after uncertain responses.
      if (err.staleRequestId) await refreshStatus(err.staleRequestId,err)
      else {
        setRows(previous=>[...previous])
        setError(err.message || 'Could not open printing. Resolve the result for the same check below.')
      }
    } finally { busyRef.current=false; setPrinting(false) }
  }

  function replaceCheck(item, reservation, receipt, printDialogObserved) {
    const next = adoptPayrollReissue(week,item,reservation,{journal:journalRef.current,receipt,printDialogObserved})
    const matches = row => item.recordedCheck
      ? row.recordedCheck?.id === item.recordedCheck.id
      : row.printRequest?.requestId === item.printRequest.requestId
    setRows(previous => previous.map(row => matches(row) ? next : row))
    setEdits(previous => {
      const edits = {...previous}
      delete edits[getPrintRowKey(item)]
      delete edits[getPrintRowKey(next)]
      return edits
    })
    if (receipt) Promise.resolve().then(()=>onSaved?.()).catch(()=>{})
  }

  async function refreshStatus(id, failure) {
    if (getPayrollReserveReadOnly() || (busyRef.current && !failure)) return
    const row = rows.find(item=>item.printRequest?.requestId === id)
    const request = row?.printRequest || otherPending.find(item=>item.request.requestId === id)?.request
    if (!request) return
    busyRef.current=true; setPrinting(true)
    try {
      const latest = await readPayrollReservation(client, request)
      const done = ['confirmed','canceled'].includes(latest.status)
      if (row) {
        const next = reconcilePayrollRow(week,row,latest,journalRef.current)
        setRows(current=>current.flatMap(item=>item.printRequest?.requestId === id ? next ? [next] : [] : [item]))
      } else {
        const updated = createCheckPrintRequest('payroll',latest)
        updated.outcome ||= request.outcome
        setOtherPending(current=>current.flatMap(item=>item.request === request ?
          done ? [] : [{reservation:latest,request:updated}] : [item]))
      }
      if (done) lastChecks?.retry()
      if (latest.status === 'confirmed') Promise.resolve().then(()=>onSaved?.()).catch(()=>{})
      const number = `Check #${latest.check_number}`
      if (latest.status === 'canceled') setError(`${number} was already canceled. Its number cannot be reused. Check Printed checks and the print queue before preparing another check.`)
      else if (latest.status === 'confirmed') setError(`${number} was already saved. Look it up in Printed checks.`)
      else if (failure) setError(failure.message)
      else if (latest.original_print_claimed_at) setError(`${number} has an unfinished attempt. Verify the printed paper before confirming the result.`)
      else setError(`${number} has no authorized original. Check for other open print windows before canceling this number.`)
    } catch (err) {
      setError(err.message || 'Could not check the latest print status. Retry Refresh status.')
    } finally { busyRef.current=false; setPrinting(false) }
  }

  async function resolveResult(ids,printed) {
    if (getPayrollReserveReadOnly() || busyRef.current) return
    busyRef.current=true; setPrinting(true); setError('')
    let current=rows.map(item=>!printed && ids.includes(item.printRequest?.requestId) ? {...item,nativePrintBlocked:true} : item)
    if (!printed) flushSync(()=>setRows(current))
    let saved=false
    let resolvingId
    try {
      for (const id of ids) {
        resolvingId=id
        const item=current.find(row=>row.printRequest?.requestId===id)
        if (!item) continue
        const resolved=await resolvePayrollReservation(client,week,item,printed,journalRef.current)
        current=current.flatMap(row=>row===item ? resolved ? [resolved] : [] : [row])
        setRows([...current])
        saved ||= printed
      }
    } catch (err) {
      if (err.code === '55000') await refreshStatus(resolvingId,err)
      else { setRows([...current]); setError(err.message || 'Could not record the result. Retry the same choice.') }
    }
    finally {
      busyRef.current=false; setPrinting(false)
      if (saved) Promise.resolve(onSaved?.()).catch(()=>{})
    }
  }

  async function resolveOther(ids,printed) {
    if (getPayrollReserveReadOnly() || busyRef.current) return
    busyRef.current=true; setPrinting(true); setError('')
    let remaining=[...otherPending]
    let resolvingId
    try {
      for (const id of ids) {
        resolvingId=id
        const item=remaining.find(entry=>entry.request.requestId===id)
        if (!item) continue
        if (printed) await confirmCheckPrinted(client,item.request)
        else await cancelCheckPrint(client,item.request)
        remaining=remaining.filter(entry=>entry!==item); setOtherPending(remaining)
      }
      if (printed) Promise.resolve(onSaved?.()).catch(()=>{})
    } catch (err) {
      if (err.code === '55000') await refreshStatus(resolvingId,err)
      else { setOtherPending([...remaining]); setError(err.message || 'Retry the same unfinished check.') }
    }
    finally {
      // Refresh once per batch, including partial successes.
      if (remaining.length !== otherPending.length) lastChecks?.retry()
      busyRef.current=false
      setPrinting(false)
    }
  }

  async function closePreview() {
    if (getPayrollReserveReadOnly()) { if (onClose) onClose(); else (printWindow || window).close(); return }
    if (busyRef.current || loading) return
    if (pendingRows.length) { setError('Confirm Printed or Canceled for every attempted check before closing.'); return }
    busyRef.current=true; setPrinting(true); setError('')
    try {
      await cancelUnprintedPayrollReservations(client,rows,journalRef.current,week)
      if (onClose) onClose()
      else (printWindow || window).close()
    } catch (err) { setRows(previous=>[...previous]); setError(err.message || 'Could not cancel the unused drafts. Retry Close.') }
    finally { busyRef.current=false; setPrinting(false) }
  }

  return (
    <div className="payroll-print-host dashboard-selected-checks-print">
      <style>{`
        .pending-check-print-message { display: none; }
        @media print {
          .dashboard-selected-check-page[data-native-print-ready="false"] .print-payroll-sheet { display: none !important; }
          .dashboard-selected-check-page[data-native-print-ready="false"] .pending-check-print-message { display: block !important; padding: 12mm; color: black; }
        }
      `}</style>
      <div className="no-print sticky top-0 z-10 border-b border-slate-700 bg-[#07111f] px-4 py-3 text-white shadow">
        <div className="mx-auto flex max-w-[215.9mm] flex-wrap items-center justify-between gap-3">
          <div>
            <div className="text-sm font-bold">Payroll checks</div>
            <div className="text-xs text-slate-400">
              {displayedRows.length} {paRowsReady ? 'checks' : 'checks · PA tax setup required'} · {allRecorded ? 'Saved checks — non-negotiable copies' : 'One original print attempt per new number'}
            </div>
            <p aria-label="Payroll check status" className="mt-1 text-xs text-cyan-200">{[newCount > 0 ? `New checks to create: ${newCount}` : '', savedCount > 0 ? `Saved checks to copy: ${savedCount}` : ''].filter(Boolean).join(' · ')}</p>
          </div>
          <div className="flex flex-wrap items-end gap-2">
            <label className="text-xs font-semibold text-slate-300">
              {hasRecordedRows ? 'Date for new checks' : 'Date for all checks'}
              <input
                type="date" required aria-label={hasRecordedRows ? 'Date for new checks' : 'Date for all checks'}
                value={commonDate} disabled={locked || editableRows.length === 0}
                onInput={(event) => updateDates(event.currentTarget.value)}
                className="mt-1 block rounded-lg border border-slate-700 bg-[#0b1220] px-3 py-2 text-sm text-white outline-none [color-scheme:dark] focus:border-cyan-500 disabled:opacity-60"
              />
            </label>
            <button
              type="button" onClick={handlePrint} disabled={locked || lastChecks?.loading || !rows.length || !allNumbered || !datesValid || !paRowsReady}
              className="inline-flex items-center gap-2 rounded-lg bg-cyan-600 px-4 py-2 text-sm font-semibold text-white transition hover:bg-cyan-500 disabled:opacity-50"
            >
              <Printer size={16} />
              {printing ? 'Preparing...' : allRecorded ? 'Print copies' : 'Print new originals'}
            </button>
            <button
              type="button" disabled={printing || loading} onClick={closePreview}
              className="inline-flex items-center gap-2 rounded-lg border border-slate-700 bg-slate-900 px-4 py-2 text-sm font-semibold text-white transition hover:border-red-500 disabled:opacity-50"
            ><X size={16} />Close</button>
          </div>
        </div>
        <div className="mx-auto mt-2 flex max-w-[215.9mm] flex-wrap items-center gap-2">
          <CheckTextSizeToggle checked={largeCheckText} onChange={setLargeCheckText} disabled={locked} />
          <span className="text-xs text-slate-300">Payee, amount and amount in words for this window only.</span>
        </div>
        {!allNumbered && <p className="mx-auto mt-2 max-w-[215.9mm] text-xs text-slate-300">The check number is reserved before preview. Printing does not save a payment until you confirm Printed — save.</p>}
        <p className="mx-auto mt-2 max-w-[215.9mm] text-xs text-slate-300">Choose US Letter, 100% scale (Actual size), and one copy. Saved checks print as non-negotiable copies. Canceled numbers are never reused.</p>
        {newCount > 0 && !reserveReadOnly && <PreviewVersionNotice/>}
        {!loading && !allNumbered && <button type="button" className="mt-2 rounded border border-slate-500 px-3 py-1 text-sm" disabled={reserveReadOnly} onClick={()=>{if(getPayrollReserveReadOnly())return;setLoading(true);setPreparation(value=>value+1)}}>Retry reserving numbers</button>}
        {reserveReadOnly && <p role="status" className="mx-auto mt-2 max-w-[215.9mm] text-sm text-amber-200">Payroll reserve is read-only. Open Printed checks to view saved checks.</p>}
        {error ? <p role="alert" className="mx-auto mt-2 max-w-[215.9mm] text-sm text-red-300">{error}</p> : null}
      </div>

      <div className="no-print mx-auto max-w-[215.9mm]">
        <PrintResultPanel
          items={pendingRows.map(item=>({
            rowKey:getPrintRowKey(item),source:item,checkNumber:assignedNumber(item),
            label:item.fullName || getFullName(item.employee),...resultControls(item.printRequest),
          }))}
          busy={printing || reserveReadOnly || loading}
          onPrinted={ids=>resolveResult(ids,true)} onCanceled={ids=>resolveResult(ids,false)} onRefresh={item=>refreshStatus(item.requestId)}
          renderReissue={({source,requestId,checkNumber,outcome})=>source.printRequest.reservation?.status === 'printing' && !outcome && (
            <PayrollReissue client={client} sourceRequestId={requestId} sourceNumber={checkNumber}
              largeCheckText={largeCheckText} disabled={printing || reserveReadOnly || loading}
              onBusyChange={reissueBusyChanged} onStaged={(reservation,printError,observed)=>{
                replaceCheck(source,reservation,null,observed)
                if (printError) setError(printError)
              }} />
          )}
        />
        {otherPending.length > 0 && <details className="mt-3 rounded-lg border border-amber-500/50 bg-[#07111f] p-3 text-white">
          <summary className="cursor-pointer text-sm font-semibold text-amber-200">Other unfinished payroll checks ({otherPending.length})</summary>
          <PrintResultPanel items={otherPending.filter(item=>item.reservation.status==='printing').map(item=>({
            ...resultControls(item.request),checkNumber:item.reservation.check_number,
            label:`${item.reservation.payload?.display?.row?.fullName || 'Payroll check'} · ${item.reservation.payload?.pay_period_start || ''}`,
          }))} busy={printing || reserveReadOnly} onPrinted={ids=>resolveOther(ids,true)}
            onCanceled={ids=>resolveOther(ids,false)} onRefresh={item=>refreshStatus(item.requestId)} />
          {otherPending.filter(item=>item.reservation.status==='reserved').map(item=><div key={item.request.requestId} className="mt-2 flex justify-between gap-3 text-sm"><span>Unused draft #{item.reservation.check_number}</span><button disabled={printing || reserveReadOnly} className="rounded border border-amber-500 px-2 py-1" onClick={()=>resolveOther([item.request.requestId],false)}>Cancel draft — keep number</button></div>)}
        </details>}
      </div>
      {!loading && !rows.length && <p role="status" className="no-print bg-white p-6 text-center text-slate-800">All checks in this preview were canceled. Their numbers will never be reused.</p>}
      {displayedRows.map((item) => {
        const employee = item.employee
        const checkNumber = assignedNumber(item) || 'pending'
        const calculated = mapPayrollRowToCheckTotals(item)
        const rowKey = getPrintRowKey(item)
        const edit = edits[rowKey] || {}
        const fixedDate = recordedDate(item) ?? (item.printRequest?.payload ? item.printRequest.payload.pay_date : null)
        const payDate = fixedDate ?? edit.payDate ?? item.paymentDate ?? defaultPayDate
        const canEditAmount = !item.recordedCheck && !item.printRequest?.payload && !item.grouped_company && !calculated.taxMeta?.recorded
        const amountInput = canEditAmount ? edit.amount : undefined
        const totals = amountInput !== undefined && amountInput !== '' && Number(amountInput) >= 0
          ? payrollAmountTotals(calculated, Number(amountInput)) : calculated
        const checkAmount = totals.netPay
        const adjustment = totals.taxSnapshot?.netAdjustment
        const readinessErrors = rowErrors.get(rowKey) || []
        const taxWarnings = paTaxWarnings(item)
        const fullName = item.fullName || getFullName(employee)
        const original = originalClaims.find(claim=>claim.requestId===item.printRequest?.requestId)
        const stockMode = original ? 'original' : item.recordedCheck || item.printRequest?.payload ? 'copy' : 'draft'
        return (
          <div key={rowKey} className="dashboard-selected-check-page" data-check-number-pending={checkNumber === 'pending' ? 'true' : undefined} data-print-request-id={item.printRequest?.requestId} data-native-print-ready={!reserveReadOnly && !item.nativePrintBlocked && item.printRequest?.outcome !== 'canceled' && (item.recordedCheck || item.printRequest?.reservation?.status === 'printing') ? 'true' : 'false'}>
            <div className="no-print mx-auto my-4 grid max-w-[215.9mm] gap-3 rounded-lg border border-slate-700 bg-[#07111f] p-3 text-white md:grid-cols-[1fr_160px_160px]">
              <div className="min-w-0 self-center truncate text-sm font-semibold">
                {checkNumber === 'pending' ? 'Check' : `Check #${checkNumber}`} · {fullName}
              </div>
              <label className="block text-xs font-semibold text-slate-300">
                Date
                <input
                  type="date" required aria-label={`Date for ${fullName}`}
                  value={payDate} disabled={locked || fixedDate !== null}
                  onInput={(event) => updateDates(event.currentTarget.value, rowKey)}
                  className="mt-1 w-full rounded-lg border border-slate-700 bg-[#0b1220] px-3 py-2 text-sm text-white outline-none transition [color-scheme:dark] focus:border-cyan-500 disabled:opacity-60"
                />
              </label>
              <label className="block text-xs font-semibold text-slate-300">
                Amount
                <input
                  type="number" step="0.01" min="0" disabled={locked || !canEditAmount} readOnly={!canEditAmount}
                  value={amountInput ?? Number(checkAmount || 0).toFixed(2)}
                  onChange={(event) => {
                    const amount = event.target.value
                    setEdits((previous) => ({ ...previous, [rowKey]: { ...previous[rowKey], amount } }))
                  }}
                  className="mt-1 w-full rounded-lg border border-slate-700 bg-[#0b1220] px-3 py-2 text-sm text-white outline-none transition focus:border-cyan-500 disabled:opacity-60"
                />
              </label>
              {canEditAmount && adjustment != null && (
                <div className="flex flex-wrap items-center gap-2 text-xs text-cyan-100 md:col-span-3">
                  <span>Calculated net ${Number(calculated.netPay).toFixed(2)} · Net adjustment {adjustment > 0 ? '+' : '−'}${Math.abs(adjustment).toFixed(2)} · Taxes unchanged</span>
                  <button type="button" disabled={locked} className="font-semibold underline"
                    onClick={() => setEdits(previous => ({ ...previous, [rowKey]: { ...previous[rowKey], amount:undefined } }))}>
                    Reset amount
                  </button>
                </div>
              )}
              <LastPayrollCheck item={item} history={lastChecks} getFullName={getFullName}/>
              {item.recordedCheck && <p className="text-xs text-slate-300 md:col-span-3">Recorded payment — non-negotiable copy with the saved number, date and amount.</p>}
              {item.recordedCheck?.status === 'printed' && !item.recordedCheck.voided_at && (
                <div className="min-w-0 md:col-span-3">
                  <PayrollReissue client={client} sourceCheckId={item.recordedCheck.id} sourceNumber={checkNumber}
                    largeCheckText={largeCheckText} disabled={printing || reserveReadOnly || loading}
                    onBusyChange={reissueBusyChanged}
                    onResolved={({receipt,canceled,reservation})=>{ if (!canceled) replaceCheck(item,reservation,receipt) }} />
                </div>
              )}
              {readinessErrors.length > 0 && (
                <div role="alert" className="rounded-lg border border-amber-600 bg-amber-950/40 p-3 text-xs text-amber-200 md:col-span-3">
                  <p className="font-semibold">PA payroll calculation needs review.</p>
                  <ul className="mt-1 list-disc pl-4">
                    {readinessErrors.map((message, index) => <li key={index}>{message}</li>)}
                  </ul>
                </div>
              )}
              {taxWarnings.length > 0 && (
                <div role="status" className="rounded-lg border border-amber-600 bg-amber-950/40 p-3 text-xs text-amber-200 md:col-span-3">
                  <p className="font-semibold">PA tax details need review</p>
                  <p className="mt-1">{fixedDate !== null ? 'These notes belong to the original payment. Its saved amounts are preserved.' : 'Payroll uses the currently configured rates. Saving and printing remain available.'}</p>
                  <ul className="mt-1 list-disc pl-4">
                    {taxWarnings.map((message, index) => <li key={index}>{message}</li>)}
                  </ul>
                </div>
              )}
            </div>
            <p className="pending-check-print-message">Use the Print button in the payroll preview to prepare this check before printing. Then confirm the print result.</p>
            {item.grouped_company ? (
              <CompanyPayrollCheck
                largeCheckText={largeCheckText}
                printMode={stockMode} originalPrintPermit={original?.permit}
                companyName={fullName} groupedItems={item.grouped_items || []} totals={totals}
                periodStart={week.startText} periodEnd={week.endText}
                checkNumber={checkNumber} payDate={payDate || item.paymentDate} checkAmount={checkAmount}
              />
            ) : (
              <PayrollCheck
                largeCheckText={largeCheckText}
                printMode={stockMode} originalPrintPermit={original?.permit}
                employee={employee} fullName={fullName} totals={totals}
                periodStart={week.startText} periodEnd={week.endText}
                checkNumber={checkNumber} payDate={payDate || item.paymentDate} checkAmount={checkAmount}
              />
            )}
          </div>
        )
      })}
    </div>
  )
}
