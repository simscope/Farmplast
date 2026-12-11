// Isolated archived-check views. Every client method is synthetic and read-only.
import React, {useEffect, useState} from 'react'
import {createRoot} from 'react-dom/client'
import ArchivedCheckDetails from '../../src/components/payroll/ArchivedCheckDetails'
import {payrollPrintPayload} from '../../src/utils/payrollPrintReservations'
import '../../src/index.css'

const scenario = new URLSearchParams(location.search).get('scenario') || 'payroll'
const checkId = '00000000-0000-4000-8000-000000000101'
const requestId = '00000000-0000-4000-8000-000000000201'
const employee = {id:'00000000-0000-4000-8000-000000000301',first_name:'Original',last_name:'Worker',employee_number:5,employer_form:'W2',pay_type:'hourly'}
const week = {startText:'2026-11-23',endText:'2026-11-29'}
const source = {employee,fullName:'Original Worker',paymentDate:'2026-12-05',checkTotals:{mainHours:40,overtimeHours:0,mainLabor:800,overtimeLabor:0,totalLabor:800,employeeTaxNum:100,netPay:700,rows:[{work_date:'2026-11-23',reg_hours:8}],employeeTaxes:[{key:'original-tax',label:'Saved original tax',amount:100}]}}
const company = {...source,grouped_company:true,fullName:'Original Company',employee:{id:'company'},grouped_items:[source,{...source,employee:{...employee,id:'00000000-0000-4000-8000-000000000302'}}],checkTotals:{mainHours:80,overtimeHours:0,mainLabor:1600,overtimeLabor:0,totalLabor:1600,employeeTaxNum:200,netPay:1400}}
const manual = scenario.startsWith('manual')
const payload = manual ? {payee:'Original Vendor',pay_date:'2026-12-05',amount_cents:12345,memo:'Original memo'} : payrollPrintPayload(scenario === 'company' ? company : source,week)
const check = manual ? {id:checkId,request_id:requestId,check_number:12761,...payload,created_at:'2026-12-05T17:00:00Z',void_record:null} : {id:checkId,check_number:12761,...payload,status:'printed',voided_at:null,printed_at:'2026-12-05T17:00:00Z',created_at:'2026-12-05T17:00:00Z'}
const payments = manual ? [] : payload.payments.map((value,index)=>({...value,id:`payment-${index}`,period_start:week.startText,period_end:week.endText,paid_at:'2026-12-05T17:00:00Z',created_at:'2026-12-05T17:01:00Z'}))
const row = {archive_id:`${manual ? 'manual' : 'payroll'}:${checkId}`,kind:manual ? 'manual' : 'payroll',source:'issued',status:'printed',check_id:checkId,request_id:requestId,check_number:12761,payee:manual ? payload.payee : scenario === 'company' ? 'Original Company' : 'Current Renamed Employee',company:scenario === 'company' ? 'Original Company' : '',pay_date:'2026-12-05',period_start:manual ? null : week.startText,period_end:manual ? null : week.endText,amount:manual ? 123.45 : payload.net_pay,can_confirm:false,created_at:'2026-12-05T17:00:00Z'}
const detail = {row,check,reservation:{request_id:requestId,kind:row.kind,check_number:12761,status:'confirmed',payload,receipt:{kind:row.kind,check:structuredClone(check),payments}},employee:{...employee,first_name:'Changed',hourly_rate:999999},payments}
const voidRecord = {manual_check_id:checkId,voided_at:'2026-12-06T17:00:00Z',voided_by:'00000000-0000-4000-8000-000000000401',reason:'Synthetic void'}
if (['legacy','legacy-modified','snapshot-pa','draft'].includes(scenario)) {detail.reservation=null;if(scenario === 'draft') {row.status='draft';check.status='draft'}}
if (scenario === 'void' || scenario === 'manual-void') {row.status='void';if(manual) check.void_record=[voidRecord];else {check.status='void';check.voided_at='2026-12-06T17:00:00Z'}}
if (scenario === 'pending') {row.archive_id=`reservation:${requestId}`;row.source='reservation';row.check_id=null;row.status='printing';row.can_confirm=true;detail.check=null;detail.reservation.status='printing';detail.reservation.receipt=null}
if (scenario === 'bad-frozen') detail.reservation.payload.display.row.checkTotals.netPay=701
const originalWorkRows = Array.from({length:5},(_,index)=>({id:`old-day-${index}`,employee_id:employee.id,work_date:`2026-11-${23+index}`,time_in:'08:00:00',time_out:'17:00:00',lunch_hours:1,downtime_hours:0,reg_hours:8,created_at:'2026-11-30T12:00:00Z',updated_at:'2026-11-30T12:00:00Z',is_deleted:false}))
if (scenario === 'snapshot-pa') check.tax_snapshot={version:1,jurisdiction:'PA',paymentDate:'2026-12-05',grossPay:800,totalEmployeeTaxes:100,netPay:700,reimbursements:0,mainHours:40,overtimeHours:0,mainLabor:800,overtimeLabor:0,deductions:{rent:0,electric:0,water:0,clean:0,transport:0,total:0},employeeTaxes:[{key:'savedFederal',label:'Original saved Federal',amount:60},{key:'savedFica',label:'Original saved FICA',amount:40}],workRows:structuredClone(originalWorkRows)}
const priorCheck={...check,id:'00000000-0000-4000-8000-000000000102',check_number:12740,pay_period_start:'2026-11-16',pay_period_end:'2026-11-22',gross_pay:500,employee_tax:50,net_pay:450,created_at:'2026-11-28T16:00:00Z',printed_at:'2026-11-28T17:00:00Z'}
const priorPayment={...payments[0],id:'prior-payment',period_start:'2026-11-16',period_end:'2026-11-22',total_labor:500,employee_tax:50,net_pay:450,created_at:'2026-11-28T16:01:00Z',paid_at:'2026-11-28T17:00:00Z'}
const reconstruction={check_id:checkId,employee_id:employee.id,period_start:week.startText,period_end:week.endText,as_of:check.created_at,pay_date:row.pay_date,check,work_logs:structuredClone(originalWorkRows),payments:[...payments,priorPayment],checks:[check,priorCheck],employee:{id:employee.id,first_name:employee.first_name,last_name:employee.last_name,employee_number:5},source:'synthetic_saved_records',original_snapshot:false}
if(scenario === 'legacy-modified') reconstruction.work_logs[0].updated_at='2026-12-06T12:00:00Z'
const activity = {calls:[],prints:[],closed:0}
let notify = ()=>{}
const client = {
  async rpc(name,args) {activity.calls.push({name,args});notify();if(name === 'get_printed_check_details') return {data:structuredClone(detail),error:null};if(name === 'get_archived_check_reconstruction' && args.p_check_id === checkId) return {data:structuredClone(reconstruction),error:null};throw Error(`Forbidden mutation ${name}`)},
  from(table) {
    if(table !== 'manual_checks') throw Error(`Forbidden table ${table}`)
    activity.calls.push({table});notify()
    const query={select(){return this},eq(){return this},single(){return this},abortSignal(){return this},then(resolve){const value=structuredClone(check);if(scenario === 'manual-void-race') value.void_record=[voidRecord];return Promise.resolve({data:value,error:null}).then(resolve)}}
    return query
  },
}
export default function Fixture() {
  const [record,setRecord]=useState(activity)
  const [open,setOpen]=useState(true)
  useEffect(()=>{notify=()=>setRecord(structuredClone(activity));notify();return()=>{notify=()=>{}}},[])
  useEffect(()=>{
    const original=window.open.bind(window)
    window.open=(...args)=>{
      const popup=original(...args)
      popup.print=()=>{
        popup.dispatchEvent(new Event('beforeprint'))
        activity.prints.push([...popup.document.querySelectorAll('.payroll-check-stock')].map(stock=>({text:stock.innerText,micr:stock.querySelector('.payroll-micr')?.textContent,number:stock.dataset.checkNumber,mode:stock.dataset.printMode})))
        popup.dispatchEvent(new Event('afterprint'));notify()
      }
      return popup
    }
    return()=>{window.open=original}
  },[])
  return <><output data-testid="archive-record">{JSON.stringify(record)}</output>{open && <ArchivedCheckDetails check={row} client={client} onClose={()=>{activity.closed++;notify();setOpen(false)}}/>}</>
}
createRoot(document.getElementById('root')).render(<Fixture/> )
