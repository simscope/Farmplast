import React from 'react'
import { createRoot } from 'react-dom/client'
import PayrollPrintDocument from '../../src/components/payroll/PayrollPrintDocument'
import '../../src/index.css'
import '../../src/components/payroll/PayrollCheck.css'

const worker = (number, name) => ({
  employee:{ id:`20000000-0000-4000-8000-00000000000${number}`, first_name:name, employee_number:number, employer_form:'W2', pay_type:'hourly' },
  paymentDate:'2026-12-28', checkTotals:{ mainHours:40, mainLabor:800, totalLabor:800, employeeTaxNum:100, netPay:700, rows:[] },
})
const individual = worker(1,'Individual'), first = worker(2,'First')
const grouped = [worker(3,'Alpha'),worker(4,'Beta')]
const rows = [individual,first,{
  fullName:'Synthetic company', grouped_company:true, grouped_items:grouped, paymentDate:'2026-12-28',
  checkTotals:{ mainHours:80, mainLabor:1600, totalLabor:1600, employeeTaxNum:200, netPay:1400, rows:[] },
},{
  ...worker(5,'Saved'), print_check_number:16000, recordedCheck:{ id:'saved', check_number:16000, status:'printed' },
}]
// UTC Tuesday, still Monday evening in New York. The test browser uses a third time zone.
const previous = { printed_at:'2026-12-22T02:45:00Z', period_start:'2026-12-14', period_end:'2026-12-20', time_source:'printed' }
const params = new URLSearchParams(location.search)
const unfinished = params.has('unfinished')
const history = [
  unfinished ? {
    printed_at:'2026-12-18T17:09:57Z', period_start:'2026-12-07', period_end:'2026-12-13',
    employee_id:individual.employee.id,check_number:15991,check_amount:1065,employee_amount:489,is_grouped:true,time_source:'printed',
  } : { ...previous,employee_id:individual.employee.id,check_number:15991,check_amount:1234.56,employee_amount:1234.56,is_grouped:false },
  ...grouped.map(({employee},i)=>({ ...previous,employee_id:employee.id,check_number:15992,check_amount:900,employee_amount:i ? 500 : 400,is_grouped:true })),
]

// The individual now has a separate draft, but was the second worker on a company check.
function companyAttempt(number,claimed,start,end) {
  const owner = rows[3].employee.id
  return {
    request_id:crypto.randomUUID(),kind:'payroll',check_number:number,status:'printing',original_print_claimed_at:claimed,
    payload:{
      employee_id:owner,pay_period_start:start,pay_period_end:end,net_pay:1048,
      payments:[{employee_id:owner,net_pay:712},{employee_id:individual.employee.id,net_pay:336}],
      display:{row:{fullName:'Prior company',grouped_company:true}},
    },
  }
}
const pending = unfinished ? [
  companyAttempt(15993,'2026-12-24T17:52:35Z','2026-12-14','2026-12-20'),
  companyAttempt(15994,'2026-12-19T14:00:00Z','2026-11-30','2026-12-06'),
  companyAttempt(15995,null,'2026-12-21','2026-12-27'),
  ...[15996,15997].map(number=>({request_id:crypto.randomUUID(),kind:'payroll',check_number:number,status:'reserved',payload:null})),
] : []
// The preview RPC returns only the latest claimed attempt, separately from the confirmed check.
if (unfinished) history.push({
  printed_at:pending[0].original_print_claimed_at,period_start:'2026-12-14',period_end:'2026-12-20',
  employee_id:individual.employee.id,check_number:15993,check_amount:1048,employee_amount:336,is_grouped:true,time_source:'attempted',
})

const calls = window.fixtureCalls = []
let failNext = params.has('retry')
let lastNumber = 16000
const client = {
  from(table) {
    if (table !== 'check_print_reservations') throw Error('Unexpected table')
    return {
      select(){ return this }, order(){ return this }, range(){ return this }, eq(){ return this }, in(){ return this },
      abortSignal(){ return { data:pending,error:null } },
    }
  },
  async rpc(name,args) {
    calls.push({ name,args })
    if (name === 'reserve_check_number') return { data:{
      request_id:args.p_request_id, check_number:++lastNumber, kind:'payroll', status:'reserved',
    },error:null }
    if (name === 'get_payroll_preview_history') {
      if (failNext) { failNext = false; return { data:null,error:{message:'Synthetic interruption'} } }
      return { data:history.filter(row=>args.p_employee_ids.includes(row.employee_id)).reverse(),error:null }
    }
    throw Error('Unexpected RPC ' + name)
  },
}
createRoot(document.getElementById('root')).render(<PayrollPrintDocument client={client} rows={rows}
  week={{startText:'2026-12-21',endText:'2026-12-27'}} defaultPayDate="2026-12-28" getFullName={person=>person.first_name}/>)
