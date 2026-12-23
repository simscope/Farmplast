// Synthetic only. Mutating RPCs throw and never leave this fixture.
import React, {useEffect, useState} from 'react'
import {createRoot} from 'react-dom/client'
import {MemoryRouter} from 'react-router-dom'
import PayrollReserveBoundary from '../../src/components/PayrollReserveBoundary'
import PayrollReport from '../../src/components/PayrollReport'
import PrintedChecksDialog from '../../src/components/payroll/PrintedChecksDialog'
import ArchivedCheckDetails from '../../src/components/payroll/ArchivedCheckDetails'
import ManualCheckDialog from '../../src/components/payroll/ManualCheckDialog'
import PayrollPrintDocument from '../../src/components/payroll/PayrollPrintDocument'
import {supabase} from '../../src/lib/supabase'
import {createCheckPrintRequest} from '../../src/utils/checkPrintReservations'
import {updatePayrollReserveStatus,usePayrollReserveReadOnly} from '../../src/context/usePayrollReserveReadOnly'
import '../../src/index.css'
import '../../src/components/payroll/PayrollCheck.css'

const scenario=new URLSearchParams(location.search).get('scenario')||'report'
const id='00000000-0000-4000-8000-000000000101',requestId='00000000-0000-4000-8000-000000000201'
const printed={archive_id:`manual:${id}`,kind:'manual',source:'issued',status:'printed',check_id:id,request_id:requestId,check_number:12761,payee:'Original Vendor',company:'',pay_date:'2026-12-05',period_start:null,period_end:null,amount:12.34,can_confirm:false,created_at:'2026-12-05T17:00:00Z'}
const saved={id,request_id:requestId,check_number:12761,payee:'Original Vendor',pay_date:'2026-12-05',amount_cents:1234,memo:'Saved original',void_record:null}
const pending={...printed,archive_id:`reservation:${requestId}`,source:'reservation',check_id:null,status:'printing',can_confirm:true}
const reservation={request_id:requestId,kind:'manual',check_number:12761,status:'printing',payload:{payee:saved.payee,pay_date:saved.pay_date,amount_cents:saved.amount_cents,memo:saved.memo},receipt:null,created_by:'synthetic',original_print_claimed_at:printed.created_at}
if(scenario==='resume-manual')sessionStorage.setItem('farmplast.manual-check-print.v1',JSON.stringify({requestId}))
const activity={calls:[],closed:0,published:0}
let notify=()=>{}
const client={
 async rpc(name,args){
  activity.calls.push({name,args});notify()
  if(name==='list_printed_checks')return {data:{rows:[printed,pending],count:2},error:null}
  if(name==='get_printed_check_details')return {data:{row:printed,check:saved,reservation:null,employee:null,payments:[]},error:null}
  throw Error(`Unexpected mutation ${name}`)
 },
 from(table){
  activity.calls.push({table});notify()
  const data=scenario==='resume-manual'&&table==='check_print_reservations'?[reservation]:[]
  return {select(){return this},order(){return this},range(){return this},eq(){return this},in(){return this},ilike(){return this},filter(){return this},abortSignal(){return this},then(resolve){return Promise.resolve({data,count:data.length,error:null}).then(resolve)}}
 },
}
supabase.rpc=client.rpc.bind(client);supabase.from=client.from.bind(client)
supabase.auth.getSession=async()=>({data:{session:{user:{id:'synthetic'}}},error:null})
const payrollRows=[{employee:{id:'worker',first_name:'Worker',employer_form:'W2'},fullName:'Worker',paymentDate:'2026-12-05',checkTotals:{mainHours:40,mainLabor:800,totalLabor:800,employeeTaxNum:100,netPay:700,rows:[]}}]
const week={startText:'2026-11-23',endText:'2026-11-29'}
export default function Fixture(){
 const [record,setRecord]=useState(activity),[open,setOpen]=useState(true),[selected,setSelected]=useState(null)
 const readOnly=usePayrollReserveReadOnly()
 useEffect(()=>{notify=()=>setRecord(structuredClone(activity));notify();window.__setReserveMode=mode=>updatePayrollReserveStatus({mode});return()=>{notify=()=>{};delete window.__setReserveMode}},[])
 const close=()=>{activity.closed++;notify();setOpen(false)}
 return <MemoryRouter initialEntries={['/dashboard']}><PayrollReserveBoundary>
  <output data-testid="standby-record">{JSON.stringify(record)}</output><output data-testid="readonly-state">{String(readOnly)}</output>
  {['report','resume-manual'].includes(scenario)&&<PayrollReport/>}
  {scenario==='archive'&&open&&<>{!selected&&<PrintedChecksDialog client={client} onClose={close} onOpenCheck={setSelected}/>} {selected&&<ArchivedCheckDetails check={selected} client={client} onClose={()=>setSelected(null)}/>}</>}
  {['manual','manual-pending'].includes(scenario)&&open&&<ManualCheckDialog pendingRequest={scenario==='manual-pending'?{request:createCheckPrintRequest('manual',reservation),saved:null}:null} onClose={close} onRequestState={()=>{activity.published++;notify()}}/>}
  {scenario==='payroll'&&open&&<PayrollPrintDocument rows={payrollRows} week={week} client={client} defaultPayDate='2026-12-05' getFullName={person=>person.first_name} onClose={close}/>}
 </PayrollReserveBoundary></MemoryRouter>
}
createRoot(document.getElementById('root')).render(<Fixture/> )
