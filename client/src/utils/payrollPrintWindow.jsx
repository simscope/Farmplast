import React from 'react'
import { createRoot } from 'react-dom/client'
import PayrollPrintDocument from '../components/payroll/PayrollPrintDocument'

const displayDate = value => value.replace(/^(\d{4})-(\d{2})-(\d{2})$/, '$2/$3/$1')

export function createPayrollPrintWindow(week) {
  const target=window.open('', '_blank')
  if (!target) throw Error('Popup blocked. Allow popups for this site and try printing again.')
  target.document.open()
  target.document.write(`<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
    <title>Payroll checks</title></head><body><div id="print-root">
      <main style="max-width:32rem;margin:10vh auto;padding:1.5rem;background:#07111f;color:white;border-radius:12px;font:16px/1.5 system-ui">
        <h1 style="font-size:1.25rem;margin:0">Payroll checks</h1>
        <div id="pay-period" style="color:#a5f3fc"></div>
        <p id="preparation-status" role="status" style="overflow-wrap:anywhere">Preparing payroll checks...</p>
        <button type="button" style="cursor:pointer;background:#155e75;color:white;border:1px solid #22d3ee;border-radius:8px;padding:8px 20px;font:inherit">Close</button>
      </main>
    </div></body></html>`)
  target.document.close()
  if (week?.startText && week?.endText) {
    target.document.getElementById('pay-period').textContent = `Pay period ${displayDate(week.startText)} – ${displayDate(week.endText)}`
  }
  target.document.querySelector('#print-root button').addEventListener('click', () => target.close())
  return target
}

// Keep failures visible in the foreground tab. Never interpolate server text into HTML.
export function showPayrollPrintError(target, message) {
  if (!target || target.closed) return
  const status = target.document.getElementById('preparation-status')
  if (!status) return
  status.setAttribute('role', 'alert')
  status.style.color = '#fde68a'
  status.textContent = message
}

export function renderPayrollPrintWindow(target, props) {
  if (target.closed) return
  const base=target.document.createElement('base')
  base.href=document.baseURI
  target.document.head.prepend(base)
  document.querySelectorAll('style,link[rel="stylesheet"]').forEach(node=>target.document.head.appendChild(node.cloneNode(true)))
  const style=target.document.createElement('style')
  style.textContent=`@page {size:215.9mm 279.4mm;margin:0} html,body {margin:0;padding:0;background:white;color:black;-webkit-print-color-adjust:exact;print-color-adjust:exact} #print-root {background:white} .dashboard-selected-check-page {page-break-after:always;break-after:page} .dashboard-selected-check-page:last-child {page-break-after:auto;break-after:auto}`
  target.document.head.appendChild(style)
  createRoot(target.document.getElementById('print-root')).render(<PayrollPrintDocument {...props} printWindow={target} />)
  target.focus()
}
