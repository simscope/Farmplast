// Synthetic data only: no Supabase client, production requests or printer calls.
import React, { useEffect, useState } from 'react'
import { createRoot } from 'react-dom/client'
import PayrollPrintDocument from '../../src/components/payroll/PayrollPrintDocument'
import { hydrateSavedPayrollRows } from '../../src/utils/savedPayrollChecks'
import { savePrintedPayrollRows } from '../../src/utils/payrollPrint'
import { calculatePaystubDetails, paPayrollCheckFields } from '../../src/utils/payrollTaxSnapshot'
import { verifiedResidence } from './verifiedResidence.mjs'
import '../../src/index.css'
import '../../src/components/payroll/PayrollCheck.css'

const scenario = new URLSearchParams(location.search).get('scenario') || 'new'
const week = { startText:'2026-11-23', endText:'2026-11-29' }
const totals = { mainHours:40, overtimeHours:10, mainLabor:640, overtimeLabor:240, totalLabor:880, employeeTaxNum:160, netPay:720, rows:[] }
const person = (id, name, currentTotals = totals) => ({ employee:{ id, employee_number:id === 'saved-nj' ? 5 : 9002, first_name:name, last_name:'', plant_location:'NJ', employer_form:'W2', pay_type:'hourly', hourly_rate:16, last_check_number:88888 }, fullName:name, paymentDate:'2026-12-05', checkTotals:{ ...currentTotals } })
const savedRow = person('saved-nj','Saved NJ Worker',{ ...totals, totalLabor:5000, employeeTaxNum:500, netPay:4500 })
const newRow = person('new-nj','New NJ Worker')
const companySources = [person('company-a','Company Worker A',{ ...totals, mainLabor:600, overtimeHours:0, overtimeLabor:0, totalLabor:600, employeeTaxNum:100, netPay:500 }), person('company-b','Company Worker B',{ ...totals, mainLabor:600, overtimeHours:0, overtimeLabor:0, totalLabor:600, employeeTaxNum:100, netPay:500 })]
const company = { employee:{ id:'company-group', first_name:'Synthetic Company', employer_form:'Other', company_name:'Synthetic Company' }, fullName:'Synthetic Company', paymentDate:'2026-12-05', grouped_company:true, grouped_items:companySources, checkTotals:{ mainHours:80, mainLabor:1200, overtimeHours:0, overtimeLabor:0, totalLabor:1200, employeeTaxNum:200, netPay:1000, rows:[] } }
const paEmployee = { id:'new-pa', employee_number:9003, first_name:'New PA Worker', plant_location:'PA', employer_form:'W2', pay_type:'one_time', monthly_salary:1000 }
const paDetails = calculatePaystubDetails({ employee:paEmployee, taxProfile:{ pa_tax_settings:{ ...verifiedResidence, resident:true, resident_psd:'410601', resident_eit_rate:1.75, work_psd:'410601', work_eit_rate:0.5, lst_annual:52, lst_prior_withheld:0, opening_year:2026 } }, periodStart:week.startText, periodEnd:week.endText, paymentDate:'2026-12-05' })
const paRow = { employee:paEmployee, fullName:'New PA Worker', paymentDate:'2026-12-05', checkTotals:paPayrollCheckFields(paDetails) }
const originalCheck = { id:'saved-check-12761', employee_id:'saved-nj', check_number:12761, pay_period_start:week.startText, pay_period_end:week.endText, status:'printed', voided_at:null, printed_at:'2026-11-28T17:00:00Z', created_at:'2026-11-28T17:00:00Z', regular_hours:40, overtime_hours:10, regular_labor:640, overtime_labor:240, gross_pay:880, employee_tax:160, rent:0, electric:0, water:0, clean:0, transport:0, net_pay:720, tax_snapshot:null }
const originalPayment = { id:'saved-payment', employee_id:'saved-nj', period_start:week.startText, period_end:week.endText, paid_at:'2026-11-28T17:00:00Z', created_at:'2026-11-28T17:00:00Z', total_labor:880, employee_tax:160, rent:0, electric:0, water:0, clean:0, transport:0, net_pay:720, tax_snapshot:null }
const hasSaved = ['saved','mixed','mixed-company-pa'].includes(scenario)
const tables = { payroll_checks:hasSaved ? [structuredClone(originalCheck)] : [], employee_payments:hasSaved ? [structuredClone(originalPayment)] : [], employees:[savedRow.employee,newRow.employee,paEmployee,...companySources.map(row => row.employee)] }
const activity = { issued:0, confirms:0, calls:[], prints:[], closed:0 }
let nextNumber = 99000
const client = {
  async rpc(name, payload) {
    activity.calls.push({ type:'rpc', name, payload:structuredClone(payload) })
    if (name === 'create_payroll_check') {
      activity.issued++
      const row = { id:`new-check-${++nextNumber}`, check_number:scenario === 'missing-number' ? null : nextNumber, status:'draft', voided_at:null, created_at:'2026-12-05T17:00:00Z' }
      for (const [key,value] of Object.entries(payload)) row[key.slice(2)] = value
      tables.payroll_checks.push(row)
      return { data:structuredClone(row), error:null }
    }
    if (name === 'mark_payroll_check_printed') {
      const row = tables.payroll_checks.find(check => check.id === payload.p_check_id)
      if (!row) throw Error('Synthetic check not found')
      row.status = 'printed'; row.printed_at = '2026-12-05T17:00:00Z'
      return { data:structuredClone(row), error:null }
    }
    throw Error(`Unexpected synthetic RPC ${name}`)
  },
  from(table) {
    if (!tables[table]) throw Error(`Unexpected synthetic table ${table}`)
    let action = 'select', values, single = false, maximum = Infinity
    const predicates = [], sorting = []
    const query = {
      select() { return query },
      eq(key,value) { predicates.push(row => key === 'tax_snapshot' ? JSON.stringify(row[key]) === value : row[key] === value); return query },
      neq(key,value) { predicates.push(row => row[key] !== value); return query },
      in(key,list) { predicates.push(row => list.includes(row[key])); return query },
      is(key,value) { predicates.push(row => (row[key] ?? null) === value); return query },
      order(key,options = {}) { sorting.push([key,options.ascending !== false]); return query },
      limit(value) { maximum = value; return query },
      range(start,end) { if (start) throw Error('Unexpected synthetic archive range'); maximum = end + 1; return query },
      maybeSingle() { single = true; return query },
      single() { single = true; return query },
      abortSignal() { return query },
      update(payload) { action = 'update'; values = payload; return query },
      insert(payload) { action = 'insert'; values = payload; return query },
      then(resolve,reject) {
        try {
          let rows = tables[table].filter(row => predicates.every(predicate => predicate(row)))
          if (sorting.length) rows.sort((a,b) => { for (const [key,ascending] of sorting) { if (a[key] !== b[key]) return (a[key] < b[key] ? -1 : 1) * (ascending ? 1 : -1) } return 0 })
          rows = rows.slice(0,maximum)
          if (action === 'insert') { rows = [{ id:`synthetic-payment-${tables[table].length + 1}`,...structuredClone(values) }]; tables[table].push(...rows) }
          if (action === 'update') rows.forEach(row => Object.assign(row,structuredClone(values)))
          if (action !== 'select') activity.calls.push({ type:action, table, values:structuredClone(values) })
          return Promise.resolve({ data:structuredClone(single ? rows[0] || null : rows), error:null }).then(resolve,reject)
        } catch (error) { return Promise.reject(error).then(resolve,reject) }
      },
    }
    return query
  },
}

const report = () => ({ ...structuredClone(activity), checks:structuredClone(tables.payroll_checks), payments:structuredClone(tables.employee_payments) })
const rawRows = scenario === 'saved' ? [savedRow] : scenario === 'mixed' ? [savedRow,newRow] : scenario === 'company' ? [company] : scenario === 'mixed-company-pa' ? [savedRow,paRow,company] : [newRow]

export default function Fixture() {
  const [rows,setRows] = useState(null)
  const [error,setError] = useState('')
  const [record,setRecord] = useState(report)
  useEffect(() => {
    hydrateSavedPayrollRows(client,week,rawRows,tables.employee_payments)
      .then(value => { setRows(value); setRecord(report()) })
      .catch(failure => setError(failure.message))
  },[])
  const printTarget = {
    document:document,
    requestAnimationFrame:requestAnimationFrame.bind(window),
    print() {
      activity.prints.push([...document.querySelectorAll('.print-payroll-sheet')].map(sheet => ({
        number:sheet.querySelector('.payroll-check-stock')?.children[1]?.textContent.trim(),
        micr:sheet.querySelector('.payroll-micr')?.textContent.trim(),
        stock:sheet.querySelector('.payroll-check-stock')?.innerText,
        stubs:[...sheet.querySelectorAll('.payroll-stub-copy')].map(stub => stub.innerText),
      })))
      setRecord(report())
    },
    close() { activity.closed++; setRecord(report()) },
  }
  async function onConfirm(chosenRows) {
    activity.confirms++
    try { await savePrintedPayrollRows(client,week,chosenRows); return chosenRows }
    finally { setRecord(report()) }
  }
  return <>
    <div className="no-print">ISOLATED NUMBER TEST — no database or printer calls.<output data-testid="number-record">{JSON.stringify(record)}</output></div>
    {error && <p role="alert" data-testid="fixture-error">{error}</p>}
    {rows && <div data-testid="fixture-ready"><PayrollPrintDocument rows={rows} week={week} defaultPayDate="2026-12-05" getFullName={employee => employee.first_name} printWindow={printTarget}
      recalculateRow={(row,paymentDate) => ({ ...row,paymentDate,...(row.grouped_company ? { grouped_items:row.grouped_items.map(source => ({ ...source,paymentDate })) } : {}) })} onConfirm={onConfirm} /></div>}
  </>
}

createRoot(document.getElementById('root')).render(<Fixture />)
