// Synthetic data only: no Supabase client, production requests or printer calls.
import React, { useEffect, useState } from 'react'
import { createRoot } from 'react-dom/client'
import { MemoryRouter, Routes, Route } from 'react-router-dom'
import EmployeeDetailsPage from '../../src/pages/EmployeeDetailsPage'
import { AuthContext } from '../../src/context/authContextValue'
import { supabase } from '../../src/lib/supabase'
import PayrollPrintDocument from '../../src/components/payroll/PayrollPrintDocument'
import { hydrateSavedPayrollRows } from '../../src/utils/savedPayrollChecks'
import { createPayrollPrintWindow, renderPayrollPrintWindow } from '../../src/utils/payrollPrintWindow'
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
const hasSaved = ['saved','mixed','mixed-company-pa','partial'].includes(scenario)
const stored=sessionStorage.getItem(`synthetic.payroll.${scenario}`)
const prior=stored ? JSON.parse(stored) : null
const tables = prior?.tables || { check_print_reservations:[],payroll_checks:hasSaved ? [structuredClone(originalCheck)] : [], employee_payments:hasSaved ? [structuredClone(originalPayment)] : [], employees:[savedRow.employee,newRow.employee,paEmployee,...companySources.map(row => row.employee)] }
const activity = prior?.activity || { reserved:0,confirmed:0,metadata:0,calls:[],prints:[],closed:0 }
if(scenario==='actual-card') {
  tables.employees.forEach(employee=>{employee.active=true})
  tables.employee_tax_profiles=[];tables.employee_deductions=[]
  tables.employee_work_logs=[{id:'work-one',employee_id:'new-nj',work_date:'2026-11-23',time_in:'07:00',time_out:'17:00',lunch_hours:0,downtime_hours:0,source:'manual',is_deleted:false}]
}
let nextNumber = prior?.nextNumber || 99000
const free=prior?.free || []
let update=()=>{}
function changed() { sessionStorage.setItem(`synthetic.payroll.${scenario}`,JSON.stringify({tables,activity,nextNumber,free})); update() }
const client = {
  async rpc(name,args) {
    if (name === 'get_payroll_preview_history') return {data:[],error:null}
    activity.calls.push({type:'rpc',name,payload:structuredClone(args)})
    let row=tables.check_print_reservations.find(item=>item.request_id===args.p_request_id)
    let data,error=null
    if(name==='reserve_check_number') {
      if(!row) {
        row={request_id:args.p_request_id,kind:args.p_kind,check_number:scenario==='missing-number' ? null : ++nextNumber,status:'reserved',payload:null,receipt:null,created_at:'2026-12-05T17:00:00Z',created_by:'synthetic-user',original_print_attempt:null,original_print_claimed_at:null}
        tables.check_print_reservations.push(row);activity.reserved++
      }
      data=row
    } else if(name==='stage_check_print_v2') {
      if (scenario==='other-operator' && activity.calls.filter(call=>call.name===name).length===1) {
        changed()
        return {data:null,error:{code:'23514',message:'Another print session has already reserved this payroll period'}}
      }
      if (scenario==='stale-draft') {
        row.status='canceled'
        changed()
        return {data:null,error:{code:'55000',message:'This reservation was canceled and cannot be printed'}}
      }
      if(row.status==='canceled') throw Error('Canceled request')
      row.status='printing';row.payload ||= structuredClone(args.p_payload);data=row
      if(scenario==='stage-loss' && activity.calls.filter(call=>call.name===name).length===1) error={message:'Synthetic stage response was lost. No native print happened.'}
    } else if(name==='claim_check_original_print_batch') {
      const pairs=args.p_requests.map(attempt=>({attempt,reservation:tables.check_print_reservations.find(value=>value.request_id===attempt.request_id)}))
      if(pairs.some(({reservation})=>!reservation || reservation.status!=='printing' || reservation.original_print_claimed_at)) data={granted:false,permits:[]}
      else {
        pairs.forEach(({attempt,reservation})=>{reservation.original_print_attempt=attempt.attempt_id;reservation.original_print_claimed_at='2026-12-05T17:01:00Z'})
        data={granted:true,permits:pairs.map(({attempt,reservation})=>({granted:true,attempt_id:attempt.attempt_id,reservation}))}
        if(scenario==='claim-loss') error={message:'Synthetic original claim response was lost. No native print happened.'}
      }
    } else if(name==='confirm_check_printed') {
      if (scenario==='stale-window') {
        row.status='canceled'
        changed()
        return {data:null,error:{code:'55000',message:'Only a staged print can be confirmed'}}
      }
      if(row.status==='canceled') throw Error('Canceled request')
      if(!row.original_print_claimed_at) return {data:null,error:{message:'An original claim is required before confirming printing.'}}
      if(scenario==='partial' && row.payload.employee_id==='company-a' && activity.calls.filter(call=>call.name===name && call.payload.p_request_id===row.request_id).length===1) {
        changed();return {data:null,error:{message:'Synthetic save interruption on second check. Retry the same result.'}}
      }
      if(!row.receipt) {
        const {display,payments,...value}=row.payload
        void display
        const check={id:`check-${row.check_number}`,...structuredClone(value),check_number:row.check_number,status:'printed',printed_at:`${value.pay_date}T17:00:00Z`,created_at:'2026-12-05T17:00:00Z',voided_at:null}
        const savedPayments=payments.map((payment,index)=>({id:`payment-${row.check_number}-${index}`,...structuredClone(payment),period_start:value.pay_period_start,period_end:value.pay_period_end,paid_at:`${value.pay_date}T17:00:00Z`,created_at:'2026-12-05T17:00:00Z'}))
        tables.payroll_checks.push(check);tables.employee_payments.push(...savedPayments)
        row.status='confirmed';row.receipt={kind:'payroll',check,payments:savedPayments};activity.confirmed++;activity.metadata+=payments.length
      }
      data=row.receipt
      if(scenario==='confirm-loss' && activity.calls.filter(call=>call.name===name).length===1) error={message:'Synthetic confirmation response was lost. Retry Printed — save.'}
    } else if(name==='cancel_check_print') {
      if(row?.status==='confirmed') throw Error('Already confirmed')
      if(row && row.status!=='canceled') row.status='canceled'
      data=row
    } else throw Error(`Unexpected synthetic RPC ${name}`)
    changed()
    return {data:structuredClone(data),error}
  },
  from(table) {
    if (!tables[table]) throw Error(`Unexpected synthetic table ${table}`)
    let action = 'select', values, single = false, maximum = Infinity
    const predicates = [], sorting = []
    const query = {
      select() { return query },
      or(){return query},gte(key,value){predicates.push(row=>row[key]>=value);return query},lte(key,value){predicates.push(row=>row[key]<=value);return query},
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

if(scenario==='actual-card') {
  supabase.from=client.from.bind(client);supabase.rpc=client.rpc.bind(client)
  supabase.auth.getSession=async()=>({data:{session:{user:{id:'synthetic-user'}}},error:null})
}

const report = () => ({...structuredClone(activity),checks:structuredClone(tables.payroll_checks),payments:structuredClone(tables.employee_payments),reservations:structuredClone(tables.check_print_reservations),free:[...free]})
const paScenario = ['new-pa','blocked-pa','other-operator','stale-draft','stale-window'].includes(scenario)
const rawRows = scenario==='saved' ? [savedRow] : scenario==='mixed' ? [savedRow,newRow] : scenario==='company' ? [company] : paScenario ? [paRow] : ['mixed-company-pa','partial'].includes(scenario) ? [savedRow,paRow,company] : [newRow]

export default function Fixture() {
  const [rows,setRows]=useState(null)
  const [error,setError]=useState('')
  const [record,setRecord]=useState(report)
  const [epoch,setEpoch]=useState(0)
  useEffect(()=>{update=()=>setRecord(report());return()=>{update=()=>{}}},[])
  useEffect(()=>{
    hydrateSavedPayrollRows(client,week,rawRows,tables.employee_payments)
      .then(value=>{setRows(value);setRecord(report())}).catch(failure=>setError(failure.message))
  },[epoch])
  function targetFor(target) {
    target.print=()=>{
      if (scenario==='blocked-pa') return
      target.dispatchEvent(new Event('beforeprint'))
      activity.prints.push([...target.document.querySelectorAll('.print-payroll-sheet')].map(sheet=>({
        number:sheet.querySelector('.payroll-check-stock')?.dataset.checkNumber,
        mode:sheet.querySelector('.payroll-check-stock')?.dataset.printMode,
        amount:(()=>{
          const el=sheet.querySelector('.payroll-check-amount')
          const stock=el.closest('.payroll-check-stock').getBoundingClientRect(), box=el.getBoundingClientRect()
          const mm=px=>px*25.4/96
          return {text:el.textContent, children:el.childElementCount,
            left:mm(stock.right-box.left), right:mm(stock.right-box.right),
            top:mm(stock.bottom-box.top), bottom:mm(stock.bottom-box.bottom)}
        })(),
        active:target.document.documentElement.dataset.checkOriginalPrintActive || null,
        micr:sheet.querySelector('.payroll-micr')?.textContent.trim(),stock:sheet.querySelector('.payroll-check-stock')?.innerText,
        geometry:[...sheet.querySelectorAll('[data-micr-field]')].map(field=>{
          const line=field.parentElement.getBoundingClientRect(), stock=field.closest('.payroll-check-stock').getBoundingClientRect()
          const box=field.getBoundingClientRect(), style=target.getComputedStyle(field)
          return {pitch:box.width/field.textContent.length, family:style.fontFamily, size:style.fontSize,
            center:stock.bottom-(line.top+line.bottom)/2, right:stock.right-box.right}
        }),
        stubs:[...sheet.querySelectorAll('.payroll-stub-copy')].map(stub=>stub.innerText),
      })))
      target.dispatchEvent(new Event('afterprint'))
      changed()
    }
    return target
  }
  useEffect(()=>{
    if(scenario!=='actual-card') return
    const originalOpen=window.open.bind(window)
    window.open=(...args)=>targetFor(originalOpen(...args))
    return()=>{window.open=originalOpen}
  },[])
  const props={rows,week,defaultPayDate:'2026-12-05',client,getFullName:employee=>employee.first_name,
    recalculateRow:(row,paymentDate)=>({...row,paymentDate,...(row.grouped_company ? {grouped_items:row.grouped_items.map(source=>({...source,paymentDate}))} : {})}),onSaved:()=>setRecord(report())}
  return <>
    <div className="no-print">ISOLATED NUMBER TEST — no database or printer calls.<output data-testid="number-record">{JSON.stringify(record)}</output></div>
    {error && <p role="alert" data-testid="fixture-error">{error}</p>}
    {rows && <div data-testid="fixture-ready">
      {scenario==='actual-card' ? <AuthContext.Provider value={{user:{id:'synthetic-user'},profile:{role:'viewer'},role:'admin'}}><MemoryRouter initialEntries={['/employees/new-nj']}><Routes><Route path='/employees/:id' element={<EmployeeDetailsPage/>}/></Routes></MemoryRouter></AuthContext.Provider> : scenario==='card' ? <button onClick={()=>{const target=targetFor(createPayrollPrintWindow());renderPayrollPrintWindow(target,props)}}>Pay &amp; Print employee card</button>
        : <PayrollPrintDocument key={epoch} {...props} printWindow={targetFor(window)} onClose={()=>{activity.closed++;changed()}} />}
      <button className="no-print" onClick={()=>{setRows(null);setEpoch(value=>value+1)}}>Open another preview</button>
    </div>}
  </>
}

createRoot(document.getElementById('root')).render(<Fixture />)
