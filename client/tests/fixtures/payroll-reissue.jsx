// The runner supplies an in-memory database and intercepts printing before this page loads.
import React from 'react'
import { createRoot } from 'react-dom/client'
import ArchivedCheckDetails from '../../src/components/payroll/ArchivedCheckDetails'
import PayrollPrintDocument from '../../src/components/payroll/PayrollPrintDocument'
import '../../src/index.css'

const { admin, archived, pending, week } = window.reissueFixture
const client = {
  auth: { getSession: async () => ({ data: { session: { user: { id: admin } } } }) },
  rpc: window.fixtureRpc,
  from(table) {
    if (table !== 'check_print_reservations') throw Error(`Unexpected table ${table}`)
    return {
      select() { return this }, in() { return this }, order() { return this },
      range() { return this }, eq() { return this },
      abortSignal() { return window.fixtureRpc('pending') },
    }
  },
}

const root = createRoot(document.getElementById('root'))
if (archived) {
  root.render(<ArchivedCheckDetails client={client} check={archived} onClose={() => root.unmount()}/>)
} else {
  // A later change to current pay data must never affect a replacement.
  const current = { ...pending, fullName:'Current name', paymentDate:'2026-12-15', checkTotals:{...pending.checkTotals, netPay:5000} }
  root.render(<PayrollPrintDocument client={client} rows={[current]} week={week} defaultPayDate={current.paymentDate}
    getFullName={worker => [worker.first_name, worker.last_name].join(' ')} />)
}
