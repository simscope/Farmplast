import React, { useState } from 'react'
import './employeeResponsive.css'
import { FileText, FilePlus2, Files } from 'lucide-react'
import ManualCheckDialog from './payroll/ManualCheckDialog'
import {usePayrollReserveReadOnly, getPayrollReserveReadOnly} from '../context/usePayrollReserveReadOnly'
import PrintedChecksDialog from './payroll/PrintedChecksDialog'
import ArchivedCheckDetails from './payroll/ArchivedCheckDetails'
import { supabase } from '../lib/supabase'
import {
  calculatePayrollTotals,
  normalizePayrollRow,
} from '../utils/payrollMath'
import { calculatePaystubDetails, paPayrollCheckFields } from '../utils/payrollTaxSnapshot'
import { isPennsylvaniaEmployee } from '../utils/paTaxProfile'
import { getPayrollYtdTotals, loadPayrollPaymentHistory } from '../utils/payrollYtd'
import { PAYROLL_REPORT_LOCATIONS, selectPayrollReportEmployees } from '../utils/payrollReportScope'
import { payrollReportTimeFields } from '../utils/payrollReportTime'

const cardClass =
  'rounded-xl border border-slate-800 bg-[#0b1220] shadow-sm'

function pad2(value) {
  return String(value).padStart(2, '0')
}

function toLocalDateString(date) {
  const year = date.getFullYear()
  const month = pad2(date.getMonth() + 1)
  const day = pad2(date.getDate())

  return `${year}-${month}-${day}`
}

function getPreviousWeekRange() {
  const today = new Date()
  today.setHours(0, 0, 0, 0)

  const currentDay = today.getDay() || 7

  const start = new Date(today)
  start.setDate(today.getDate() - currentDay - 6)
  start.setHours(0, 0, 0, 0)

  const end = new Date(start)
  end.setDate(start.getDate() + 6)
  end.setHours(23, 59, 59, 999)

  const days = Array.from({ length: 7 }, (_, index) => {
    const day = new Date(start)
    day.setDate(start.getDate() + index)
    return day
  })

  return {
    start,
    end,
    startText: toLocalDateString(start),
    endText: toLocalDateString(end),
    days,
  }
}

function getWeekRangeFromStartText(startText) {
  const start = new Date(`${startText}T00:00:00`)

  if (Number.isNaN(start.getTime())) {
    return getPreviousWeekRange()
  }

  start.setHours(0, 0, 0, 0)

  const end = new Date(start)
  end.setDate(start.getDate() + 6)
  end.setHours(23, 59, 59, 999)

  const days = Array.from({ length: 7 }, (_, index) => {
    const day = new Date(start)
    day.setDate(start.getDate() + index)
    return day
  })

  return {
    start,
    end,
    startText: toLocalDateString(start),
    endText: toLocalDateString(end),
    days,
  }
}

function getPayrollWeekOptions(count = 12) {
  const previousWeek = getPreviousWeekRange()

  return Array.from({ length: count }, (_, index) => {
    const start = new Date(previousWeek.start)
    start.setDate(previousWeek.start.getDate() - index * 7)

    const week = getWeekRangeFromStartText(toLocalDateString(start))

    return {
      value: week.startText,
      label: `${formatReportDate(week.start)} - ${formatReportDate(week.end)}`,
    }
  })
}

function formatReportDate(date) {
  return date.toLocaleDateString('en-US', {
    weekday: 'short',
    month: '2-digit',
    day: '2-digit',
    year: 'numeric',
  })
}

function escapeHtml(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#039;')
}

function formatHours(value) {
  const number = Number(value || 0)
  return number.toFixed(2).replace(/\.00$/, '')
}

function roundDollars(value) {
  const number = Number(value || 0)
  if (!Number.isFinite(number)) return 0
  return Math.round(number)
}

function getNumber(value) {
  const number = Number(value || 0)
  return Number.isFinite(number) ? number : 0
}

function formatMoney(value, preserveCents = false) {
  return preserveCents
    ? getNumber(value).toLocaleString('en-US', { style: 'currency', currency: 'USD', minimumFractionDigits: 2, maximumFractionDigits: 2 })
    : `$${roundDollars(value).toLocaleString('en-US')}`
}

function getFullName(employee) {
  return [employee?.first_name, employee?.last_name].filter(Boolean).join(' ') || '—'
}

function getPayLabel(employee) {
  if (employee?.pay_type === 'monthly') return 'Monthly'
  if (employee?.pay_type === 'one_time') return 'One-time'
  return 'Hourly'
}

function getOvertimeLabel(employee) {
  return employee?.overtime_enabled === true ? 'With OT' : 'No OT'
}

function buildDayCell(row) {
  if (!row) return '<span class="muted">—</span>'

  const inTime = row.time_in ? String(row.time_in).slice(0, 5) : '—'
  const outTime = row.time_out ? String(row.time_out).slice(0, 5) : '—'

  const lunch =
    Number(row.lunch_hours || 0) > 0
      ? ` L:${formatHours(row.lunch_hours)}`
      : ''

  const downtime =
    Number(row.downtime_hours || 0) > 0
      ? ` DT:${formatHours(row.downtime_hours)}`
      : ''

  return `<div>${escapeHtml(inTime)}-${escapeHtml(outTime)}<br/><b>${formatHours(
    row.reg_hours
  )}h</b>${lunch}${downtime}</div>`
}

function getNetPay(totals) {
  const amount = totals.netPay ?? Number(totals.totalLabor || 0) - Number(totals.employeeTaxNum || 0)
  return totals.taxMeta?.jurisdiction === 'PA' ? Math.round(getNumber(amount) * 100) / 100 : roundDollars(amount)
}

function buildPayrollReportHtml(week, payrollRows, options = {}) {
  const isExcludedReport = options.excludedOnly === true
  const isPennsylvaniaReport = options.plantLocation === 'PA' || payrollRows.some(item => item.totals.taxMeta?.jurisdiction === 'PA')
  const reportMoney = value => formatMoney(value, isPennsylvaniaReport)
  const pendingPaRows = payrollRows.filter(item => item.totals.taxMeta?.jurisdiction === 'PA' && item.totals.taxMeta.isReady !== true)
  const paWarningRows = payrollRows.filter(item => item.totals.taxMeta?.jurisdiction === 'PA' && item.totals.taxMeta.warnings?.length > 0)
  const isDraft = pendingPaRows.length > 0
  const hasHistoricalBreakdownUnavailable = payrollRows.some(item => item.totals.taxMeta?.historicalBreakdownUnavailable)
  const locationLabel = PAYROLL_REPORT_LOCATIONS.find(
    (location) => location.code === options.plantLocation
  )?.label
  const locationSuffix = locationLabel ? ` — ${locationLabel}` : ''
  const reportBrand = `${isDraft ? 'Draft — ' : ''}${isExcludedReport ? 'Excluded Payroll Report' : 'Payroll Report'}${locationSuffix}`
  const reportTitle = `${isDraft ? 'Draft — ' : ''}${isExcludedReport ? 'Excluded Weekly Payroll' : 'Weekly Payroll'}${locationSuffix}`

  const grandHours = payrollRows.reduce(
    (sum, item) => sum + Number(item.totals.totalReg || 0),
    0
  )

  const grandOvertimeHours = payrollRows.reduce(
    (sum, item) => sum + Number(item.totals.overtimeHours || 0),
    0
  )

  const grandRegularLabor = payrollRows.reduce(
    (sum, item) => sum + Number(item.totals.mainLabor || 0),
    0
  )

  const grandOvertimeLabor = payrollRows.reduce(
    (sum, item) => sum + Number(item.totals.overtimeLabor || 0),
    0
  )

  const grandGross = payrollRows.reduce(
    (sum, item) => sum + Number(item.totals.totalLabor || 0),
    0
  )

  const grandTax = payrollRows.reduce(
    (sum, item) => sum + Number(item.totals.employeeTaxNum || 0),
    0
  )

  const grandDeductions = payrollRows.reduce(
    (sum, item) => sum + Number(item.totals.employeeDeductions || 0),
    0
  )

  const grandNetPay = payrollRows.reduce(
    (sum, item) => sum + getNetPay(item.totals),
    0
  )

  const workedThisWeek = payrollRows.filter((item) => {
    const totals = item.totals || {}
    const rows = Array.isArray(item.rows) ? item.rows : []

    return (
      Number(totals.totalReg || 0) > 0 ||
      Number(totals.totalLabor || 0) > 0 ||
      rows.some(
        (row) =>
          row?.time_in ||
          row?.time_out ||
          Number(row?.reg_hours || 0) > 0 ||
          Number(row?.labor_amount || 0) > 0
      )
    )
  }).length

  const generatedAt = new Date().toLocaleString('en-US')

  const dayHeaders = week.days
    .map(
      (day) =>
        `<th class="day-col">${escapeHtml(formatReportDate(day)).replace(
          ', 202',
          '<br/>202'
        )}</th>`
    )
    .join('')

  const bodyRows = payrollRows
    .map((item, index) => {
      const employee = item.employee
      const reportNumber = index + 1
      const netPay = getNetPay(item.totals)
      const paSetupRequired = item.totals.taxMeta?.jurisdiction === 'PA' && item.totals.taxMeta.isReady !== true
      const hasPaWarnings = item.totals.taxMeta?.jurisdiction === 'PA' && item.totals.taxMeta.warnings?.length > 0
      const historicalBreakdownUnavailable = item.totals.taxMeta?.historicalBreakdownUnavailable === true

      const dayCells = week.days
        .map((day) => {
          const dateText = toLocalDateString(day)
          const row = item.rowsByDate[dateText]
          return `<td class="day-cell">${buildDayCell(row)}</td>`
        })
        .join('')

      return `<tr>
        <td class="num tiny">${reportNumber}</td>
        <td class="emp-cell">
          <b>${escapeHtml(getFullName(employee))}</b>
          <div class="muted">Employee #${escapeHtml(
            employee.employee_number ?? ''
          )} · ${escapeHtml(getPayLabel(employee))} · ${escapeHtml(
            getOvertimeLabel(employee)
          )}</div>
          ${paSetupRequired ? '<div class="setup-required">PA tax setup required</div>' : ''}
          ${hasPaWarnings ? '<div class="setup-required">PA tax details need review</div>' : ''}
          ${historicalBreakdownUnavailable ? '<div class="muted">Recorded payment; earnings/tax breakdown unavailable</div>' : ''}
        </td>
        ${dayCells}
        <td class="num">${formatHours(item.totals.totalReg)}</td>
        <td class="num strong">${formatHours(item.totals.overtimeHours)}</td>
        <td class="num">${historicalBreakdownUnavailable ? '—' : reportMoney(item.totals.mainLabor)}</td>
        <td class="num">${historicalBreakdownUnavailable ? '—' : reportMoney(item.totals.overtimeLabor)}</td>
        <td class="num strong">${reportMoney(item.totals.totalLabor)}</td>
        <td class="num">${historicalBreakdownUnavailable ? '—' : reportMoney(item.totals.mainTax)}</td>
        <td class="num">${historicalBreakdownUnavailable ? '—' : reportMoney(item.totals.overtimeTax)}</td>
        <td class="num strong tax-cell">${reportMoney(
          item.totals.employeeTaxNum
        )}</td>
        <td class="num">${reportMoney(item.totals.employeeDeductions)}</td>
        <td class="num strong net-cell">${paSetupRequired ? 'Preview ' : ''}${reportMoney(netPay)}</td>
      </tr>`
    })
    .join('')

  return `<!doctype html>
<html>
<head>
  <meta charset="utf-8" />
  <title>${escapeHtml(reportBrand)} ${week.startText} - ${week.endText}</title>
  <style>
    @page { size: Letter landscape; margin: 6mm; }
    * { box-sizing: border-box; }
    body {
      margin: 0;
      padding: 8px;
      color: #0f172a;
      background: #ffffff;
      font-family: Arial, Helvetica, sans-serif;
      font-size: 9px;
    }
    .top {
      display: grid;
      grid-template-columns: 1fr auto;
      gap: 12px;
      margin-bottom: 8px;
      border-bottom: 3px solid #0ea5e9;
      padding-bottom: 8px;
    }
    .brand {
      font-size: 10px;
      font-weight: 900;
      color: #0369a1;
      letter-spacing: .08em;
      text-transform: uppercase;
    }
    h1 {
      margin: 2px 0 4px;
      font-size: 22px;
      line-height: 1;
      color: #0f172a;
    }
    .period {
      font-size: 11px;
      font-weight: 800;
    }
    .muted {
      color: #64748b;
      font-size: 8px;
      line-height: 1.2;
    }
    .rules {
      margin-top: 3px;
      color: #334155;
      font-size: 8px;
    }
    .invoice-box {
      min-width: 250px;
      border: 1px solid #cbd5e1;
      border-radius: 8px;
      overflow: hidden;
    }
    .invoice-box-row {
      display: flex;
      justify-content: space-between;
      gap: 8px;
      padding: 4px 7px;
      border-bottom: 1px solid #e2e8f0;
    }
    .invoice-box-row:last-child {
      border-bottom: 0;
    }
    .invoice-box-label {
      color: #64748b;
    }
    .invoice-box-value {
      font-weight: 900;
      text-align: right;
    }
    .summary {
      display: grid;
      grid-template-columns: repeat(9, 1fr);
      gap: 5px;
      margin: 7px 0;
    }
    .summary-card {
      border: 1px solid #bae6fd;
      border-radius: 7px;
      padding: 6px;
      background: #f0f9ff;
      min-height: 38px;
    }
    .summary-card span {
      display: block;
      color: #0369a1;
      font-weight: 800;
      font-size: 7px;
      text-transform: uppercase;
    }
    .summary-card b {
      display: block;
      font-size: 13px;
      margin-top: 2px;
      color: #0f172a;
    }
    table {
      width: 100%;
      border-collapse: collapse;
      table-layout: fixed;
    }
    th, td {
      border: 1px solid #cbd5e1;
      padding: 3px 4px;
      vertical-align: top;
    }
    th {
      background: #0369a1;
      color: white;
      text-align: left;
      font-size: 7px;
      text-transform: uppercase;
      line-height: 1.1;
    }
    td {
      font-size: 8px;
      line-height: 1.15;
    }
    .tiny { width: 34px; }
    .emp-cell { width: 130px; }
    .day-col { width: 66px; }
    .day-cell { min-height: 34px; color: #0f172a; }
    .num { text-align: right; white-space: nowrap; }
    .strong { font-weight: 900; }
    .tax-cell { background: #fff7ed; color: #9a3412; }
    .setup-required { margin-top: 3px; color: #92400e; font-weight: 700; }
    .draft-note { margin: 8px 0; padding: 8px; border: 1px solid #f59e0b; background: #fffbeb; color: #78350f; font-weight: 700; }
    .net-cell { background: #dcfce7; color: #166534; }
    .footer-note {
      margin-top: 6px;
      color: #64748b;
      font-size: 8px;
    }
    .no-print {
      border: 0;
      border-radius: 7px;
      background: #0ea5e9;
      color: white;
      padding: 7px 10px;
      font-size: 10px;
      font-weight: 900;
      cursor: pointer;
    }
    @media print {
      body { padding: 0; font-size: 8px; }
      .no-print { display: none !important; }
      .summary-card { padding: 4px; }
      th, td { padding: 2px 3px; }
      h1 { font-size: 18px; }
    }
  </style>
</head>
<body>
  <div>
    <div class="top">
      <div>
        <div class="brand">${escapeHtml(reportBrand)}</div>
        <h1>${escapeHtml(reportTitle)}</h1>
        <div class="period">Week: ${escapeHtml(
          week.startText
        )} - ${escapeHtml(week.endText)}</div>
        <div class="rules">${isPennsylvaniaReport ? 'Pennsylvania payroll. Paid amounts use the recorded payment. New net pay = gross − employee taxes − deductions.' : 'Uses the same shared payroll calculation as employee payroll card. REG = Time Out - Time In - Lunch - DT. Net Pay = Gross - Employee Tax.'}</div>
      </div>
      <div>
        <div class="invoice-box">
          <div class="invoice-box-row"><span class="invoice-box-label">Generated</span><span class="invoice-box-value">${escapeHtml(
            generatedAt
          )}</span></div>
          <div class="invoice-box-row"><span class="invoice-box-label">Workers total</span><span class="invoice-box-value">${
            payrollRows.length
          }</span></div>
          <div class="invoice-box-row"><span class="invoice-box-label">Worked this week</span><span class="invoice-box-value">${workedThisWeek}</span></div>
          <div class="invoice-box-row"><span class="invoice-box-label">Gross</span><span class="invoice-box-value">${reportMoney(
            grandGross
          )}</span></div>
          <div class="invoice-box-row"><span class="invoice-box-label">Tax</span><span class="invoice-box-value">${reportMoney(
            grandTax
          )}</span></div>
          <div class="invoice-box-row"><span class="invoice-box-label">Deductions</span><span class="invoice-box-value">${reportMoney(
            grandDeductions
          )}</span></div>
          <div class="invoice-box-row"><span class="invoice-box-label">Net Pay</span><span class="invoice-box-value">${reportMoney(
            grandNetPay
          )}</span></div>
        </div>
        <button class="no-print" onclick="window.print()">Print / Save PDF</button>
      </div>
    </div>

    ${isDraft ? `<div class="draft-note">DRAFT — PA tax setup required for ${pendingPaRows.length} employee(s). Tax and net-pay figures are previews until setup is complete.</div>` : ''}
    ${paWarningRows.length > 0 ? `<div class="draft-note">PA tax details need review for ${paWarningRows.length} employee(s). Current calculations use the configured rates; recorded payments keep their original amounts. Saving and printing remain available.</div>` : ''}
    ${hasHistoricalBreakdownUnavailable ? '<div class="footer-note">Hours are from the current work log. Historical gross, total tax, deductions, and net pay are preserved as originally paid. “—” means the detailed earnings or tax breakdown was not recorded.</div>' : ''}
    <div class="summary">
      <div class="summary-card"><span>Workers total</span><b>${
        payrollRows.length
      }</b></div>
      <div class="summary-card"><span>Worked this week</span><b>${workedThisWeek}</b></div>
      <div class="summary-card"><span>Total hours</span><b>${formatHours(
        grandHours
      )}</b></div>
      <div class="summary-card"><span>OT hours</span><b>${formatHours(
        grandOvertimeHours
      )}</b></div>
      <div class="summary-card"><span>Main labor</span><b>${hasHistoricalBreakdownUnavailable ? '—' : reportMoney(
        grandRegularLabor
      )}</b></div>
      <div class="summary-card"><span>OT labor</span><b>${hasHistoricalBreakdownUnavailable ? '—' : reportMoney(
        grandOvertimeLabor
      )}</b></div>
      <div class="summary-card"><span>Employee tax</span><b>${reportMoney(
        grandTax
      )}</b></div>
      <div class="summary-card"><span>Deductions</span><b>${reportMoney(
        grandDeductions
      )}</b></div>
      <div class="summary-card"><span>Net Pay</span><b>${reportMoney(
        grandNetPay
      )}</b></div>
    </div>

    <table>
      <thead>
        <tr>
          <th class="tiny">#</th>
          <th class="emp-cell">Employee</th>
          ${dayHeaders}
          <th>Total h</th>
          <th>OT h</th>
          <th>Main $</th>
          <th>OT $</th>
          <th>Gross</th>
          <th>Federal tax</th>
          <th>Other emp tax</th>
          <th>Emp Tax</th>
          <th>Deductions</th>
          <th>Net Pay</th>
        </tr>
      </thead>
      <tbody>${bodyRows || '<tr><td colspan="19">No employees found</td></tr>'}</tbody>
    </table>

    <div class="footer-note">${isExcludedReport ? 'Excluded payroll report generated only for workers marked as excluded from the main payroll report.' : 'Report generated from employee_work_logs.'}</div>
  </div>
</body>
</html>`
}

export default function PayrollReport({ employees = [], onCheckSaved }) {
  const reserveReadOnly = usePayrollReserveReadOnly()
  const [manualCheckOpen, setManualCheckOpen] = useState(false)
  const [manualCheckRequest, setManualCheckRequest] = useState(null)
  const [printedChecksOpen, setPrintedChecksOpen] = useState(false)
  const [archivedCheck, setArchivedCheck] = useState(null)
  const [archiveRevision, setArchiveRevision] = useState(0)
  const weekOptions = getPayrollWeekOptions()
  const defaultWeekStart = weekOptions[0]?.value || getPreviousWeekRange().startText

  const [loading, setLoading] = useState(false)
  const [error, setError] = useState('')
  const [selectedWeekStart, setSelectedWeekStart] = useState(defaultWeekStart)

  function handleArchivedCheckSaved(receipt) {
    if (receipt.kind === 'manual') {
      setManualCheckRequest(previous => previous?.request?.requestId === receipt.check.request_id ? null : previous)
    }
    return onCheckSaved?.(receipt)
  }

  async function loadWeekWorkLogs(weekStartText = selectedWeekStart) {
    const week = getWeekRangeFromStartText(weekStartText)

    const { data, error: logsError } = await supabase
      .from('employee_work_logs')
      .select('*')
      .gte('work_date', week.startText)
      .lte('work_date', week.endText)
      .or('is_deleted.is.null,is_deleted.eq.false')
      .order('work_date', { ascending: true })

    if (logsError) throw logsError

    return {
      week,
      logs: Array.isArray(data) ? data : [],
    }
  }

  async function loadPayrollSupportData(week, sourceEmployees) {
    const employeeIds = sourceEmployees
      .map((employee) => employee?.id)
      .filter(Boolean)

    const deductionsByEmployeeId = new Map()
    const paymentsByEmployeeId = new Map()

    if (employeeIds.length === 0) {
      return {
        deductionsByEmployeeId,
        paymentsByEmployeeId,
      }
    }

    const { data: deductionsRows, error: deductionsError } = await supabase
      .from('employee_payroll_deductions')
      .select('employee_id,rent,electric,water,clean,transport')
      .in('employee_id', employeeIds)
      .eq('period_start', week.startText)
      .eq('period_end', week.endText)

    if (deductionsError) throw deductionsError

    ;(deductionsRows || []).forEach((row) => {
      deductionsByEmployeeId.set(String(row.employee_id), {
        rent: getNumber(row.rent),
        electric: getNumber(row.electric),
        water: getNumber(row.water),
        clean: getNumber(row.clean),
        transport: getNumber(row.transport),
      })
    })

    const paymentsRows = await loadPayrollPaymentHistory(supabase, { employeeIds })

    ;(paymentsRows || []).forEach((row) => {
      const key = String(row.employee_id || '')
      if (!key) return

      const current = paymentsByEmployeeId.get(key) || []
      current.push(row)
      paymentsByEmployeeId.set(key, current)
    })

    return {
      deductionsByEmployeeId,
      paymentsByEmployeeId,
    }
  }

  function getPriorYtdPaymentTotals(employee, week, paymentsByEmployeeId) {
    const employeePayments = paymentsByEmployeeId.get(String(employee.id)) || []
    return getPayrollYtdTotals(employeePayments, {
      employeeId: employee.id,
      periodStart: week.startText,
      periodEnd: week.endText,
    })
  }

  function buildRows(week, logs, sourceEmployees, supportData = {}) {
    const safeLogs = Array.isArray(logs) ? logs : []
    const deductionsByEmployeeId = supportData.deductionsByEmployeeId || new Map()
    const paymentsByEmployeeId = supportData.paymentsByEmployeeId || new Map()

    return sourceEmployees.map((employee) => {
      const employeeLogs = safeLogs.filter(
        (log) => String(log.employee_id) === String(employee.id)
      )

      const normalizedRows = employeeLogs.map((log) =>
        normalizePayrollRow(log, employee)
      )

      const totals = calculatePayrollTotals(normalizedRows, employee)
      const deductions = deductionsByEmployeeId.get(String(employee.id)) || {
        rent: 0,
        electric: 0,
        water: 0,
        clean: 0,
        transport: 0,
      }
      const priorYtdTotals = getPriorYtdPaymentTotals(
        employee,
        week,
        paymentsByEmployeeId
      )
      const taxTotals = calculatePaystubDetails({
        employee,
        taxProfile: employee.tax_profile,
        logs: totals.rows || normalizedRows,
        deductions,
        periodStart: week.startText,
        periodEnd: week.endText,
        ...priorYtdTotals,
        recordedPayment: isPennsylvaniaEmployee(employee) || priorYtdTotals.referencePayment?.tax_snapshot?.jurisdiction === 'PA' ? priorYtdTotals.referencePayment : undefined,
      })
      const reportTotals = {
        ...totals,
        employeeTaxNum: taxTotals.totalEmployeeTaxes,
        mainTax:
          (taxTotals.employeeTaxes || []).find((tax) => tax.key === 'federalIncomeTax')
            ?.amount || 0,
        overtimeTax:
          Number(taxTotals.totalEmployeeTaxes || 0) -
          Number(
            (taxTotals.employeeTaxes || []).find((tax) => tax.key === 'federalIncomeTax')
              ?.amount || 0
          ),
        rentNum: taxTotals.deductions?.rent || 0,
        electricNum: taxTotals.deductions?.electric || 0,
        waterNum: taxTotals.deductions?.water || 0,
        cleanNum: taxTotals.deductions?.clean || 0,
        transportNum: taxTotals.deductions?.transport || 0,
        employeeDeductions: taxTotals.deductions?.total || 0,
        totalDeductions:
          Number(taxTotals.totalEmployeeTaxes || 0) +
          Number(taxTotals.deductions?.total || 0),
        netPay: taxTotals.netPay,
        employeeTaxes: taxTotals.employeeTaxes || [],
        ...paPayrollCheckFields(taxTotals),
        ...payrollReportTimeFields(totals),
      }

      const rowsByDate = {}

      ;(reportTotals.rows || normalizedRows).forEach((row) => {
        if (row.work_date) {
          rowsByDate[row.work_date] = row
        }
      })

      return {
        employee,
        rows: reportTotals.rows || normalizedRows,
        rowsByDate,
        totals: reportTotals,
      }
    })
  }

  async function handlePayrollPdfReport(plantLocation, excludedOnly = false) {
    try {
      setLoading(true)
      setError('')

      const sourceEmployees = selectPayrollReportEmployees(employees, plantLocation, excludedOnly)
      const { week, logs } = await loadWeekWorkLogs()
      const supportData = await loadPayrollSupportData(week, sourceEmployees)
      const payrollRows = buildRows(week, logs, sourceEmployees, supportData)
      const html = buildPayrollReportHtml(week, payrollRows, { plantLocation, excludedOnly })

      const printWindow = window.open('', '_blank')

      if (!printWindow) {
        throw new Error('Popup blocked. Allow popups and click Payroll PDF again.')
      }

      printWindow.document.open()
      printWindow.document.write(html)
      printWindow.document.close()
      printWindow.focus()

      setTimeout(() => {
        try {
          printWindow.print()
        } catch (printError) {
          console.warn('Auto print failed:', printError)
        }
      }, 500)
    } catch (err) {
      console.error('handlePayrollPdfReport error:', err)
      setError(err.message || 'Failed to build payroll PDF report')
    } finally {
      setLoading(false)
    }
  }

  return (
    <div id="payroll" className={`${cardClass} payroll-report-panel scroll-mt-24 min-w-0 p-3`}>
      <div className="flex flex-col gap-3 xl:flex-row xl:flex-wrap xl:items-center xl:justify-between">
        <div className="flex flex-wrap items-center gap-3">
          <div className="rounded-xl bg-cyan-500/10 p-2.5 text-cyan-400">
            <FileText size={22} />
          </div>
          <h2 className="text-lg font-bold text-white">Payroll report</h2>
        </div>
        <div className="flex min-w-0 max-w-full flex-col gap-2 sm:flex-row sm:flex-wrap sm:items-stretch">
          <select
            value={selectedWeekStart}
            onChange={(event) => setSelectedWeekStart(event.target.value)}
            disabled={loading}
            aria-label="Payroll week"
            className="min-h-10 w-full min-w-0 max-w-full rounded-lg border border-slate-700 bg-[#08101c] px-3 py-2 text-sm font-semibold text-white outline-none transition focus:border-cyan-500 disabled:opacity-60 sm:w-auto"
            title="Payroll week"
          >
            {weekOptions.map((week) => (
              <option key={week.value} value={week.value}>
                {week.label}
              </option>
            ))}
          </select>
          <div className="grid w-full min-w-0 gap-2 rounded-lg border border-slate-800 bg-slate-950/40 p-2 sm:w-[632px] sm:grid-cols-[minmax(0,1fr)_208px]">
            <div className="grid min-w-0 gap-2">
              {PAYROLL_REPORT_LOCATIONS.map(({ code, label }) => (
                <div key={code} role="group" aria-label={`${label} payroll reports`} className="grid grid-cols-[minmax(0,1fr)_minmax(0,1.5fr)] items-stretch gap-2">
                  <button
                    type="button"
                    onClick={() => handlePayrollPdfReport(code)}
                    disabled={loading}
                    className="inline-flex min-w-0 items-center justify-center gap-2 rounded-lg border border-cyan-500/30 bg-cyan-500/10 px-3 py-2 text-xs font-semibold text-cyan-300 transition hover:bg-cyan-500/20 disabled:opacity-60 sm:text-sm"
                  >
                    <FileText size={16} className="shrink-0" />
                    Payroll PDF {code}
                  </button>

                  <button
                    type="button"
                    onClick={() => handlePayrollPdfReport(code, true)}
                    disabled={loading}
                    className="inline-flex min-w-0 items-center justify-center gap-2 rounded-lg border border-amber-500/30 bg-amber-500/10 px-3 py-2 text-xs font-semibold text-amber-300 transition hover:bg-amber-500/20 disabled:opacity-60 sm:text-sm"
                  >
                    <FileText size={16} className="shrink-0" />
                    Excluded Payroll PDF {code}
                  </button>
                </div>
              ))}
            </div>
            <div className="grid min-w-0 grid-rows-2 gap-2" data-testid="check-actions">
              <button type="button" onClick={()=>{if(!getPayrollReserveReadOnly())setManualCheckOpen(true)}} disabled={reserveReadOnly} title={reserveReadOnly ? 'Payroll reserve is read-only' : undefined} className="inline-flex h-10 w-full items-center justify-center gap-2 whitespace-nowrap rounded-lg border border-cyan-500/30 bg-cyan-500/10 px-3 py-2 text-sm font-semibold text-cyan-300 transition hover:bg-cyan-500/20">
                <FilePlus2 size={17} className="shrink-0" />Blank check
              </button>
              <button type="button" onClick={()=>setPrintedChecksOpen(true)} className="inline-flex h-10 w-full items-center justify-center gap-2 whitespace-nowrap rounded-lg border border-cyan-500/30 bg-cyan-500/10 px-3 py-2 text-sm font-semibold text-cyan-300 transition hover:bg-cyan-500/20">
                <Files size={17} className="shrink-0" />Printed checks
              </button>
            </div>
          </div>
        </div>
      </div>

      {error ? (
        <div className="mt-3 rounded-lg border border-red-500/30 bg-red-500/10 px-3 py-2 text-sm text-red-300">
          {error}
        </div>
      ) : null}
      {!manualCheckOpen && manualCheckRequest?.request?.reservation?.status === 'printing' && (
        <p role="status" className="mt-3 rounded-lg border border-amber-500/40 bg-amber-500/10 px-4 py-2 text-sm text-amber-100">
          Manual check #{manualCheckRequest.request.reservation.check_number} needs a print result. Reopen Blank check to confirm.
        </p>
      )}
      {manualCheckOpen && <ManualCheckDialog employees={employees} pendingRequest={manualCheckRequest} onRequestState={setManualCheckRequest} onClose={()=>setManualCheckOpen(false)} />}
      {printedChecksOpen && <div style={{display:archivedCheck ? 'none' : undefined}}>
        <PrintedChecksDialog active={!archivedCheck} refreshKey={archiveRevision} onClose={()=>setPrintedChecksOpen(false)} onOpenCheck={setArchivedCheck} onSaved={handleArchivedCheckSaved} />
      </div>}
      {printedChecksOpen && archivedCheck && <ArchivedCheckDetails check={archivedCheck} onClose={()=>setArchivedCheck(null)}
        onChange={receipt=>{
          setArchiveRevision(value=>value+1)
          if (receipt) Promise.resolve().then(()=>onCheckSaved?.(receipt)).catch(()=>setError('Replacement saved. Reload to refresh payroll totals.'))
        }} />}
    </div>
  )
}
