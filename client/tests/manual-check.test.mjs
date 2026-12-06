import assert from 'node:assert/strict'
import test from 'node:test'
import { getManualCheckErrors, parseManualCheckAmount } from '../src/utils/manualCheck.js'

test('manual amounts accept decimal point/comma and validated US grouping without changing cents', () => {
  const expected = { cents: 123456, amount: 1234.56, dollars: 1234, fraction: '56', words: 'One thousand two hundred thirty-four dollars and 56/100' }
  for (const text of ['1234.56', '1234,56', '1,234.56', '  $ 1,234.56  ', 1234.56]) {
    assert.deepEqual(parseManualCheckAmount(text), expected, String(text))
  }
  assert.equal(parseManualCheckAmount('1,234').cents, 123400)
  assert.equal(parseManualCheckAmount('12,345,678.90').cents, 1234567890)
  assert.equal(parseManualCheckAmount('0001234.56').cents, 123456)
})

test('zero, singular dollars and cent fractions use exact words with no floating carry', () => {
  for (const [raw, cents, words] of [
    ['0', 0, 'Zero dollars and 00/100'],
    ['.01', 1, 'Zero dollars and 01/100'],
    [',99', 99, 'Zero dollars and 99/100'],
    ['1', 100, 'One dollar and 00/100'],
    ['1.01', 101, 'One dollar and 01/100'],
    ['1.99', 199, 'One dollar and 99/100'],
    ['10.1', 1010, 'Ten dollars and 10/100'],
    ['999.99', 99999, 'Nine hundred ninety-nine dollars and 99/100'],
  ]) {
    const result = parseManualCheckAmount(raw)
    assert.equal(result.cents, cents)
    assert.equal(result.words, words)
    assert.equal(result.fraction, String(cents % 100).padStart(2, '0'))
  }
  assert.equal(parseManualCheckAmount('1.999'), null)
  assert.equal(parseManualCheckAmount(0.1 + 0.2), null, 'An imprecise computed number must not be silently rounded')
})

test('millions and the maximum permitted amount produce complete words and safe integer cents', () => {
  assert.equal(parseManualCheckAmount('1000000.01').words, 'One million dollars and 01/100')
  assert.equal(parseManualCheckAmount('1001001.10').words, 'One million one thousand one dollars and 10/100')
  const maximum = parseManualCheckAmount('999,999,999.99')
  assert.equal(maximum.cents, 99999999999)
  assert.equal(maximum.words, 'Nine hundred ninety-nine million nine hundred ninety-nine thousand nine hundred ninety-nine dollars and 99/100')
  assert.equal(parseManualCheckAmount('1000000000'), null)
})

test('blank, malformed, negative and unsupported numeric inputs never fabricate a zero amount', () => {
  for (const raw of ['', ' ', '$', null, undefined, false, {}, [], '-1', '$-1.00', '(1.00)', '+1', 'NaN', NaN, Infinity, 'Infinity', '1e3', '1E+3', '1.234', '1234,567', '1,23,456', '12,34.56', '1.234,56', '1 234.56', '1,234.567', '1.', '1,', '1..2', 'USD 1.00', '1.00$', '9'.repeat(350)]) {
    assert.equal(parseManualCheckAmount(raw), null, String(raw))
  }
})

const validForm = { payee: 'Synthetic Payee', payDate: '2026-12-05', checkNumber: '000123', amount: '1234.56', memo: 'Synthetic memo' }

test('manual check validation preserves a typed number and permits blank optional fields', () => {
  const form = { ...validForm }
  assert.deepEqual(getManualCheckErrors(form), [])
  assert.equal(form.checkNumber, '000123')
  assert.deepEqual(getManualCheckErrors({ ...validForm, checkNumber: '', memo: '' }), [])
  assert.deepEqual(getManualCheckErrors({ ...validForm, checkNumber: '0'.repeat(12), payee: 'x'.repeat(100), memo: 'x'.repeat(140) }), [])
  assert.ok(getManualCheckErrors({ ...validForm, payee: '   ' }).some(error => /payee name/i.test(error)))
  assert.ok(getManualCheckErrors({ ...validForm, payee: 'x'.repeat(101) }).some(error => /100 characters/.test(error)))
  for (const checkNumber of ['12a', '12 34', '-1', '1.5', '1'.repeat(13)]) assert.ok(getManualCheckErrors({ ...validForm, checkNumber }).some(error => /Check number/.test(error)))
  assert.ok(getManualCheckErrors({ ...validForm, memo: 'x'.repeat(141) }).some(error => /Memo/.test(error)))
  for (const amount of ['', '0', '0.00', '-0.01', '1.234']) assert.ok(getManualCheckErrors({ ...validForm, amount }).some(error => /amount/.test(error)))
})

test('check dates validate real calendar days including leap century rules', () => {
  for (const payDate of ['2028-02-29', '2000-02-29', '2026-12-31', '0001-01-01']) assert.deepEqual(getManualCheckErrors({ ...validForm, payDate }), [], payDate)
  for (const payDate of ['', '12/05/2026', '2026-2-05', '2026-02-29', '1900-02-29', '2026-04-31', '2026-00-10', '2026-13-01', '2026-12-00', '0000-01-01', '2026-12-05T12:00:00Z']) assert.ok(getManualCheckErrors({ ...validForm, payDate }).some(error => /check date/.test(error)), payDate)
})
