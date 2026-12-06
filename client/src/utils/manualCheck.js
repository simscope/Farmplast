const MAX_MANUAL_CHECK_CENTS = 99999999999
const ones = ['zero', 'one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine', 'ten', 'eleven', 'twelve', 'thirteen', 'fourteen', 'fifteen', 'sixteen', 'seventeen', 'eighteen', 'nineteen']
const tens = ['', '', 'twenty', 'thirty', 'forty', 'fifty', 'sixty', 'seventy', 'eighty', 'ninety']

function underThousand(value) {
  if (value < 20) return ones[value]
  if (value < 100) return `${tens[Math.floor(value / 10)]}${value % 10 ? `-${ones[value % 10]}` : ''}`
  return `${ones[Math.floor(value / 100)]} hundred${value % 100 ? ` ${underThousand(value % 100)}` : ''}`
}

function wholeAmountWords(value) {
  if (value === 0) return 'zero'
  const parts = []
  for (const [size, name] of [[1000000, 'million'], [1000, 'thousand'], [1, '']]) {
    const group = Math.floor(value / size)
    if (group) parts.push(`${underThousand(group)}${name ? ` ${name}` : ''}`)
    value %= size
  }
  return parts.join(' ')
}

// Parse decimal text into cents once. The printed figures and words must never
// round independently or produce a fraction such as 100/100.
export function parseManualCheckAmount(raw) {
  if (typeof raw !== 'string' && typeof raw !== 'number') return null
  let text = String(raw).trim()
  if (text.startsWith('$')) text = text.slice(1).trim()
  if (!text) return null

  if (/^\d{1,3}(?:,\d{3})+(?:\.\d{1,2})?$/.test(text)) {
    text = text.replaceAll(',', '')
  } else if (/^\d*,\d{1,2}$/.test(text)) {
    text = text.replace(',', '.')
  } else if (!/^(?:\d+|\d*\.\d{1,2})$/.test(text)) {
    return null
  }

  const [integer, decimal = ''] = text.split('.')
  const dollars = Number(integer || '0')
  const fraction = decimal.padEnd(2, '0')
  const cents = dollars * 100 + Number(fraction)
  if (!Number.isSafeInteger(cents) || cents < 0 || cents > MAX_MANUAL_CHECK_CENTS) return null
  const sentence = `${wholeAmountWords(dollars)} ${dollars === 1 ? 'dollar' : 'dollars'} and ${fraction}/100`
  return { cents, amount: cents / 100, dollars, fraction, words: sentence[0].toUpperCase() + sentence.slice(1) }
}

function isCheckDate(value) {
  const match = value.match(/^(\d{4})-(\d{2})-(\d{2})$/)
  if (!match) return false
  const [, y, m, d] = match
  const year = Number(y), month = Number(m), day = Number(d)
  if (year < 1 || month < 1 || month > 12 || day < 1) return false
  const leap = year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0)
  return day <= [31, leap ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31][month - 1]
}

export function getManualCheckErrors(form = {}) {
  const payee = String(form.payee ?? '').trim()
  const date = String(form.payDate ?? '').trim()
  const checkNumber = String(form.checkNumber ?? '').trim()
  const memo = String(form.memo ?? '').trim()
  const amount = parseManualCheckAmount(form.amount)
  const errors = []
  if (!payee) errors.push('Enter the payee name.')
  else if (payee.length > 100) errors.push('Payee name must be 100 characters or fewer.')
  if (!isCheckDate(date)) errors.push('Enter a valid check date (YYYY-MM-DD).')
  if (checkNumber && !/^\d{1,12}$/.test(checkNumber)) errors.push('Check number must contain 1 to 12 digits, or be blank.')
  if (!amount || amount.cents === 0) errors.push('Enter an amount greater than $0.00, with no more than two decimal places (maximum $999,999,999.99).')
  if (memo.length > 140) errors.push('Memo must be 140 characters or fewer.')
  return errors
}
