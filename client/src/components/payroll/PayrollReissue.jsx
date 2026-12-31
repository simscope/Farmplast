import { useEffect, useRef, useState } from 'react'
import { createRoot } from 'react-dom/client'
import { flushSync } from 'react-dom'
import { RefreshCw } from 'lucide-react'
import { usePayrollReserveReadOnly, getPayrollReserveReadOnly } from '../../context/usePayrollReserveReadOnly'
import { archivedCheckView } from '../../utils/archivedCheckDetails'
import { loadPrintedCheckDetails } from '../../utils/printedCheckArchive'
import {
  createCheckPrintRequest, stagePayrollReissue, claimOriginalCheckPrints, printClaimedCheckOriginals,
  confirmCheckPrinted, cancelCheckPrint,
} from '../../utils/checkPrintReservations'
import { prepareMicrFont } from '../../utils/prepareMicrFont'
import CompanyPayrollCheck from './CompanyPayrollCheck'
import PayrollCheck from './PayrollCheck'
import PrintResultPanel from './PrintResultPanel'

const money = new Intl.NumberFormat('en-US', {style:'currency',currency:'USD'})
const button = 'rounded-lg border border-slate-500 px-3 py-2 text-sm font-semibold hover:bg-slate-800 disabled:opacity-50'

async function loadSource(client, requestId, checkId, number) {
  const key = checkId ? `payroll:${checkId}` : `reservation:${requestId}`
  const detail = await loadPrintedCheckDetails(client,key)
  const { row, reservation } = detail
  if (row.kind !== 'payroll' || row.check_number !== number ||
    (checkId ? row.status !== 'printed' || row.check_id !== checkId : row.status !== 'printing') ||
    (requestId && row.request_id !== requestId)) throw Error('This check changed. Reopen Printed checks to review it.')
  const frozen = reservation?.payload?.display?.row
  if (!frozen) throw Error('Reissue unavailable. The original payroll snapshot was not saved for this check.')
  const source = createCheckPrintRequest('payroll',reservation)
  if (checkId ? source.receipt?.check.id !== checkId : source.outcome || reservation.status !== 'printing') {
    throw Error('Resolve the previous print result before replacing this check.')
  }
  const fullName = frozen.fullName || [frozen.employee?.first_name,frozen.employee?.last_name].filter(Boolean).join(' ')
  if (!fullName && !(frozen.employee?.employer_form === 'Other' && frozen.employee.company_name)) {
    throw Error('The original payee could not be verified.')
  }
  // Use the payee frozen in the print, even if the live employee was renamed.
  return archivedCheckView(detail)
}

function checkWindow(target) {
  if (target.closed) throw Error('The print window closed. Check the print result before continuing.')
  if (getPayrollReserveReadOnly()) throw Error('Payroll reserve is read only. Printing is unavailable.')
}

async function printReplacement(target,client,view,attempt,largeCheckText) {
  target.document.open()
  target.document.write('<!doctype html><html><head><meta charset="utf-8"><title>Replacement payroll check</title><style>@page{size:215.9mm 279.4mm;margin:0}html,body{margin:0;padding:0;background:white;color:black}</style></head><body><div id="replacement">Preparing replacement…</div></body></html>')
  target.document.close()
  const base = target.document.createElement('base')
  base.href = document.baseURI
  target.document.head.prepend(base)
  const root = createRoot(target.document.getElementById('replacement'))
  target.addEventListener('pagehide',()=>root.unmount(),{once:true})
  target.focus()
  const {request,reason} = attempt
  const Check = view.grouped ? CompanyPayrollCheck : PayrollCheck
  const render = permit => {
    if (!target.closed) flushSync(()=>root.render(<Check {...view.bankProps} checkNumber={String(request.reservation.check_number)}
      largeCheckText={largeCheckText} printMode={permit ? 'original' : 'copy'} originalPrintPermit={permit}/>))
  }
  await prepareMicrFont(target)
  checkWindow(target)
  const staged = await stagePayrollReissue(client,request,view.detail.reservation,reason)
  checkWindow(target)
  if (staged.original_print_claimed_at) throw Error('This replacement already had a print attempt. Check the result below.')
  render()
  // Force layout of the copy before consuming the one-time permission.
  if (!target.document.querySelector('.payroll-check-stock')?.offsetWidth) throw Error('Unable to lay out this check for printing.')
  const claims = await claimOriginalCheckPrints(client,[request])
  printClaimedCheckOriginals(target,claims,{
    renderOriginal: ([claim])=>render(claim.permit), renderCopy:()=>render(), isReadOnly:getPayrollReserveReadOnly,
  })
}

// Remount the form when a payroll row adopts a replacement number.
export default function PayrollReissue(props) {
  return <ReissueForm key={props.sourceNumber} {...props}/>
}

function ReissueForm({client,sourceRequestId,sourceCheckId,sourceNumber,largeCheckText,disabled,onBusyChange,onStaged,onResolved,onPrepared}) {
  const readOnly = usePayrollReserveReadOnly()
  const [view,setView] = useState(null)
  const [reason,setReason] = useState('Paper jam')
  const [checked,setChecked] = useState(false)
  const [error,setError] = useState('')
  const [working,setWorking] = useState(false)
  const [pending,setPending] = useState(null)
  const attempt = useRef(null), busy = useRef(false), popup = useRef(null)
  const locked = disabled || readOnly || working
  const begin = () => {
    if (locked || busy.current || getPayrollReserveReadOnly()) return false
    busy.current = true
    setWorking(true)
    setError('')
    onBusyChange?.(true)
    return true
  }
  const stop = () => {
    busy.current = false
    setWorking(false)
    onBusyChange?.(false)
  }
  function closePopup() {
    if (popup.current && !popup.current.closed) popup.current.close()
    popup.current = null
  }
  useEffect(()=>closePopup,[])

  async function review() {
    if (!begin()) return
    try { setView(await loadSource(client,sourceRequestId,sourceCheckId,sourceNumber)) }
    catch (failure) { setError(failure.message || 'Unable to verify this payroll check.') }
    finally { stop() }
  }

  async function print(event) {
    if (!checked || !view || !begin()) return
    const host = event.currentTarget.ownerDocument.defaultView
    const target = host.open('','_blank')
    if (!target) { setError('Allow pop-ups to print the replacement.'); stop(); return }
    popup.current = target
    if (!attempt.current || attempt.current.reason !== reason) {
      attempt.current = {request:createCheckPrintRequest('payroll'),reason}
    }
    const {request} = attempt.current
    let printError = ''
    try {
      await printReplacement(target,client,view,attempt.current,largeCheckText)
    } catch (failure) {
      closePopup()
      printError = failure.message || 'Unable to print the replacement. Review Printed checks before trying again.'
      setError(printError)
    } finally {
      stop()
      if (request.reservation?.status === 'printing') {
        // In a batch, the row itself takes over confirmation. Otherwise keep
        // the result here until explicitly saved or canceled by the operator.
        if (onStaged) {
          try { onStaged(request.reservation,printError,request.printDialogObserved) }
          catch (failure) { setError(failure.message); setPending(request) }
        } else {
          setPending(request)
          onPrepared?.(request.reservation)
        }
      }
    }
  }

  async function settle(printed) {
    if (!pending || !begin()) return
    try {
      closePopup()
      const receipt = printed ? await confirmCheckPrinted(client,pending) : null
      if (!printed) await cancelCheckPrint(client,pending)
      attempt.current = null
      setPending(null); setChecked(false); setView(null)
      onResolved?.({receipt,canceled:!printed,reservation:pending.reservation})
    } catch (failure) { setError(failure.message || 'Check the print result and retry the same choice.') }
    finally { stop() }
  }

  if (pending) return <div className="w-full">
    <p className="mb-1 text-sm text-amber-100">Replacement #{pending.reservation.check_number} for #{sourceNumber} · {view.payee} · {money.format(view.amount)}</p>
    <PrintResultPanel items={[{requestId:pending.requestId,checkNumber:pending.reservation.check_number,label:view.payee,
      outcome:pending.outcome,canConfirm:Boolean(pending.reservation.original_print_claimed_at),
      reviewPaper:Boolean(pending.reservation.original_print_claimed_at && !pending.printDialogObserved && !pending.outcome)}]}
      busy={locked} error={error} onPrinted={()=>settle(true)} onCanceled={()=>settle(false)}/>
  </div>
  return <div className={view || error ? 'w-full' : ''}>
    {!view ? <button type="button" className={button+' inline-flex items-center gap-2 text-cyan-200'} disabled={locked} onClick={review}>
      <RefreshCw size={15}/>Reissue check
    </button> : <section aria-label="Reissue payroll check" className="rounded-lg border border-amber-400/40 bg-slate-900 p-4 text-sm text-white">
      <h3 className="font-bold">Replace check #{sourceNumber} · {view.payee} · {money.format(view.amount)}</h3>
      <p className="mt-1 text-xs text-slate-200">Pay date {view.payDate} · Period {view.row.period_start} – {view.row.period_end}</p>
      <p className="mt-2 text-xs text-amber-100">A new number will use the same payee, amount, date and pay stub.
        {sourceCheckId ? ' Saving the replacement voids the old check in Farmplast and keeps the existing payment.' : ' Preparing the replacement permanently cancels this unfinished number.'}
        {' '}Farmplast does not stop payment at the bank.</p>
      <label className="mt-3 flex flex-wrap items-center gap-2 text-sm">Reason
        <select className="rounded-lg border border-slate-500 bg-slate-950 p-2" value={reason} disabled={locked} onChange={e=>setReason(e.target.value)}>
          <option>Paper jam</option><option>Misaligned print</option><option>Damaged check</option><option>Printer failure</option>
        </select>
      </label>
      <label className="mt-3 flex items-start gap-2 text-sm">
        <input className="mt-1" type="checkbox" checked={checked} disabled={locked} onChange={e=>setChecked(e.target.checked)}/>
        I confirm the print queue is clear and the previous check was never delivered or deposited and cannot be used.
      </label>
      <div className="mt-3 flex flex-wrap gap-2">
        <button type="button" className="rounded-lg bg-cyan-600 px-3 py-2 font-semibold hover:bg-cyan-500 disabled:opacity-50" disabled={!checked || locked} onClick={print}>Print replacement</button>
        <button type="button" className={button} disabled={locked} onClick={()=>{setView(null);setChecked(false);setError('')}}>Back</button>
      </div>
    </section>}
    {error && <p role="alert" className="mt-2 text-sm text-amber-200">{error}</p>}
  </div>
}
