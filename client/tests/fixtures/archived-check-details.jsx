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
const payments = manual ? [] : payload.payments.map((value,index)=>({...value,id:`payment-${index}`,period_start:week.startText,period_end:week.endText,paid_at:'2026-12-05T17:00:00Z'}))
const row = {archive_id:`${manual ? 'manual' : 'payroll'}:${checkId}`,kind:manual ? 'manual' : 'payroll',source:'issued',status:'printed',check_id:checkId,request_id:requestId,check_number:12761,payee:manual ? payload.payee : scenario === 'company' ? 'Original Company' : 'Current Renamed Employee',company:scenario === 'company' ? 'Original Company' : '',pay_date:'2026-12-05',period_start:manual ? null : week.startText,period_end:manual ? null : week.endText,amount:manual ? 123.45 : payload.net_pay,can_confirm:false,created_at:'2026-12-05T17:00:00Z'}
const detail = {row,check,reservation:{request_id:requestId,kind:row.kind,check_number:12761,status:'confirmed',payload,receipt:{kind:row.kind,check:structuredClone(check),payments}},employee:{...employee,first_name:'Changed',hourly_rate:999999},payments}
const voidRecord = {manual_check_id:checkId,voided_at:'2026-12-06T17:00:00Z',voided_by:'00000000-0000-4000-8000-000000000401',reason:'Synthetic void'}
if (scenario === 'legacy' || scenario === 'draft') {detail.reservation=null;if(scenario === 'draft') {row.status='draft';check.status='draft'}}
if (scenario === 'void' || scenario === 'manual-void') {row.status='void';if(manual) check.void_record=[voidRecord];else {check.status='void';check.voided_at='2026-12-06T17:00:00Z'}}
if (scenario === 'pending') {row.archive_id=`reservation:${requestId}`;row.source='reservation';row.check_id=null;row.status='printing';row.can_confirm=true;detail.check=null;detail.reservation.status='printing';detail.reservation.receipt=null}
if (scenario === 'bad-frozen') detail.reservation.payload.display.row.checkTotals.netPay=701
const activity = {calls:[],prints:[],closed:0}
let notify = ()=>{}
const client = {
  async rpc(name,args) {activity.calls.push({name,args});notify();if(name !== 'get_printed_check_details') throw Error(`Forbidden mutation ${name}`);return {data:structuredClone(detail),error:null}},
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
      popup.print=()=>{activity.prints.push([...popup.document.querySelectorAll('.payroll-check-stock')].map(stock=>({text:stock.innerText,micr:stock.querySelector('.payroll-micr')?.textContent,number:stock.children[1].textContent.trim()})));notify()}
      return popup
    }
    return()=>{window.open=original}
  },[])
  return <><output data-testid="archive-record">{JSON.stringify(record)}</output>{open && <ArchivedCheckDetails check={row} client={client} onClose={()=>{activity.closed++;notify();setOpen(false)}}/>}</>
}
createRoot(document.getElementById('root')).render(<Fixture/> )
