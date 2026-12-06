import React, { useEffect, useRef, useState } from 'react'
import { createRoot } from 'react-dom/client'
import { flushSync } from 'react-dom'
import { Printer, X } from 'lucide-react'
import { supabase } from '../../lib/supabase'
import { archivedCheckView } from '../../utils/archivedCheckDetails'
import { loadPrintedCheckDetails } from '../../utils/printedCheckArchive'
import { loadManualCheck, isManualCheckVoid } from '../../utils/manualCheckPersistence'
import PayrollCheck from './PayrollCheck'
import CompanyPayrollCheck from './CompanyPayrollCheck'
import micrFontUrl from '../../assets/fonts/MICRE13B.ttf'
import './PayrollCheck.css'

const money = value => Number(value).toLocaleString('en-US', {style:'currency', currency:'USD'})

export function ArchivedCheckPreview({ view, preloadedMicrFont = false }) {
  const label = view.voided ? 'VOID' : view.pending ? 'PRINT RESULT PENDING' : view.draft ? 'DRAFT' : ''
  if (!view.payDate) return <p className="p-6 text-slate-200">Исходная дата чека не сохранилась. Сохранённые суммы показаны выше.</p>
  return <div className="archived-check-preview" style={{position:'relative', width:'215.9mm', height:'279.4mm', background:'white', color:'black', overflow:'hidden'}}>
    {view.grouped
      ? <CompanyPayrollCheck {...view.bankProps} preloadedMicrFont={preloadedMicrFont}/>
      : <PayrollCheck {...view.bankProps} preloadedMicrFont={preloadedMicrFont}/>}
    {label && (view.kind === 'manual' ? [0, 1, 2] : [0]).map(copy => <div key={copy} aria-label={`${label} check preview`} style={{position:'absolute', top:`${copy * 88.9}mm`, left:0, right:0, height:view.kind === 'manual' ? '88.9mm' : '279.4mm', display:'flex', alignItems:'center', justifyContent:'center', pointerEvents:'none'}}>
      <span style={{transform:'rotate(-18deg)', border:`6px solid ${view.voided ? '#b91c1c' : '#64748b'}`, color:view.voided ? '#b91c1c' : '#64748b', opacity:0.65, fontSize:view.pending ? '35px' : '70px', fontWeight:900, padding:'8px 22px', letterSpacing:'3px'}}>{label}</span>
    </div>)}
  </div>
}

async function printFont(target, signal) {
  const response = await fetch(micrFontUrl, {signal})
  if (!response.ok) throw Error('Не удалось загрузить шрифт чека. Повторите печать.')
  const font = await new FontFace('MICR E13B', await response.arrayBuffer(), {weight:'400'}).load()
  if (!target.closed) target.document.fonts.add(font)
}

export default function ArchivedCheckDetails({ check, onClose, client = supabase }) {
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
    loadPrintedCheckDetails(client, archiveId, {signal:controller.signal}).then(detail => {
      if (active) setView(archivedCheckView(detail))
    }).catch(failure => { if (active) setError(failure.message || 'Не удалось открыть чек из архива.') })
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
    if (printBusy.current || !view?.canPrint) return
    const target = window.open('', '_blank')
    if (!target) { setError('Разрешите всплывающие окна для повторной печати.'); return }
    printBusy.current = true; setPrinting(true); setError('')
    const controller = new AbortController()
    let root, timeout, closedPoll
    try {
      target.document.open()
      target.document.write('<!doctype html><html><head><meta charset="utf-8"><title>Saved check</title><style>@page{size:215.9mm 279.4mm;margin:0}html,body{margin:0;padding:0;background:white;color:black}</style></head><body><div id="archived-check-print">Подготовка чека...</div></body></html>')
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
            throw Error('Чек аннулирован. Повторная печать недоступна.')
          }
        }
        return archivedCheckView(detail)
      })()
      const limit = new Promise((_, reject) => { timeout = setTimeout(() => reject(Error('Подготовка чека заняла слишком много времени. Повторите попытку.')), 20000) })
      const closed = new Promise((_, reject) => { closedPoll = setInterval(() => { if (target.closed) reject(Error('Окно печати закрыто.')) }, 100) })
      const fresh = await Promise.race([prepared, limit, closed])
      setView(fresh)
      if (!fresh.canPrint || fresh.checkNumber !== view.checkNumber || fresh.amount !== view.amount || fresh.payDate !== view.payDate) throw Error('Статус чека изменился. Проверьте актуальные данные перед повторной печатью.')
      if (target.closed) return
      flushSync(() => root.render(<ArchivedCheckPreview view={fresh} preloadedMicrFont/>))
      target.focus(); target.print()
    } catch (failure) {
      setError(failure.message || 'Не удалось повторно распечатать чек.')
      if (!target.closed) { root?.unmount(); target.close() }
    } finally {
      controller.abort(); clearTimeout(timeout); clearInterval(closedPoll)
      printBusy.current = false; setPrinting(false)
    }
  }

  return <div data-archived-check-dialog className="fixed inset-0 z-[1200] flex items-center justify-center bg-black/80 p-2 sm:p-4" onKeyDown={keyDown}>
    <style>{'@media print{[data-archived-check-dialog]{display:none!important}}'}</style>
    <section ref={dialog} role="dialog" aria-modal="true" aria-labelledby="archived-check-title" className="flex max-h-[96vh] w-full max-w-6xl flex-col overflow-hidden rounded-2xl border border-slate-700 bg-[#07111f] text-white shadow-2xl">
      <header className="flex shrink-0 flex-wrap items-center justify-between gap-3 border-b border-slate-800 px-4 py-4">
        <div><h2 id="archived-check-title" className="text-lg font-bold">Чек №{view?.checkNumber || check?.check_number}</h2>
          <p className="mt-1 text-xs text-slate-300">{view ? `${view.kind === 'manual' ? 'Ручной чек' : 'Зарплатный чек'} · ${view.voided ? 'Аннулирован' : ({printing:'Печать не подтверждена',printed:'Сохранён',void:'Аннулирован',draft:'Старый черновик',reprint:'Повторная печать'})[view.row.status] || view.row.status}` : 'Загрузка данных чека...'}</p>
        </div>
        <div className="flex gap-2">
          {view?.canPrint && <button type="button" disabled={printing || loading} onClick={reprint} className="inline-flex items-center gap-2 rounded-lg bg-cyan-600 px-4 py-2 text-sm font-semibold disabled:opacity-50"><Printer size={16}/>{printing ? 'Подготовка...' : 'Распечатать повторно'}</button>}
          <button type="button" aria-label="Закрыть чек" disabled={printing} onClick={onClose} className="rounded-lg border border-slate-600 px-3 py-2 text-sm disabled:opacity-50"><X size={18}/></button>
        </div>
      </header>
      <div className="overflow-y-auto">
        {error && <p role="alert" className="border-b border-red-600/40 bg-red-950/30 px-4 py-3 text-sm text-red-200">{error}</p>}
        {loading && <p role="status" className="p-6 text-sm text-slate-300">Загрузка сохранённых данных...</p>}
        {!loading && !view && <button type="button" onClick={() => setRevision(value => value + 1)} className="m-4 rounded border border-slate-500 px-4 py-2 text-sm">Загрузить чек повторно</button>}
        {view && <>
          <dl className="grid grid-cols-2 gap-3 border-b border-slate-700 px-4 py-4 text-sm sm:grid-cols-4">
            <div><dt className="text-xs text-slate-400">Получатель</dt><dd className="mt-1 font-semibold">{view.payee}</dd></div>
            <div><dt className="text-xs text-slate-400">Дата чека</dt><dd className="mt-1">{view.payDate || 'Не сохранилась'}</dd></div>
            <div><dt className="text-xs text-slate-400">Сумма</dt><dd className="mt-1 font-semibold">{money(view.amount)}</dd></div>
            <div><dt className="text-xs text-slate-400">Номер чека</dt><dd className="mt-1 font-semibold">{view.checkNumber}</dd></div>
          </dl>
          {view.pending && <p className="border-b border-amber-600/40 bg-amber-950/30 px-4 py-3 text-sm text-amber-100">Результат печати ещё не подтверждён. Вернитесь к списку, чтобы подтвердить печать и сохранить чек. Его номер и данные сохранены до подтверждения.</p>}
          {view.voided && <p role="status" className="border-b border-red-600/40 bg-red-950/30 px-4 py-3 text-sm text-red-200">Чек аннулирован. Его номер остаётся в истории и не используется повторно.</p>}
          {view.kind === 'payroll' && !view.frozen && <p className="border-b border-slate-700 px-4 py-3 text-xs text-slate-300">Для этого старого чека не сохранилась подробная расчётная часть. Показаны сохранённые суммы.</p>}
          <div className="overflow-x-auto bg-slate-800 p-2 sm:p-4"><div className="mx-auto w-fit"><ArchivedCheckPreview view={view}/></div></div>
        </>}
      </div>
    </section>
  </div>
}
