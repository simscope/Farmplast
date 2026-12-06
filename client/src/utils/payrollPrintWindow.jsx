import React from 'react'
import { createRoot } from 'react-dom/client'
import PayrollPrintDocument from '../components/payroll/PayrollPrintDocument'

export function createPayrollPrintWindow() {
  const target=window.open('', '_blank')
  if (!target) throw Error('Popup blocked. Allow popups for this site and try printing again.')
  target.document.open()
  target.document.write('<!doctype html><html><head><meta charset="utf-8"><title>Payroll checks</title></head><body><div id="print-root">Preparing payroll checks...</div></body></html>')
  target.document.close()
  return target
}

export function renderPayrollPrintWindow(target, props) {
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
