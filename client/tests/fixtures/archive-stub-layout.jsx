import React from 'react'
import { createRoot } from 'react-dom/client'
import PayrollCheck from '../../src/components/payroll/PayrollCheck'
import '../../src/components/payroll/PayrollCheck.css'

const mode = new URLSearchParams(location.search).get('mode') || 'full'
const dates = Array.from({ length:7 }, (_, index) => `2026-11-${String(23 + index).padStart(2, '0')}`)
const taxes = [
  ['federal', 'Federal Income Tax', 60], ['ss', 'Social Security', 54.56], ['medicare', 'Medicare', 12.76],
  ['nj', 'NJ State Income Tax', 25.83], ['ui', 'NJ SUI / Workforce Development', 3.74],
  ['di', 'NJ Disability Insurance', 1.67], ['fli', 'NJ Family Leave Insurance', 1.44],
].map(([key, label, amount]) => ({ key, label, amount }))
const unavailable = mode === 'unavailable' || mode === 'missing-earnings'
const maxDeductions = mode === 'max'
const noDeductions = mode === 'no-deductions'
const rows = dates.map((work_date, index) => unavailable
  ? { work_date, time_in:null, time_out:null, lunch_hours:null, downtime_hours:null, reg_hours:null, restoration_status:'unavailable', hoursUnavailable:true }
  : { work_date, time_in:index > 0 && index < 6 ? '19:03:00' : '', time_out:index > 0 && index < 6 ? '07:03:00' : '', lunch_hours:index > 0 && index < 6 ? 1 : 0, downtime_hours:index > 0 && index < 6 ? 1 : 0, reg_hours:index > 0 && index < 6 ? 10 : 0 })
const renderedTaxes = unavailable ? [{ key:'recordedEmployeeTaxes', label:'Employee tax as paid', amount:160 }]
  : noDeductions ? [] : (mode === 'pa-four' ? taxes.slice(0, 4) : taxes).map(tax => ({ ...tax, taxableWages:880 }))
const withheld = noDeductions ? 0 : mode === 'pa-four' ? renderedTaxes.reduce((sum, tax) => sum + tax.amount, 0) : 160
const fractional = mode === 'fractional'
const net = fractional ? 247.38 : 880 - withheld - (maxDeductions ? 50 : 0)
const totals = {
  mainHours:40, overtimeHours:10, mainLabor:fractional ? 400.13 : 640, overtimeLabor:fractional ? 7.25 : 240, totalLabor:fractional ? 407.38 : 880, employeeTaxNum:withheld,
  rentNum:maxDeductions ? 10 : 0, electricNum:maxDeductions ? 10 : 0, waterNum:maxDeductions ? 10 : 0, cleanNum:maxDeductions ? 10 : 0, transportNum:maxDeductions ? 10 : 0, netPay:net,
  rows, filteredForView:rows, employeeTaxes:renderedTaxes,
  ...(unavailable ? { taxMeta:{ historicalTimeRecordsUnavailable:true, recorded:true }, archiveRestoration:{
    time:{ source:'unavailable', reason:'Original daily records are unavailable.' },
    taxes:{ source:'recorded-total', itemizationAvailable:false, reason:'Only the saved withheld total is available.' },
    ytd:{ source:'unavailable', reason:'Payment history is incomplete.' },
  } } : { ytdEmployeeTaxes:4782, ytdNetPay:fractional ? 1234.56 : 20978, ytdRent:10, ytdElectric:10, ytdWater:10, ytdClean:10, ytdTransport:10, ...(mode !== 'full' ? { archiveRestoration:{
    time:{ source:'reconstructed' }, taxes:{ source:'snapshot', itemizationAvailable:true }, ytd:{ source:'ledger-reconstruction' },
  } } : {}) }),
}
if (mode === 'missing-earnings') {
  totals.mainHours = 50; totals.overtimeHours = 0; totals.mainLabor = 0; totals.overtimeLabor = 0
  totals.taxMeta.historicalBreakdownUnavailable = true
}
const fullName = maxDeductions ? 'Alexandra Catherine Montgomery Vanderbilt Jefferson Washington Alexandra Catherine Montgomery Vanderbilt Jefferson Washington' : 'Original Worker'
createRoot(document.getElementById('root')).render(<PayrollCheck employee={{ employee_number:5, first_name:'Original', last_name:'Worker', pay_type:'hourly', employer_form:'W2' }} fullName={fullName} totals={totals} periodStart="2026-11-23" periodEnd="2026-11-29" checkNumber="12761" payDate="2026-12-05" checkAmount={net} archiveLayout={mode !== 'full'}/>)
