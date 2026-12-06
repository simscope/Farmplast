import React from 'react'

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

  amountNumber: { right: 24, y: 34 },

  amountWordsText: { x: 18, y: 47 },
  amountWordsLine: { x: 14, y: 52, w: 160 },
  dollarsLabel: { x: 158, y: 48 },

  bank: { x: 20, y: 53 },

  forLabel: { x: 14, y: 67 },
  memoText: { x: 28, y: 66 },
  memoLine: { x: 22, y: 70, w: 75 },
  memoLine2: { x: 120, y: 70, w: 80 },

  micr: { x: 34, y: 80 },

  globalOffset: { x: 0, y: 0 },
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

function amountToWords(amount) {
  const value = Number(amount || 0)
  const dollars = Math.floor(value)
  const cents = Math.round((value - dollars) * 100)

  return `${numberToWords(dollars)} dollars and ${String(cents).padStart(2, '0')}/100`
}

function capitalizeFirstLetter(value) {
  const text = String(value || '')
  if (!text) return text
  return text.charAt(0).toUpperCase() + text.slice(1)
}

function getPayeeName(employee, fullName) {
  if (employee?.employer_form === 'Other' && employee?.company_name) {
    return employee.company_name
  }

  return fullName || [employee?.first_name, employee?.last_name].filter(Boolean).join(' ') || '—'
}

// Fit manually entered text to the existing stock without truncating a name or
// changing the wording of a large amount. Ordinary payroll keeps its layout.
function manualTextSize(text, widthMm, maximumPt, maximumSize) {
  const context = typeof document === 'undefined' ? null : document.createElement('canvas').getContext('2d')
  if (context) context.font = `500 ${maximumPt}pt Arial`
  const measured = context ? context.measureText(text).width : String(text).length * maximumPt * 0.8
  const available = widthMm * 96 / 25.4
  return measured <= available ? maximumSize : `${maximumPt * available / Math.max(1, measured)}pt`
}

export default function CheckStockPrint({
  employee,
  fullName,
  totals,
  periodStart,
  periodEnd,
  checkNumber,
  payDate,
  checkAmount,
  manualFields,
  companyName = 'FARMPLAST LLC',
  companyAddress1 = '125 EAST HALSEY ROAD',
  companyAddress2 = 'PARSIPPANY, NJ 07054',
}) {
  const manual = manualFields != null
  const payeeName = manual ? manualFields.payee : getPayeeName(employee, fullName)

  const dateObj = payDate ? new Date(`${payDate}T00:00:00`) : new Date()

  const dateText = manual && !payDate ? '' : Number.isNaN(dateObj.getTime())
    ? formatDate(payDate)
    : `${dateObj.getMonth() + 1}/${dateObj.getDate()}/${String(
        dateObj.getFullYear()
      ).slice(-2)}`

  const amount = Number(checkAmount ?? totals?.netPay ?? 0)
  const dollars = Math.floor(amount)
  const cents = Math.round((amount - dollars) * 100)

  const amountNumberMain = manual ? manualFields.amount ? String(manualFields.amount.dollars) : '' : String(dollars)
  const amountNumberCents = manual ? manualFields.amount?.fraction ?? '' : String(cents).padStart(2, '0')
  const amountWords = manual ? manualFields.amount?.words ?? '' : capitalizeFirstLetter(amountToWords(amount))

  const rawCheckNumber = Number(checkNumber || employee?.last_check_number || 0)
  const checkNumberTop = manual ? String(checkNumber || 'Automatic') : checkNumber === 'pending' ? 'Automatic' : String(rawCheckNumber)
  const checkNumberMicr = (manual && !checkNumber) || checkNumber === 'pending' ? '' : String(rawCheckNumber).padStart(6, '0')

  const memoText =
    manual ? manualFields.memo : periodStart && periodEnd ? `${formatDate(periodStart)} - ${formatDate(periodEnd)}` : ''

  const micrText = `${manual && !checkNumberMicr ? '' : `C${checkNumberMicr}C `}A031201360A 4431871254C`

  const posStyle = (name, extra = {}) => {
    const pos = CHECK_COORDS[name]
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
    const pos = CHECK_COORDS[name]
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
        style={posStyle('checkNumber', {
          fontSize: '4.6mm',
          fontWeight: 500,
          lineHeight: 1,
        })}
      >
        {checkNumberTop}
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
        style={posStyle('payeeText', {
          fontSize: manual ? manualTextSize(payeeName, 112, 5.1 * 72 / 25.4, '5.1mm') : '5.1mm',
          fontWeight: 500,
          lineHeight: 1,
          whiteSpace: 'nowrap',
          maxWidth: manual ? '112mm' : '150mm',
          overflow: 'hidden',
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
        style={posStyle('amountNumber', {
          display: 'flex',
          alignItems: 'flex-start',
          justifyContent: 'flex-end',
          minWidth: '34mm',
          whiteSpace: 'nowrap',
          lineHeight: 1,
          textAlign: 'right',
        })}
      >
        <span style={{ fontSize: '5.8mm', fontWeight: 500 }}>{manual && !manualFields.amount ? '' : '$'}</span>
        <span style={{ fontSize: '5.8mm', fontWeight: 500 }}>{amountNumberMain}</span>
        <span
          style={{
            fontSize: '3mm',
            fontWeight: 500,
            marginLeft: '0.25mm',
            transform: 'translateY(-1.1mm)',
          }}
        >
          {amountNumberCents}
        </span>
      </div>

      <div
        style={posStyle('amountWordsText', {
          fontSize: manual ? manualTextSize(amountWords, 134, 14, '14pt') : '14pt',
          fontWeight: 500,
          lineHeight: 1,
          whiteSpace: 'nowrap',
          maxWidth: manual ? '134mm' : '160mm',
          overflow: 'hidden',
        })}
      >
        {amountWords}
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
          fontSize: manual ? manualTextSize(memoText, 75, 4.2 * 72 / 25.4, '4.2mm') : '4.2mm',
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

      <div
        className="payroll-micr"
        style={posStyle('micr', {
          fontSize: '4.7mm',
          fontWeight: 500,
          lineHeight: 1,
          whiteSpace: 'nowrap',
        })}
      >
        {micrText}
      </div>
    </div>
  )
}
