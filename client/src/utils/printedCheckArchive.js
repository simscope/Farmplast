import { confirmCheckPrinted, createCheckPrintRequest } from './checkPrintReservations.js'
import { getPayrollPaymentDate } from './payrollYtd.js'

const statuses = new Set(['printed', 'draft', 'void', 'reprint', 'printing'])
const kinds = new Set(['manual', 'payroll'])
const object = value => value !== null && typeof value === 'object' && !Array.isArray(value)
const uuid = value => typeof value === 'string' && /^[\da-f]{8}-[\da-f]{4}-[\da-f]{4}-[\da-f]{4}-[\da-f]{12}$/i.test(value)
const stable = value => Array.isArray(value) ? value.map(stable) : object(value)
  ? Object.fromEntries(Object.keys(value).sort().map(key => [key, stable(value[key])])) : value
const same = (left, right) => JSON.stringify(stable(left)) === JSON.stringify(stable(right))

function verifiedRow(row) {
  if (!object(row) || !kinds.has(row.kind) || !statuses.has(row.status) || !['issued', 'reservation'].includes(row.source) ||
    !Number.isSafeInteger(row.check_number) || row.check_number < 1 ||
    typeof row.payee !== 'string' || typeof row.company !== 'string' ||
    row.amount === null || row.amount === '' || !Number.isFinite(Number(row.amount)) ||
    (row.pay_date !== null && (typeof row.pay_date !== 'string' || getPayrollPaymentDate(row.pay_date) !== row.pay_date)) ||
    typeof row.can_confirm !== 'boolean' || (row.can_confirm && (row.status !== 'printing' || row.source !== 'reservation')) ||
    (row.request_id !== null && !uuid(row.request_id)) ||
    (row.source === 'reservation' && (!uuid(row.request_id) || row.archive_id !== `reservation:${row.request_id}` || row.check_id !== null)) ||
    (row.source === 'issued' && (!uuid(row.check_id) || row.archive_id !== `${row.kind}:${row.check_id}`))) {
    throw Error('The check archive data could not be verified. Refresh the list.')
  }
  return row
}

async function rpc(client, name, args, signal) {
  const query = client.rpc(name, args)
  const result = await (query.abortSignal ? query.abortSignal(signal || AbortSignal.timeout(30000)) : query)
  if (result.error) throw result.error
  return result.data
}

export async function loadPrintedChecks(client, { search = '', page = 0, pageSize = 25, status = 'all', signal } = {}) {
  const offset = page * pageSize
  if (!Number.isSafeInteger(page) || page < 0 || !Number.isSafeInteger(pageSize) || pageSize < 1 || pageSize > 100 ||
    !Number.isSafeInteger(offset) || offset > 2147483647 || (status !== 'all' && !statuses.has(status))) throw RangeError('Invalid check archive search or page.')
  const term = String(search).trim()
  if (/^#?\d+$/.test(term)) {
    const number = Number(term.replace(/^#/, ''))
    if (!Number.isSafeInteger(number) || number < 1 || number > 2147483647) return { rows:[], count:0 }
  }
  const data = await rpc(client, 'list_printed_checks', { p_search:term, p_status:status, p_offset:offset, p_limit:pageSize }, signal)
  if (!object(data) || !Array.isArray(data.rows) || !Number.isSafeInteger(data.count) || data.count < 0 ||
    data.rows.length > pageSize || (data.rows.length && offset + data.rows.length > data.count)) throw Error('The check list could not be verified. Refresh printed checks.')
  const rows = data.rows.map(verifiedRow)
  if (new Set(rows.map(row => row.archive_id)).size !== rows.length ||
    rows.some(row => status === 'all' ? !['printed', 'printing'].includes(row.status) : row.status !== status)) throw Error('The check list could not be verified. Refresh printed checks.')
  return { rows, count:data.count }
}

export async function loadPrintedCheckDetails(client, archiveId, { signal } = {}) {
  if (typeof archiveId !== 'string' || !/^(manual|payroll|reservation):[\da-f-]{36}$/i.test(archiveId)) throw Error('Select a check from printed checks.')
  const data = await rpc(client, 'get_printed_check_details', { p_archive_id:archiveId }, signal)
  if (!object(data) || !Array.isArray(data.payments) || (data.employee !== null && !object(data.employee)) ||
    (data.check !== null && !object(data.check)) || (data.reservation !== null && !object(data.reservation))) throw Error('The selected check could not be verified. Refresh printed checks.')
  const row = verifiedRow(data.row)
  const recoveredReservation = archiveId.startsWith('reservation:') && data.reservation?.request_id === archiveId.slice(12)
  if (row.archive_id !== archiveId && !recoveredReservation) throw Error('The archive returned a different check. Refresh the list.')
  if (row.source === 'issued' && (!data.check || data.check.id !== row.check_id || Number(data.check.check_number) !== row.check_number)) throw Error('The saved check could not be verified. Refresh printed checks.')
  if (data.reservation) {
    const request = createCheckPrintRequest(row.kind, data.reservation)
    if (request.requestId !== row.request_id || request.reservation.check_number !== row.check_number ||
      (row.status === 'printing' && request.reservation.status !== 'printing')) throw Error('The print confirmation for this check could not be verified.')
  } else if (row.source === 'reservation') throw Error('The print confirmation for this check could not be recovered.')
  return { ...data, row }
}

// Read the same reservation again before any confirmation. A committed response
// may have been lost; it must recover the original receipt rather than reprint.
export async function recoverArchivedCheckPrint(client, row, previous = null, { signal } = {}) {
  verifiedRow(row)
  if (!row.request_id) throw Error('This check has no pending print confirmation.')
  const detail = await loadPrintedCheckDetails(client, `reservation:${row.request_id}`, { signal })
  if (!detail.reservation || !['printing', 'confirmed'].includes(detail.reservation.status) || detail.row.status === 'void') throw Error('This check no longer needs confirmation. Refresh printed checks.')
  const verified = createCheckPrintRequest(row.kind, detail.reservation)
  if (verified.requestId !== row.request_id || verified.reservation.check_number !== row.check_number ||
    (previous && (previous.requestId !== verified.requestId || previous.kind !== verified.kind ||
      previous.reservation?.check_number !== verified.reservation.check_number || !same(previous.payload, verified.payload)))) throw Error('The check details changed. Confirmation was stopped; refresh printed checks.')
  const request = previous || verified
  if (previous) {
    request.reservation = verified.reservation; request.payload = verified.payload; request.receipt = verified.receipt
    request.outcome ||= verified.outcome
  }
  return { request, detail }
}

export function confirmArchivedCheckPrinted(client, request) {
  // Keep shared receipt validation, durable outcome choice, retry identity and
  // cross-window locking. Only the administrator-authorized RPC differs.
  const archiveClient = { rpc(name, args) {
    if (name !== 'confirm_check_printed') throw Error('This operation is not available in printed checks.')
    return client.rpc('confirm_archived_check_printed', args)
  } }
  return confirmCheckPrinted(archiveClient, request)
}
