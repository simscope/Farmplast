import React from 'react'
import micrFontUrl from '../../assets/fonts/MICRE13B.ttf'
import CheckStockPrint from './CheckStockPrint'
import { canonicalCheckNumber } from '../../utils/checkStock'

const stubTableStyle = {
  width: '100%',
  borderCollapse: 'collapse',
  fontSize: '10.5px',
}

const th = {
  border: '1px solid #222',
  padding: '1px 3px',
  background: '#efefef',
  textAlign: 'left',
  fontWeight: 700,
  lineHeight: 1.05,
}

const td = {
  border: '1px solid #222',
  padding: '1px 3px',
  lineHeight: 1.05,
}

const tdBold = {
  border: '1px solid #222',
  padding: '1px 3px',
  fontWeight: 700,
  lineHeight: 1.05,
}

// Measured from the unchanged full hourly template (seven dates/seven taxes).
// Archive copies keep these anchors even when original section data is absent.
const archiveStubHeight = '70.466mm'
const archiveEmployeeTop = '2mm'
const archiveEmployerTop = '95.461mm'

function formatDate(value) {
  if (!value) return '—'

  if (typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value)) {
    const [year, month, day] = value.split('-')
    return `${month}/${day}/${year}`
  }

  const date = new Date(value)
  if (Number.isNaN(date.getTime())) return value

  return date.toLocaleDateString('en-US', {
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  })
}

function formatTime(value) {
  if (!value) return ''

  const text = String(value).trim()
  const match = text.match(/^(\d{1,2}):(\d{2})(?::\d{2})?$/)
  if (!match) return text

  let hour = Number(match[1])
  const minute = match[2]

  if (!Number.isFinite(hour) || hour < 0 || hour > 23) return text

  const suffix = hour >= 12 ? 'PM' : 'AM'
  hour = hour % 12
  if (hour === 0) hour = 12

  return `${hour}:${minute} ${suffix}`
}

function getDayShort(value) {
  if (!value) return ''
  const date = new Date(`${value}T00:00:00`)
  if (Number.isNaN(date.getTime())) return ''
  return ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'][date.getDay()]
}

function addDays(dateStr, days) {
  const date = new Date(`${dateStr}T00:00:00`)
  date.setDate(date.getDate() + days)

  const year = date.getFullYear()
  const month = String(date.getMonth() + 1).padStart(2, '0')
  const day = String(date.getDate()).padStart(2, '0')

  return `${year}-${month}-${day}`
}

function buildWeeklyRows(totals, periodStart, archiveLayout = false) {
  const rowsFromTotals = Array.isArray(totals?.filteredForView)
    ? totals.filteredForView
    : Array.isArray(totals?.weeklyRows)
      ? totals.weeklyRows
      : Array.isArray(totals?.rows)
        ? totals.rows
        : []

  const byDate = {}

  rowsFromTotals.forEach((row) => {
    if (row?.work_date) byDate[row.work_date] = row
  })

  if (!periodStart) {
    return rowsFromTotals
      .filter((row) => row?.work_date)
      .sort((a, b) => String(a.work_date).localeCompare(String(b.work_date)))
  }

  const result = []

  for (let i = 0; i < 7; i += 1) {
    const dateStr = addDays(periodStart, i)
    const sourceRow = byDate[dateStr] || {}

    if (archiveLayout) {
      const known = value => value !== null && value !== undefined && value !== '' && Number.isFinite(Number(value)) ? Number(value) : null
      result.push({
        ...sourceRow,
        work_date:dateStr,
        time_in:sourceRow.time_in ?? null,
        time_out:sourceRow.time_out ?? null,
        lunch_hours:known(sourceRow.lunch_hours),
        downtime_hours:known(sourceRow.downtime_hours),
        reg_hours:sourceRow.hoursUnavailable ? null : known(sourceRow.reg_hours),
      })
      continue
    }

    result.push({
      work_date: dateStr,
      time_in: sourceRow.time_in || '',
      time_out: sourceRow.time_out || '',
      lunch_hours: Number(sourceRow.lunch_hours || 0),
      downtime_hours: Number(sourceRow.downtime_hours || 0),
      reg_hours: Number(sourceRow.reg_hours || 0),
    })
  }

  return result
}

function stubMoney(value) {
  return `$${Math.round(Number(value || 0)).toLocaleString('en-US')}`
}

function stubMoneyCents(value) {
  return `$${Number(value || 0).toLocaleString('en-US', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  })}`
}

function taxLineLabel(tax) {
  const taxableWages = Number(tax?.taxableWages || 0)

  if (taxableWages > 0) {
    return `${tax.label} (${stubMoneyCents(taxableWages)} taxable)`
  }

  return tax?.label || ''
}

function getPayeeName(employee, fullName) {
  if (employee?.employer_form === 'Other' && employee?.company_name) {
    return employee.company_name
  }

  return fullName || [employee?.first_name, employee?.last_name].filter(Boolean).join(' ') || '—'
}

function archivePayeeFontSize(payee) {
  const maximumPt = 5.1 * 72 / 25.4
  const context = typeof document === 'undefined' ? null : document.createElement('canvas').getContext('2d')
  if (context) context.font = `500 ${maximumPt}pt Arial`
  const measured = context ? context.measureText(payee).width : String(payee).length * maximumPt * 0.8
  const available = 112 * 96 / 25.4
  return measured <= available ? '5.1mm' : `${maximumPt * available / Math.max(1, measured)}pt`
}

const sectionSource = section => section?.source || section?.status
const knownNumber = value => value !== null && value !== undefined && value !== '' && Number.isFinite(Number(value))
const archiveNumber = value => knownNumber(value) ? Number(value).toFixed(2) : '—'
const provenanceLabels = { snapshot:'Original', reconstructed:'Restored', unavailable:'Unavailable', 'recorded-total':'Recorded total', 'ledger-reconstruction':'Restored' }

function SectionTitle({ children, archiveLayout, section }) {
  return <div style={{ marginBottom:'2px', fontSize:'11px', fontWeight:800, lineHeight:1.05, ...(archiveLayout ? { display:'flex', justifyContent:'space-between', gap:'4px' } : {}) }}>
    <span>{children}</span>
    {archiveLayout && sectionSource(section) && <span title={section?.reason || ''} style={{ fontSize:'8px', fontWeight:400, whiteSpace:'nowrap', alignSelf:'center' }}>{provenanceLabels[sectionSource(section)] || sectionSource(section)}</span>}
  </div>
}

function WeeklyTimeReport({ totals, periodStart, archiveLayout = false }) {
  if (!archiveLayout && totals?.taxMeta?.historicalTimeRecordsUnavailable) {
    return <p style={{ fontSize: '9px' }}>Original time details were not saved with this payment.</p>
  }
  const weeklyRows = buildWeeklyRows(totals, periodStart, archiveLayout)
  const showLunch = archiveLayout || weeklyRows.some((row) => Number(row.lunch_hours || 0) > 0)
  const showDowntime = archiveLayout || weeklyRows.some((row) => Number(row.downtime_hours || 0) > 0)
  const allDailyHoursKnown = weeklyRows.every(row => knownNumber(row.reg_hours))
  const savedHoursKnown = knownNumber(totals?.mainHours) && knownNumber(totals?.overtimeHours)
  const totalReg = archiveLayout && !allDailyHoursKnown
    ? savedHoursKnown ? Number(totals.mainHours) + Number(totals.overtimeHours) : null
    : weeklyRows.reduce((sum, row) => sum + Number(row.reg_hours || 0), 0)

  if (!weeklyRows.length) return null

  return (
    <div data-archive-section={archiveLayout ? 'time' : undefined} data-provenance={archiveLayout ? sectionSource(totals?.archiveRestoration?.time) : undefined}>
      <SectionTitle archiveLayout={archiveLayout} section={totals?.archiveRestoration?.time}>WEEKLY TIME REPORT</SectionTitle>

      <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: '9px', lineHeight: 1.02 }}>
        <colgroup>
          <col style={{ width: '20%' }} />
          <col style={{ width: '12%' }} />
          <col style={{ width: '17%' }} />
          <col style={{ width: '17%' }} />
          {showLunch ? <col style={{ width: '12%' }} /> : null}
          {showDowntime ? <col style={{ width: '14%' }} /> : null}
          <col style={{ width: '8%' }} />
        </colgroup>
        <thead>
          <tr>
            <th style={th}>DATE</th>
            <th style={th}>DAY</th>
            <th style={th}>TIME IN</th>
            <th style={th}>TIME OUT</th>
            {showLunch ? <th style={th}>LUNCH</th> : null}
            {showDowntime ? <th style={th}>DOWNTIME</th> : null}
            <th style={th}>REG</th>
          </tr>
        </thead>

        <tbody>
          {weeklyRows.map((row) => (
            <tr key={row.work_date}>
              <td style={td}>{formatDate(row.work_date)}</td>
              <td style={td}>{getDayShort(row.work_date)}</td>
              <td style={td}>{archiveLayout ? formatTime(row.time_in) || '—' : formatTime(row.time_in)}</td>
              <td style={td}>{archiveLayout ? formatTime(row.time_out) || '—' : formatTime(row.time_out)}</td>

              {showLunch ? (
                <td style={td}>
                  {archiveLayout ? archiveNumber(row.lunch_hours) : Number(row.lunch_hours || 0) > 0
                    ? Number(row.lunch_hours || 0).toFixed(2)
                    : ''}
                </td>
              ) : null}

              {showDowntime ? (
                <td style={td}>
                  {archiveLayout ? archiveNumber(row.downtime_hours) : Number(row.downtime_hours || 0) > 0
                    ? Number(row.downtime_hours || 0).toFixed(2)
                    : ''}
                </td>
              ) : null}

              <td style={td}>
                {archiveLayout ? archiveNumber(row.reg_hours) : Number(row.reg_hours || 0) > 0 ? Number(row.reg_hours || 0).toFixed(2) : ''}
              </td>
            </tr>
          ))}

          <tr>
            <td style={tdBold}>TOTAL</td>
            <td style={tdBold}></td>
            <td style={tdBold}></td>
            <td style={tdBold}></td>
            {showLunch ? <td style={tdBold}></td> : null}
            {showDowntime ? <td style={tdBold}></td> : null}
            <td style={tdBold}>{archiveLayout ? archiveNumber(totalReg) : totalReg.toFixed(2)}</td>
          </tr>
        </tbody>
      </table>
    </div>
  )
}

function EmployeeTaxBreakdown({ totals, archiveLayout = false }) {
  const employeeTaxes = Array.isArray(totals?.employeeTaxes)
    ? totals.employeeTaxes.filter((tax) => archiveLayout ? knownNumber(tax?.amount) : Number(tax?.amount || 0) !== 0)
    : []
  if (archiveLayout && !employeeTaxes.length && knownNumber(totals?.employeeTaxNum)) {
    employeeTaxes.push({ key:'recordedEmployeeTaxes', label:'Employee tax as paid', amount:Number(totals.employeeTaxNum) })
  }
  const visibleTaxes = archiveLayout
    ? [...employeeTaxes, ...Array.from({ length:Math.max(0, 7 - employeeTaxes.length) }, (_, index) => ({ key:`unavailable-${index}`, unavailable:true }))]
    : employeeTaxes

  if (!archiveLayout && !employeeTaxes.length) return null

  return (
    <div data-archive-section={archiveLayout ? 'taxes' : undefined} data-provenance={archiveLayout ? sectionSource(totals?.archiveRestoration?.taxes) : undefined}>
      <SectionTitle archiveLayout={archiveLayout} section={totals?.archiveRestoration?.taxes}>EMPLOYEE TAXES</SectionTitle>

      <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: '9px', lineHeight: 1.02 }}>
        <thead>
          <tr>
            <th style={th}>TAX</th>
            <th style={{ ...th, width: '24%', textAlign: 'right' }}>AMOUNT</th>
          </tr>
        </thead>

        <tbody>
          {visibleTaxes.map((tax) => (
            <tr key={tax.key || tax.label}>
              <td style={td}>{tax.unavailable ? '—' : taxLineLabel(tax)}</td>
              <td style={{ ...td, textAlign: 'right', whiteSpace: 'nowrap' }}>
                {tax.unavailable ? '—' : stubMoneyCents(tax.amount)}
              </td>
            </tr>
          ))}

          <tr>
            <td style={tdBold}>TOTAL EMPLOYEE TAXES</td>
            <td style={{ ...tdBold, textAlign: 'right', whiteSpace: 'nowrap' }}>
              {archiveLayout && !knownNumber(totals?.employeeTaxNum) ? '—' : stubMoneyCents(archiveLayout ? totals.employeeTaxNum :
                employeeTaxes.reduce((sum, tax) => sum + Number(tax.amount || 0), 0)
              )}
            </td>
          </tr>
        </tbody>
      </table>
    </div>
  )
}

function PayrollStubCopy({
  title,
  employee,
  fullName,
  periodStart,
  periodEnd,
  totals,
  checkNumber,
  payDate,
  checkAmount,
  archiveLayout = false,
}) {
  const baseMoney = totals?.taxMeta?.jurisdiction === 'PA' ? stubMoneyCents : stubMoney
  const formatStubMoney = value => !archiveLayout ? baseMoney(value) : !knownNumber(value) ? '—'
    : totals?.taxMeta?.jurisdiction === 'PA' || !Number.isInteger(Number(value)) ? stubMoneyCents(value) : stubMoney(value)
  const payeeName = getPayeeName(employee, fullName)
  const displayTotals = {
    ...(totals || {}),
    netPay: checkAmount ?? totals?.netPay,
  }

  const payDateText = payDate ? formatDate(payDate) : new Date().toLocaleDateString('en-US')
  const checkNumberTop = canonicalCheckNumber(checkNumber) ?? '—'

  const deductionRows = [
    { label: 'Employee Tax', value: displayTotals?.employeeTaxNum, ytdValue: displayTotals?.ytdEmployeeTaxes },
    { label: 'Rent', value: displayTotals?.rentNum, ytdValue: displayTotals?.ytdRent },
    { label: 'Electric', value: displayTotals?.electricNum, ytdValue: displayTotals?.ytdElectric },
    { label: 'Water', value: displayTotals?.waterNum, ytdValue: displayTotals?.ytdWater },
    { label: 'Clean', value: displayTotals?.cleanNum, ytdValue: displayTotals?.ytdClean },
    { label: 'Transport', value: displayTotals?.transportNum, ytdValue: displayTotals?.ytdTransport },
  ].filter((row) => Number(row.value || 0) !== 0)
  const dense = archiveLayout && (deductionRows.length > 3 || payeeName.length > 65)
  const ytdSection = totals?.archiveRestoration?.ytd
  const ytdUnavailable = archiveLayout && sectionSource(ytdSection) === 'unavailable'

  return (
    <div
      className="payroll-stub-copy"
      data-archive-stub={archiveLayout || undefined}
      style={{
        border: '1px solid #222',
        padding: '5px 8px',
        marginBottom: '4px',
        fontFamily: 'Arial, Helvetica, sans-serif',
        fontSize: '11px',
        lineHeight: 1.05,
        color: 'black',
        background: 'white',
        boxSizing: 'border-box',
        pageBreakInside: 'avoid',
        ...(archiveLayout ? { minHeight:archiveStubHeight } : {}),
      }}
    >
      <div
        style={{
          display: 'flex',
          justifyContent: 'space-between',
          alignItems: 'center',
          borderBottom: '1px solid #444',
          paddingBottom: '3px',
          marginBottom: '4px',
        }}
      >
        <div style={{ fontWeight: 800, fontSize: '14px', letterSpacing: '0.4px' }}>
          {title}
        </div>

        <div style={{ textAlign: 'right', fontSize:dense ? '9.5px' : '11px', lineHeight: 1.35 }}>
          <div>
            <strong>Check #:</strong> {checkNumberTop}
          </div>
          <div>
            <strong>Pay Date:</strong> {payDateText}
          </div>
        </div>
      </div>

      <div
        style={{
          display: 'grid',
          gridTemplateColumns: '1fr 1fr',
          gap: '2px 20px',
          marginBottom: '4px',
          fontSize:dense ? '9.5px' : '11px',
          lineHeight: 1.05,
        }}
      >
        <div>
          <strong>Employee:</strong> {payeeName}
        </div>

        <div>
          <strong>Employee #:</strong> {employee?.employee_number || '—'}
        </div>

        <div>
          <strong>Period:</strong> {formatDate(periodStart)} - {formatDate(periodEnd)}
        </div>

        <div>
          <strong>Pay Type:</strong> {employee?.pay_type || '—'}
        </div>
      </div>

      <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '6px' }}>
        <table style={{ ...stubTableStyle, ...(dense ? { fontSize:'9.5px' } : {}) }}>
          <thead>
            <tr>
              <th style={th}>EARNINGS</th>
              <th style={th}>HOURS</th>
              <th style={th}>AMOUNT</th>
            </tr>
          </thead>

          <tbody>
            <tr>
              <td style={td}>{!archiveLayout && displayTotals?.taxMeta?.historicalBreakdownUnavailable ? 'Recorded Earnings' : 'Regular Pay'}</td>
              <td style={td}>{archiveLayout ? archiveNumber(displayTotals?.mainHours) : displayTotals?.taxMeta?.historicalBreakdownUnavailable ? '—' : Number(displayTotals?.mainHours || 0).toFixed(2)}</td>
              <td style={td}>{archiveLayout && displayTotals?.taxMeta?.historicalBreakdownUnavailable ? '—' : formatStubMoney(displayTotals?.mainLabor)}</td>
            </tr>

            {archiveLayout || Number(displayTotals?.overtimeHours || 0) > 0 || Number(displayTotals?.overtimeLabor || 0) > 0 ? (
              <tr>
                <td style={td}>Overtime Pay</td>
                <td style={td}>{archiveLayout ? archiveNumber(displayTotals?.overtimeHours) : Number(displayTotals?.overtimeHours || 0).toFixed(2)}</td>
                <td style={td}>{archiveLayout && displayTotals?.taxMeta?.historicalBreakdownUnavailable ? '—' : formatStubMoney(displayTotals?.overtimeLabor)}</td>
              </tr>
            ) : null}

            <tr>
              <td style={tdBold}>Gross Pay</td>
              <td style={tdBold}></td>
              <td style={tdBold}>{formatStubMoney(displayTotals?.totalLabor)}</td>
            </tr>
          </tbody>
        </table>

        <table style={{ ...stubTableStyle, ...(dense ? { fontSize:'9.5px' } : {}) }}>
          <thead>
            <tr>
              <th style={th}>DEDUCTIONS</th>
              <th style={th}>AMOUNT</th>
              <th style={th} data-provenance={archiveLayout ? sectionSource(ytdSection) : undefined} title={archiveLayout ? ytdSection?.reason || '' : undefined}>YEAR TO DATE{archiveLayout && sectionSource(ytdSection) && <span style={{ fontSize:'7.5px', fontWeight:400 }}> · {provenanceLabels[sectionSource(ytdSection)] || sectionSource(ytdSection)}</span>}</th>
            </tr>
          </thead>

          <tbody>
            {deductionRows.map((row) => (
              <tr key={row.label}>
                <td style={td}>{row.label}</td>
                <td style={td}>{formatStubMoney(row.value)}</td>
                <td style={td}>
                  {archiveLayout && (ytdUnavailable || !knownNumber(row.ytdValue)) ? '—' : row.ytdValue === undefined
                    ? ''
                    : row.label === 'Employee Tax'
                      ? stubMoneyCents(row.ytdValue)
                      : formatStubMoney(row.ytdValue)}
                </td>
              </tr>
            ))}

            <tr>
              <td style={tdBold}>Net Pay</td>
              <td style={tdBold}>{formatStubMoney(displayTotals?.netPay)}</td>
              <td style={tdBold}>
                {archiveLayout && (ytdUnavailable || !knownNumber(displayTotals?.ytdNetPay)) ? '—' : displayTotals?.ytdNetPay === undefined ? '' : formatStubMoney(displayTotals.ytdNetPay)}
              </td>
            </tr>
          </tbody>
        </table>
      </div>

      <div
        style={{
          display: 'grid',
          gridTemplateColumns: archiveLayout || Array.isArray(displayTotals?.employeeTaxes) && displayTotals.employeeTaxes.length
            ? '0.98fr 1.02fr'
            : '1fr',
          gap: '6px',
          marginTop: '4px',
          alignItems: 'start',
        }}
      >
        <WeeklyTimeReport totals={displayTotals} periodStart={periodStart} archiveLayout={archiveLayout}/>
        <EmployeeTaxBreakdown totals={displayTotals} archiveLayout={archiveLayout}/>
      </div>
    </div>
  )
}

export default function PayrollCheck({
  employee,
  fullName,
  totals,
  periodStart,
  periodEnd,
  checkNumber,
  payDate,
  checkAmount,
  manualFields,
  printMode = 'copy',
  originalPrintPermit,
  preloadedMicrFont = false,
  archiveLayout = false,
  companyName = 'FARMPLAST LLC',
  companyAddress1 = '125 EAST HALSEY ROAD',
  companyAddress2 = 'PARSIPPANY, NJ 07054',
  showEmployeeCopy = true,
  showEmployerCopy = true,
}) {
  const employeeCopy = <PayrollStubCopy
    title="FARMPLAST LLC. EMPLOYEE COPY" employee={employee} fullName={fullName}
    periodStart={periodStart} periodEnd={periodEnd} totals={totals} checkNumber={checkNumber}
    payDate={payDate} checkAmount={checkAmount} archiveLayout={archiveLayout}
  />
  return (
    <div className="print-payroll-sheet payroll-check-page bg-white" data-archive-layout={archiveLayout && manualFields == null || undefined}
      style={archiveLayout ? { '--archive-payee-font-size':archivePayeeFontSize(getPayeeName(employee, fullName)) } : undefined}>
      <style>{`
        ${preloadedMicrFont ? '' : `@font-face {
          font-family: 'MICR E13B';
          src: url(${micrFontUrl}) format('truetype');
          font-weight: 400;
          font-style: normal;
          font-display: swap;
        }`}

        .payroll-micr {
          font-family: 'MICR E13B' !important;
          font-size: 12pt;
          font-weight: 400;
          font-synthesis: none;
          font-kerning: none;
          font-variant-ligatures: none;
          letter-spacing: 0;
          white-space: nowrap;
        }

        .print-payroll-sheet[data-archive-layout] > .print-modal-sheet > .payroll-check-stock > .payroll-check-payee {
          max-width: 112mm !important;
          font-size: var(--archive-payee-font-size) !important;
        }

        .print-payroll-sheet {
          width: 215.9mm;
          height: 279.4mm;
          min-height: 279.4mm;
          background: white;
          color: black;
          box-sizing: border-box;
          overflow: hidden;
          -webkit-print-color-adjust: exact;
          print-color-adjust: exact;
        }

        .print-modal-sheet {
          width: 215.9mm;
          height: 88.9mm;
          min-width: 215.9mm;
          min-height: 88.9mm;
          display: block;
          overflow: hidden;
          flex: 0 0 auto;
          background: white;
        }

        .print-report-sheet {
          background: white;
          padding: 2mm 4mm;
          box-sizing: border-box;
        }

        .print-tear-line {
          display: none;
        }

        @page {
          size: 215.9mm 279.4mm;
          margin: 0;
        }

        @media print {
          .print-payroll-sheet {
            position: relative !important;
            width: 215.9mm !important;
            height: 279.4mm !important;
            min-width: 215.9mm !important;
            min-height: 279.4mm !important;
            margin: 0 !important;
            padding: 0 !important;
            background: white !important;
            box-shadow: none !important;
            overflow: hidden !important;
            page-break-after: always !important;
            break-after: page !important;
          }

          .print-payroll-sheet:last-child {
            page-break-after: auto !important;
            break-after: auto !important;
          }

          .print-modal-sheet {
            width: 215.9mm !important;
            height: 88.9mm !important;
            min-width: 215.9mm !important;
            min-height: 88.9mm !important;
            margin: 0 !important;
            padding: 0 !important;
            background: white !important;
            box-shadow: none !important;
            overflow: hidden !important;
          }

          .print-report-sheet {
            width: 215.9mm !important;
            margin: 0 !important;
            padding: 2mm 4mm !important;
            background: white !important;
            box-shadow: none !important;
          }

          .print-tear-line {
            display: none !important;
          }

          .no-print {
            display: none !important;
            visibility: hidden !important;
          }
        }
      `}</style>

      {Array.from({ length:manualFields != null ? 3 : 1 }, (_, copy) => <div key={copy} className="print-modal-sheet">
        <CheckStockPrint
          employee={employee}
          fullName={fullName}
          totals={totals}
          periodStart={periodStart}
          periodEnd={periodEnd}
          checkNumber={checkNumber}
          printMode={copy === 0 ? printMode : 'copy'}
          originalPrintPermit={copy === 0 ? originalPrintPermit : undefined}
          payDate={payDate}
          checkAmount={checkAmount}
          manualFields={manualFields}
          companyName={companyName}
          companyAddress1={companyAddress1}
          companyAddress2={companyAddress2}
        />
      </div>)}

      {manualFields == null && <div className="print-report-sheet" style={archiveLayout ? { position:'relative', height:'190.5mm' } : undefined}>
        {showEmployeeCopy ? (
          archiveLayout ? <div style={{ position:'absolute', top:archiveEmployeeTop, left:'4mm', right:'4mm' }}>{employeeCopy}</div> : employeeCopy
        ) : null}

        {showEmployerCopy ? (
  <div style={archiveLayout ? { position:'absolute', top:archiveEmployerTop, left:'4mm', right:'4mm' } : { marginTop:'23mm' }}>
    <PayrollStubCopy
      title="FARMPLAST LLC. EMPLOYER COPY"
      employee={employee}
      fullName={fullName}
      periodStart={periodStart}
      periodEnd={periodEnd}
      totals={totals}
      checkNumber={checkNumber}
      payDate={payDate}
      checkAmount={checkAmount}
      archiveLayout={archiveLayout}
    />
  </div>
) : null}
      </div>}
    </div>
  )
}
