// Synthetic data and a fake print target: no Supabase imports, requests or issued checks.
import React, { useState } from 'react'
import { createRoot } from 'react-dom/client'
import PayrollPrintDocument from '../../src/components/payroll/PayrollPrintDocument'
import { getPayrollYtdTotals } from '../../src/utils/payrollYtd'
import '../../src/index.css'
import '../../src/components/payroll/PayrollCheck.css'

const week = { startText: '2026-12-21', endText: '2026-12-27' }
const histories = [{ employee_id: 'test-a', period_start: '2026-12-07', period_end: '2026-12-13', paid_at: '2026-12-18T17:00:00Z', employee_tax: 150, net_pay: 900 }]
const baseTotals = { mainHours: 40, mainLabor: 600, totalLabor: 600, employeeTaxNum: 100, netPay: 500, rows: [] }
const person = { employee: { id: 'test-a', employee_number: 9001, first_name: 'Test', last_name: 'Employee', employer_form: 'W2' }, fullName: 'Test Employee', paymentDate: '2026-12-31', checkTotals: { ...baseTotals, ytdEmployeeTaxes: 250, ytdNetPay: 1400 } }
const company = { employee: { id: 'company-test', employer_form: 'Other', company_name: 'Test Company' }, fullName: 'Test Company', paymentDate: '2026-12-31', checkTotals: { ...baseTotals }, grouped_company: true, grouped_items: [{ ...person, employee: { ...person.employee, id: 'test-b' } }] }

function recalculateRow(item, paymentDate) {
  const ytd = getPayrollYtdTotals(histories, { employeeId: item.employee.id, ...{ periodStart: week.startText, periodEnd: week.endText }, paymentDate })
  return {
    ...item, paymentDate,
    checkTotals: { ...item.checkTotals, ytdEmployeeTaxes: ytd.priorYtdEmployeeTaxes + 100, ytdNetPay: ytd.priorYtdNetPay + 500 },
    ...(item.grouped_company ? { grouped_items: item.grouped_items.map((source) => recalculateRow(source, paymentDate)) } : {}),
  }
}

const initialRows=[person,company]

export default function Fixture({ targetWindow = window }) {
  const [record, setRecord] = useState({ saves: 0, prints: 0, rows: [], native:[] })
  const fail = new URLSearchParams(location.search).has('fail')
  const [printTarget] = useState(() => ({
    document: targetWindow.document,
    requestAnimationFrame: targetWindow.requestAnimationFrame.bind(targetWindow),
    addEventListener:targetWindow.addEventListener.bind(targetWindow),
    removeEventListener:targetWindow.removeEventListener.bind(targetWindow),
    sessionStorage:targetWindow.sessionStorage,
    print() {
      targetWindow.dispatchEvent(new Event('beforeprint'))
      const native=[...targetWindow.document.querySelectorAll('.payroll-check-stock')].map(stock=>({number:stock.dataset.checkNumber,mode:stock.dataset.printMode,micr:stock.querySelector('.payroll-micr')?.textContent || null}))
      setRecord((previous) => ({ ...previous, prints: previous.prints + 1,native:[...previous.native,native] }))
      targetWindow.dispatchEvent(new Event('afterprint'))
    },
    close() {},
  }))
  const [client]=useState(()=>{
    const reservations=[],checks=[]
    const journal=()=>setRecord(previous=>({...previous,saves:checks.length,rows:reservations.filter(row=>row.payload).map(({payload})=>({employee:payload.employee_id,date:payload.pay_date,childDates:payload.display.row.grouped_items?.map(source=>source.paymentDate),ytd:payload.display.row.checkTotals.ytdEmployeeTaxes}))}))
    return {
      from(table) {
        const predicates=[];let single=false
        const query={select(){return this},eq(key,value){predicates.push(row=>row[key]===value);return this},in(key,values){predicates.push(row=>values.includes(row[key]));return this},is(key,value){predicates.push(row=>(row[key]??null)===value);return this},order(){return this},range(){return this},maybeSingle(){single=true;return this},then(resolve){const values=(table==='check_print_reservations' ? reservations : checks).filter(row=>predicates.every(test=>test(row)));return Promise.resolve({data:structuredClone(single ? values[0]||null : values),error:null}).then(resolve)}}
        return query
      },
      async rpc(name,args) {
        let reservation=reservations.find(row=>row.request_id===args.p_request_id)
        if(name==='reserve_check_number') {
          if(!reservation) {reservation={request_id:args.p_request_id,kind:'payroll',check_number:99001+reservations.length,status:'reserved',payload:null,receipt:null,original_print_attempt:null,original_print_claimed_at:null};reservations.push(reservation)}
        } else if(name==='stage_check_print_v2') {
          if(fail) return {data:null,error:Error('Simulated staging failure')}
          reservation.status='printing';reservation.payload=structuredClone(args.p_payload)
        } else if(name==='claim_check_original_print_batch') {
          const pairs=args.p_requests.map(attempt=>({attempt,row:reservations.find(value=>value.request_id===attempt.request_id)}))
          if(pairs.some(({row})=>!row || row.status!=='printing' || row.original_print_claimed_at)) return {data:{granted:false,permits:[]},error:null}
          pairs.forEach(({attempt,row})=>{row.original_print_attempt=attempt.attempt_id;row.original_print_claimed_at='2026-12-31T17:00:00Z'})
          journal();return {data:structuredClone({granted:true,permits:pairs.map(({attempt,row})=>({granted:true,attempt_id:attempt.attempt_id,reservation:row}))}),error:null}
        } else if(name==='confirm_check_printed') {
          if(!reservation.original_print_claimed_at) return {data:null,error:Error('An original claim is required before confirming printing')}
          const {payments,display,...payload}=reservation.payload
          void display
          const check={...payload,id:`check-${reservation.check_number}`,check_number:reservation.check_number,status:'printed',printed_at:`${payload.pay_date}T17:00:00Z`}
          const saved=payments.map((payment,index)=>({...payment,id:`payment-${reservation.check_number}-${index}`,period_start:payload.pay_period_start,period_end:payload.pay_period_end,paid_at:`${payload.pay_date}T17:00:00Z`}))
          reservation.status='confirmed';reservation.receipt={kind:'payroll',check,payments:saved};checks.push(check);journal()
          return {data:structuredClone(reservation.receipt),error:null}
        } else if(name==='cancel_check_print') reservation.status='canceled'
        else throw Error(`Unexpected synthetic RPC ${name}`)
        journal();return {data:structuredClone(reservation),error:null}
      },
    }
  })
  return <>
    <div className="no-print bg-amber-100 p-2 text-black">ISOLATED TEST — no database or printer calls. <output data-testid="record">{JSON.stringify(record)}</output></div>
    <PayrollPrintDocument rows={initialRows} week={week} defaultPayDate="2026-12-31" getFullName={(employee) => employee.first_name} printWindow={printTarget} recalculateRow={recalculateRow} client={client} />
  </>
}

function openPopup() {
  const popup = window.open('', '_blank')
  popup.document.write('<!doctype html><html><head><title>Isolated payroll popup</title></head><body><div id="root"></div></body></html>')
  popup.document.close()
  document.querySelectorAll('style,link[rel="stylesheet"]').forEach((style) => popup.document.head.appendChild(style.cloneNode(true)))
  createRoot(popup.document.getElementById('root')).render(<Fixture targetWindow={popup} />)
}

createRoot(document.getElementById('root')).render(<><button onClick={openPopup}>Open popup fixture</button><Fixture /></>)
