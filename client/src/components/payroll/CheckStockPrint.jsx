import React from 'react'
import { checkMicrFieldLayout, checkStockPresentation, MICR_BOTTOM_MM, MICR_TEXT_STYLE } from '../../utils/checkStock'
import { isOriginalCheckPrintPermit } from '../../utils/checkPrintReservations'

const CHECK_SIZE = {
  width: '215.9mm',
  height: '88.9mm',
}

const CHECK_COORDS = {
  company: { x: 28, y: 7 },
  checkNumber: { right: 16, y: 11 },

  payToLabel: { x: 16, y: 32 },
  payeeText: { x: 34, y: 33 },
  payeeLine: { x: 28, y: 38, w: 120 },

  dateLabel: { x: 151, y: 27 },
  dateText: { x: 164, y: 26 },
  dateLine: { x: 151, y: 30, w: 35 },

  // PNC scan guide, measured on the detached 215.9 × 88.9 mm stock:
  // x 152.4–209.55, y 38.10–53.34 mm. Center the 6 mm line at y 45.72.
  // Keep the previous 24 mm right inset for normal amounts, growing right
  // for long figures so they cannot run into the written amount.
  amountNumber: { x: 157.9, y: 42.72 },

  amountWordsText: { x: 18, y: 47 },
  amountWordsLine: { x: 14, y: 52, w: 137 },
  dollarsLabel: { x: 135, y: 48 },

  bank: { x: 20, y: 53 },

  forLabel: { x: 14, y: 67 },
  memoText: { x: 28, y: 66 },
  memoLine: { x: 22, y: 70, w: 75 },
  memoLine2: { x: 120, y: 70, w: 80 },

  globalOffset: { x: 0, y: 0 },
}

// The trial keeps the figure centered at 45.72 mm. Leave enough space
// below the payee rule for two 17.5 pt lines without moving the MICR band.
const LARGE_TEXT_COORDS = {
  ...CHECK_COORDS,
  amountNumber: { x: 157.9, y: 42.095 },
  amountWordsLine: { x: 14, y: 53.25, w: 137 },
  dollarsLabel: { x: 135, y: 49.25 },
  bank: { x: 20, y: 54.25 },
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

function numberToWordsUnder1000(n) {
  const ones = [
    'zero',
    'one',
    'two',
    'three',
    'four',
    'five',
    'six',
    'seven',
    'eight',
    'nine',
    'ten',
    'eleven',
    'twelve',
    'thirteen',
    'fourteen',
    'fifteen',
    'sixteen',
    'seventeen',
    'eighteen',
    'nineteen',
  ]

  const tens = [
    '',
    '',
    'twenty',
    'thirty',
    'forty',
    'fifty',
    'sixty',
    'seventy',
    'eighty',
    'ninety',
  ]

  if (n < 20) return ones[n]

  if (n < 100) {
    const ten = Math.floor(n / 10)
    const rest = n % 10
    return rest ? `${tens[ten]}-${ones[rest]}` : tens[ten]
  }

  const hundred = Math.floor(n / 100)
  const rest = n % 100

  return rest
    ? `${ones[hundred]} hundred ${numberToWordsUnder1000(rest)}`
    : `${ones[hundred]} hundred`
}

function numberToWords(n) {
  const num = Math.floor(Number(n || 0))

  if (num === 0) return 'zero'
  if (num < 1000) return numberToWordsUnder1000(num)

  if (num < 1000000) {
    const thousands = Math.floor(num / 1000)
    const rest = num % 1000

    return rest
      ? `${numberToWordsUnder1000(thousands)} thousand ${numberToWordsUnder1000(rest)}`
      : `${numberToWordsUnder1000(thousands)} thousand`
  }

  const millions = Math.floor(num / 1000000)
  const rest = num % 1000000

  return rest
    ? `${numberToWords(millions)} million ${numberToWords(rest)}`
    : `${numberToWords(millions)} million`
}

function payrollAmountParts(value) {
  // Match payrollPrintPayload's rounding and carry cents before formatting
  // either representation, including when editing an unstaged preview.
  const cents = Math.round((Number(value) + Number.EPSILON) * 100)
  if (!Number.isSafeInteger(cents) || cents < 0) return null
  const dollars = Math.floor(cents / 100)
  const fraction = String(cents % 100).padStart(2, '0')
  const text = `${numberToWords(dollars)} ${dollars === 1 ? 'dollar' : 'dollars'} and ${fraction}/100`
  return { dollars, fraction, words: text.charAt(0).toUpperCase() + text.slice(1) }
}

function getPayeeName(employee, fullName) {
  if (employee?.employer_form === 'Other' && employee?.company_name) {
    return employee.company_name
  }

  return fullName || [employee?.first_name, employee?.last_name].filter(Boolean).join(' ') || '—'
}

// Fit text to the available stock without truncating the printed value.
function fittedTextSize(text, widthMm, maximumPt, maximumSize, twoLines = false) {
  const context = typeof document === 'undefined' ? null : document.createElement('canvas').getContext('2d')
  if (context) context.font = `500 ${maximumPt}pt Arial`
  const measure = value => context ? context.measureText(value).width : String(value).length * maximumPt * 0.8
  const available = widthMm * 96 / 25.4
  let measured = measure(text)
  if (twoLines && measured > available) {
    // Fit at a real word boundary. Halving the full width can leave a third line.
    for (const { index } of text.matchAll(/ /g)) {
      measured = Math.min(measured, Math.max(measure(text.slice(0, index)), measure(text.slice(index + 1))))
      if (measured <= available) break
    }
  }
  return measured <= available ? maximumSize : `${maximumPt * available / Math.max(1, measured)}pt`
}

export default function CheckStockPrint({
  employee,
  fullName,
  totals,
  periodStart,
  periodEnd,
  checkNumber,
  printMode = 'copy',
  originalPrintPermit,
  payDate,
  checkAmount,
  manualFields,
  largeCheckText = false,
  companyName = 'FARMPLAST LLC',
  companyAddress1 = '125 EAST HALSEY ROAD',
  companyAddress2 = 'PARSIPPANY, NJ 07054',
}) {
  const manual = manualFields != null
  const coords = largeCheckText ? LARGE_TEXT_COORDS : CHECK_COORDS
  const payeeName = manual ? manualFields.payee : getPayeeName(employee, fullName)

  const dateObj = payDate ? new Date(`${payDate}T00:00:00`) : new Date()

  const dateText = manual && !payDate ? '' : Number.isNaN(dateObj.getTime())
    ? formatDate(payDate)
    : `${dateObj.getMonth() + 1}/${dateObj.getDate()}/${String(
        dateObj.getFullYear()
      ).slice(-2)}`

  const amount = manual ? manualFields.amount : payrollAmountParts(checkAmount ?? totals?.netPay ?? 0)
  const amountNumber = amount ? `$${amount.dollars}.${amount.fraction}` : ''
  const amountWords = amount?.words ?? ''
  const wordsSize = largeCheckText
    ? fittedTextSize(amountWords, 113, 17.5, '17.5pt', true)
    : fittedTextSize(amountWords, 115, 14, '14pt')
  // Very long amounts can use two lines above the rule. Keep the scan area clear.
  const wrapWords = parseFloat(wordsSize) < 10

  const presentation = checkStockPresentation({
    checkNumber,
    printMode,
    originalAuthorized: isOriginalCheckPrintPermit(originalPrintPermit, checkNumber),
  })

  const memoText =
    manual ? manualFields.memo : periodStart && periodEnd ? `${formatDate(periodStart)} - ${formatDate(periodEnd)}` : ''

  // Copies/drafts must omit the bank encoding from the DOM and saved PDF, not
  // merely cover it with a watermark. The same canonical number supplies both
  // the human-readable serial and its MICR representation on an original.
  const micrFields = presentation.original ? [
    { name: 'serial', text: `C${presentation.micrNumber}C` },
    { name: 'transit', text: 'A031201360A' },
    { name: 'account', text: '4431871254C' },
  ] : []
  const micrLayout = presentation.original ? checkMicrFieldLayout(presentation.micrNumber) : null

  const posStyle = (name, extra = {}) => {
    const pos = coords[name]
    const gx = Number(CHECK_COORDS?.globalOffset?.x || 0)
    const gy = Number(CHECK_COORDS?.globalOffset?.y || 0)

    const base = {
      position: 'absolute',
      top: `calc(${pos.y}mm + ${gy}mm)`,
      ...extra,
    }

    if (typeof pos.right === 'number') {
      base.right = `calc(${pos.right}mm - ${gx}mm)`
    } else {
      base.left = `calc(${pos.x}mm + ${gx}mm)`
    }

    return base
  }

  const lineStyle = (name, extra = {}) => {
    const pos = coords[name]
    const gx = Number(CHECK_COORDS?.globalOffset?.x || 0)
    const gy = Number(CHECK_COORDS?.globalOffset?.y || 0)

    return {
      position: 'absolute',
      left: `calc(${pos.x}mm + ${gx}mm)`,
      top: `calc(${pos.y}mm + ${gy}mm)`,
      width: `${pos.w}mm`,
      height: 0,
      borderTop: '0.28mm solid #222',
      ...extra,
    }
  }

  return (
    <div
      className="payroll-check-stock"
      data-large-check-text={largeCheckText || undefined}
      data-check-print-mode={presentation.mode}
      data-print-mode={presentation.mode}
      data-check-number={presentation.number ?? undefined}
      data-micr-check-number={presentation.micrNumber ?? undefined}
      style={{
        position: 'relative',
        width: CHECK_SIZE.width,
        height: CHECK_SIZE.height,
        minWidth: CHECK_SIZE.width,
        minHeight: CHECK_SIZE.height,
        background: 'white',
        color: 'black',
        fontFamily: 'Arial, Helvetica, sans-serif',
        overflow: 'hidden',
        boxSizing: 'border-box',
      }}
    >
      <style>{`
        @media print {
          .payroll-check-stock[data-print-mode="original"] { visibility: hidden !important; }
          html[data-check-original-print-active="true"] .payroll-check-stock[data-print-mode="original"] { visibility: visible !important; }
        }
      `}</style>
      <div
        style={posStyle('company', {
          width: '46mm',
          textAlign: 'center',
          lineHeight: 1.05,
          fontWeight: 800,
          letterSpacing: '0.03mm',
        })}
      >
        <div style={{ fontSize: '3.5mm' }}>{companyName}</div>
        <div style={{ fontSize: '2.5mm', fontWeight: 700 }}>{companyAddress1}</div>
        <div style={{ fontSize: '2.5mm', fontWeight: 700 }}>{companyAddress2}</div>
      </div>

      <div
        className="payroll-check-number"
        style={posStyle('checkNumber', {
          fontSize: '4.6mm',
          fontWeight: 500,
          lineHeight: 1,
        })}
      >
        {presentation.visibleNumber}
      </div>

      <div
        style={posStyle('payToLabel', {
          width: '16mm',
          fontSize: '2.2mm',
          fontWeight: 700,
          lineHeight: 1.0,
        })}
      >
        <div>PAY</div>
        <div>TO THE</div>
        <div>ORDER OF</div>
      </div>

      <div
        className="payroll-check-payee"
        style={posStyle('payeeText', {
          fontWeight: 500,
          whiteSpace: 'nowrap',
          ...(largeCheckText ? {
            top: 'auto', bottom: '51.4mm', lineHeight: 1.08,
            fontSize: fittedTextSize(payeeName, 111, 6.375 * 72 / 25.4, '6.375mm'),
          } : {
            fontSize: manual ? fittedTextSize(payeeName, 112, 5.1 * 72 / 25.4, '5.1mm') : '5.1mm',
            lineHeight: 1, maxWidth: manual ? '112mm' : '150mm', overflow: 'hidden',
          }),
        })}
      >
        {payeeName}
      </div>

      <div style={lineStyle('payeeLine')} />

      <div
        style={posStyle('dateLabel', {
          fontSize: '3mm',
          fontWeight: 700,
          lineHeight: 1,
        })}
      >
        DATE
      </div>

      <div
        style={posStyle('dateText', {
          width: '27mm',
          textAlign: 'center',
          fontSize: '4.4mm',
          fontWeight: 500,
          lineHeight: 1,
          whiteSpace: 'nowrap',
        })}
      >
        {dateText}
      </div>

      <div style={lineStyle('dateLine')} />

      <div
        className="payroll-check-amount"
        style={posStyle('amountNumber', {
          width: 'max-content',
          minWidth: '34mm',
          fontSize: largeCheckText
            ? fittedTextSize(amountNumber, 46, 7.25 * 72 / 25.4, '7.25mm')
            : fittedTextSize(amountNumber, 46, 5.8 * 72 / 25.4, '5.8mm'),
          fontWeight: 500,
          fontVariantNumeric: 'tabular-nums',
          whiteSpace: 'nowrap',
          lineHeight: largeCheckText ? '7.25mm' : '6mm',
          textAlign: 'right',
        })}
      >
        {amountNumber}
      </div>

      <div
        className="payroll-check-amount-words"
        style={posStyle('amountWordsText', {
          fontWeight: 500,
          ...(largeCheckText ? {
            top: 'auto', bottom: '36.15mm', width: '115mm',
            fontSize: wordsSize, lineHeight: 1.05, whiteSpace: 'normal', textWrap: 'balance',
          } : wrapWords ? {
            top: 'auto', bottom: '37.35mm', width: '115mm',
            fontSize: fittedTextSize(amountWords, 200, 11, '11pt'),
            lineHeight: 1.1, whiteSpace: 'normal', textWrap: 'balance',
          } : { fontSize: wordsSize, lineHeight: 1, whiteSpace: 'nowrap' }),
        })}
      >
        {/* Keep compound numbers and the cents fraction intact across lines. */}
        {largeCheckText
          ? amountWords.split(/(\w+-\w+|\d+\/100)/).map((part, index) => index % 2
            ? <span key={index} style={{ whiteSpace: 'nowrap' }}>{part}</span>
            : part)
          : amountWords}
      </div>

      <div style={lineStyle('amountWordsLine')} />

      <div
        style={posStyle('dollarsLabel', {
          fontSize: '3mm',
          fontWeight: 700,
          lineHeight: 1,
        })}
      >
        DOLLARS
      </div>

      <div
        style={posStyle('bank', {
          fontSize: '3mm',
          fontWeight: 700,
          lineHeight: 1,
        })}
      >
        TD BANK, N.A.
      </div>

      <div
        style={posStyle('forLabel', {
          fontSize: '3mm',
          fontWeight: 700,
          lineHeight: 1,
        })}
      >
        FOR
      </div>

      <div
        style={posStyle('memoText', {
          fontSize: manual ? fittedTextSize(memoText, 75, 4.2 * 72 / 25.4, '4.2mm') : '4.2mm',
          fontWeight: 500,
          lineHeight: 1,
          whiteSpace: 'nowrap',
          maxWidth: manual ? '75mm' : '90mm',
          overflow: 'hidden',
        })}
      >
        {memoText}
      </div>

      <div style={lineStyle('memoLine')} />
      <div style={lineStyle('memoLine2')} />

      {presentation.original ? <div
        className="payroll-micr"
        style={{
          ...MICR_TEXT_STYLE,
          position: 'absolute',
          right: 0,
          bottom: `${MICR_BOTTOM_MM}mm`,
          width: CHECK_SIZE.width,
          height: '1em',
        }}
      >
        {micrFields.map(({ name, text }, index) => <React.Fragment key={name}>
          {index > 0 ? ' ' : null}
          <span data-micr-field={name} data-micr-first-position={micrLayout[name].first}
            data-micr-last-position={micrLayout[name].last}
            style={{ position: 'absolute', right: `${micrLayout[name].rightMm}mm`, top: 0 }}>{text}</span>
        </React.Fragment>)}
      </div> : <>
        <div className="payroll-check-copy-label" style={{
          position: 'absolute', left: '84mm', top: '13mm', width: '100mm',
          fontSize: '12pt', fontWeight: 800, textAlign: 'center',
          border: '0.4mm solid black', padding: '2mm 1mm', boxSizing: 'border-box',
        }}>{presentation.label}</div>
        <div className="payroll-check-signature-mask" style={{
          position: 'absolute', left: '120mm', top: '65.5mm', width: '80mm',
          fontSize: '9pt', fontWeight: 700, textAlign: 'center', background: 'white',
          padding: '1mm 0',
        }}>NOT VALID FOR PAYMENT</div>
        <div className="payroll-check-micr-mask" style={{
          position: 'absolute', left: '34mm', top: '80mm', width: '166mm',
          fontFamily: 'Arial, Helvetica, sans-serif', fontSize: '9pt',
          fontWeight: 700, lineHeight: 1, whiteSpace: 'nowrap',
        }}>{presentation.label} — BANK ENCODING OMITTED</div>
      </>}
    </div>
  )
}
