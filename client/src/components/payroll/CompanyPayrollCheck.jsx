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

function stubMoney(value) {
  return `$${Math.round(Number(value || 0)).toLocaleString('en-US')}`
}

function getEmployeeName(employee) {
  return [employee?.first_name, employee?.last_name].filter(Boolean).join(' ') || employee?.fullName || '—'
}

function getItemTotals(item) {
  return item?.checkTotals || item?.totals || {}
}

function getCompanyRows(groupedItems) {
  return (groupedItems || []).map((item) => {
    const employee = item.employee || {}
    const totals = getItemTotals(item)

    return {
      id: employee.id || employee.employee_number || getEmployeeName(employee),
      employee,
      name: item.fullName || getEmployeeName(employee),
      employeeNumber: employee.employee_number || '',
      hours: Number(totals.mainHours || totals.taxableHours || item.regularHours || 0) +
        Number(totals.overtimeHours || item.overtimeHours || 0),
      regularHours: Number(totals.mainHours || totals.taxableHours || item.regularHours || 0),
      overtimeHours: Number(totals.overtimeHours || item.overtimeHours || 0),
      grossPay: Number(totals.totalLabor || item.grossPay || 0),
      netPay: Number(totals.netPay || item.netPay || 0),
    }
  })
}

function CompanyStubCopy({
  title,
  companyName,
  groupedItems,
  periodStart,
  periodEnd,
  totals,
  checkNumber,
  payDate,
  checkAmount,
}) {
  const displayTotals = {
    ...(totals || {}),
    netPay: checkAmount ?? totals?.netPay,
  }
  const payDateText = payDate ? formatDate(payDate) : new Date().toLocaleDateString('en-US')
  const checkNumberTop = canonicalCheckNumber(checkNumber) ?? '—'
  const companyRows = getCompanyRows(groupedItems)

  const totalHours = companyRows.reduce((sum, row) => sum + Number(row.hours || 0), 0)

  const deductionRows = [
    { label: 'Employee Tax', value: displayTotals?.employeeTaxNum },
    { label: 'Rent', value: displayTotals?.rentNum },
    { label: 'Electric', value: displayTotals?.electricNum },
    { label: 'Water', value: displayTotals?.waterNum },
    { label: 'Clean', value: displayTotals?.cleanNum },
    { label: 'Transport', value: displayTotals?.transportNum },
  ].filter((row) => Number(row.value || 0) !== 0)

  return (
    <div
      className="payroll-stub-copy"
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

        <div style={{ textAlign: 'right', fontSize: '11px', lineHeight: 1.35 }}>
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
          fontSize: '11px',
          lineHeight: 1.05,
        }}
      >
        <div>
          <strong>Company:</strong> {companyName || '—'}
        </div>

        <div>
          <strong>Workers:</strong> {companyRows.length}
        </div>

        <div>
          <strong>Period:</strong> {formatDate(periodStart)} - {formatDate(periodEnd)}
        </div>

        <div>
          <strong>Total Hours:</strong> {totalHours.toFixed(2)}
        </div>
      </div>

      <div style={{ display: 'grid', gridTemplateColumns: '1.2fr 0.8fr', gap: '6px' }}>
        <table style={stubTableStyle}>
          <thead>
            <tr>
              <th style={th}>WORKER</th>
              <th style={th}>REG H</th>
              <th style={th}>OT H</th>
              <th style={th}>AMOUNT</th>
            </tr>
          </thead>

          <tbody>
            {companyRows.length === 0 ? (
              <tr>
                <td style={td} colSpan={4}>No workers</td>
              </tr>
            ) : (
              companyRows.map((row) => (
                <tr key={row.id}>
                  <td style={td}>
                    {row.name}
                    {row.employeeNumber ? ` #${row.employeeNumber}` : ''}
                  </td>
                  <td style={td}>{Number(row.regularHours || 0).toFixed(2)}</td>
                  <td style={td}>{Number(row.overtimeHours || 0).toFixed(2)}</td>
                  <td style={td}>{stubMoney(row.netPay || row.grossPay)}</td>
                </tr>
              ))
            )}

            <tr>
              <td style={tdBold}>TOTAL</td>
              <td style={tdBold}>{Number(totals?.mainHours || totals?.taxableHours || 0).toFixed(2)}</td>
              <td style={tdBold}>{Number(totals?.overtimeHours || 0).toFixed(2)}</td>
              <td style={tdBold}>{stubMoney(totals?.netPay || totals?.totalLabor)}</td>
            </tr>
          </tbody>
        </table>

        <div>
          <table style={stubTableStyle}>
            <thead>
              <tr>
                <th style={th}>SUMMARY</th>
                <th style={th}>AMOUNT</th>
              </tr>
            </thead>

            <tbody>
              <tr>
                <td style={td}>Regular Pay</td>
                <td style={td}>{stubMoney(totals?.mainLabor || totals?.taxableLabor)}</td>
              </tr>

              {Number(totals?.overtimeLabor || 0) > 0 ? (
                <tr>
                  <td style={td}>Overtime Pay</td>
                  <td style={td}>{stubMoney(totals?.overtimeLabor)}</td>
                </tr>
              ) : null}

              <tr>
                <td style={tdBold}>Gross Pay</td>
                <td style={tdBold}>{stubMoney(totals?.totalLabor)}</td>
              </tr>

              {deductionRows.map((row) => (
                <tr key={row.label}>
                  <td style={td}>{row.label}</td>
                  <td style={td}>{stubMoney(row.value)}</td>
                </tr>
              ))}

              <tr>
                <td style={tdBold}>Net Pay</td>
                <td style={tdBold}>{stubMoney(displayTotals?.netPay || displayTotals?.totalLabor)}</td>
              </tr>
            </tbody>
          </table>
        </div>
      </div>
    </div>
  )
}

export default function CompanyPayrollCheck({
  companyName,
  groupedItems = [],
  totals,
  periodStart,
  periodEnd,
  checkNumber,
  payDate,
  checkAmount,
  preloadedMicrFont = false,
  printMode = 'copy',
  originalPrintPermit,
  payerName = 'FARMPLAST LLC',
  payerAddress1 = '125 EAST HALSEY ROAD',
  payerAddress2 = 'PARSIPPANY, NJ 07054',
  showEmployeeCopy = true,
  showEmployerCopy = true,
}) {
  return (
    <div className="print-payroll-sheet payroll-check-page bg-white">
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

      <div className="print-modal-sheet">
        <CheckStockPrint
          fullName={companyName || '—'}
          totals={totals}
          periodStart={periodStart}
          periodEnd={periodEnd}
          checkNumber={checkNumber}
          printMode={printMode}
          originalPrintPermit={originalPrintPermit}
          payDate={payDate}
          checkAmount={checkAmount ?? totals?.netPay ?? totals?.totalLabor ?? 0}
          companyName={payerName}
          companyAddress1={payerAddress1}
          companyAddress2={payerAddress2}
        />
      </div>

      <div className="print-report-sheet">
        {showEmployeeCopy ? (
          <>
            <CompanyStubCopy
              title="FARMPLAST LLC. EMPLOYEE COPY"
              companyName={companyName}
              groupedItems={groupedItems}
              periodStart={periodStart}
              periodEnd={periodEnd}
              totals={totals}
              checkNumber={checkNumber}
              payDate={payDate}
              checkAmount={checkAmount}
            />
          </>
        ) : null}

        {showEmployerCopy ? (
          <div style={{ marginTop: '50mm' }}>
            <CompanyStubCopy
              title="FARMPLAST LLC. EMPLOYER COPY"
              companyName={companyName}
              groupedItems={groupedItems}
              periodStart={periodStart}
              periodEnd={periodEnd}
              totals={totals}
              checkNumber={checkNumber}
              payDate={payDate}
              checkAmount={checkAmount}
            />
          </div>
        ) : null}
      </div>
    </div>
  )
}
