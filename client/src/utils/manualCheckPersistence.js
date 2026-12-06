import { getManualCheckErrors, parseManualCheckAmount } from './manualCheck.js'

const manualCheckFields = 'id,request_id,check_number,payee,pay_date,amount_cents,memo,created_at,void_record:manual_check_voids(voided_at,voided_by,reason)'

export function isManualCheckVoid(row) {
  // A related audit row always means VOID. Treat even incomplete metadata as
  // void rather than accidentally allowing a check to be printed as active.
  const record = row?.void_record
  return Array.isArray(record) ? record.length > 0 : record != null
}

function savedCheckId(value) {
  const id = typeof value === 'object' ? value?.id : value
  if (typeof id !== 'string' || !id.trim()) throw Error('Select a saved manual check.')
  return id.trim()
}

function verifiedVoidRecord(record, id) {
  if (!record || (id && record.manual_check_id !== id) || !Number.isFinite(Date.parse(record.voided_at)) ||
    typeof record.voided_by !== 'string' || !record.voided_by.trim() || typeof record.reason !== 'string' ||
    record.reason !== record.reason.trim() || record.reason.length > 140) throw Error('The void status could not be verified. Reload the saved check before printing.')
  return record
}

export function manualCheckForm(row) {
  const cents = Number(row.amount_cents)
  return { payee:row.payee, payDate:row.pay_date,
    amount:`${Math.floor(cents / 100)}.${String(cents % 100).padStart(2,'0')}`, memo:row.memo || '' }
}

function payloadFor(form) {
  const errors = getManualCheckErrors(form)
  if (errors.length) throw Error(errors.join(' '))
  return {p_payee:String(form.payee).trim(),p_pay_date:String(form.payDate).trim(),p_amount_cents:parseManualCheckAmount(form.amount).cents,p_memo:String(form.memo || '').trim()}
}

export function createManualCheckRequest(saved = null) {
  return {id:saved?.request_id || crypto.randomUUID(),payload:saved ? payloadFor(manualCheckForm(saved)) : null,saved,inFlight:null}
}

// An uncertain response keeps the same request and payload. Retrying can recover
// a committed check but can never consume another number for that payment.
export async function issueManualCheck(client, request, form) {
  const payload = payloadFor(form)
  if (request.payload && JSON.stringify(request.payload) !== JSON.stringify(payload)) throw Error('Retry the previous check before changing its payment details.')
  if (isManualCheckVoid(request.saved)) throw Error('This manual check is VOID and cannot be printed.')
  if (request.saved) return request.saved
  request.payload ||= payload
  if (request.inFlight) return request.inFlight
  request.inFlight = (async () => {
    const query = client.rpc('issue_manual_check',{p_request_id:request.id,...request.payload})
    const {data,error} = await (query.abortSignal ? query.abortSignal(AbortSignal.timeout(30000)) : query)
    if (error) throw error
    const row = Array.isArray(data) ? data[0] : data
    if (!row?.id || row.request_id !== request.id || !Number.isSafeInteger(row.check_number) || row.check_number <= 0 ||
      row.payee !== payload.p_payee || row.pay_date !== payload.p_pay_date || Number(row.amount_cents) !== payload.p_amount_cents || (row.memo || '') !== payload.p_memo) {
      throw Error('The saved check could not be verified. Retry print to recover its number.')
    }
    request.saved = row
    return row
  })()
  try { return await request.inFlight } finally { request.inFlight = null }
}

export async function loadManualChecks(client, {search = '', page = 0, pageSize = 25, signal} = {}) {
  const offset = page * pageSize
  if (!Number.isSafeInteger(page) || page < 0 || !Number.isSafeInteger(pageSize) || pageSize < 1 || pageSize > 1000 ||
    !Number.isSafeInteger(offset + pageSize - 1)) throw RangeError('Invalid saved check page.')
  const term = String(search).trim()
  const numeric = /^#?\d+$/.test(term)
  const checkNumber = numeric ? Number(term.replace(/^#/, '')) : null
  if (numeric && (!Number.isSafeInteger(checkNumber) || checkNumber < 1 || checkNumber > 2147483647)) return {rows:[],count:0}
  let query = client.from('manual_checks').select(manualCheckFields,{count:'exact'})
    .order('check_number',{ascending:false}).range(offset,offset + pageSize - 1)
  if (numeric) query = query.eq('check_number',checkNumber)
  else if (term.includes('*')) {
    // PostgREST changes every * in LIKE patterns to %, even when escaped.
    // Its case-insensitive regex operator can search a literal star instead.
    query = query.filter('payee','imatch',term.replace(/[.*+?^${}()|[\]\\]/g,'\\$&'))
  } else if (term) query = query.ilike('payee',`%${term.replace(/[\\%_]/g,'\\$&')}%`)
  if (signal) query = query.abortSignal(signal)
  const result = await query
  if (result.error) throw result.error
  return {rows:result.data || [],count:result.count ?? 0}
}

// Always reread before reprinting: another administrator may have voided the
// check since the archive was opened. This read cannot issue or change a number.
export async function loadManualCheck(client, id, {signal} = {}) {
  const checkId = savedCheckId(id)
  const query = client.from('manual_checks').select(manualCheckFields).eq('id',checkId).single()
  const result = await query.abortSignal(signal || AbortSignal.timeout(30000))
  if (result.error) throw result.error
  const row = result.data
  if (!row || row.id !== checkId || typeof row.request_id !== 'string' || !row.request_id ||
    !Number.isSafeInteger(row.check_number) || row.check_number <= 0 || !Object.hasOwn(row,'void_record') ||
    !Number.isSafeInteger(Number(row.amount_cents))) throw Error('The saved check could not be verified. Reload it before printing.')
  payloadFor(manualCheckForm(row))
  if (Array.isArray(row.void_record)) {
    if (row.void_record.length > 1) throw Error('The void status could not be verified. Reload the saved check before printing.')
    row.void_record.forEach(record => verifiedVoidRecord(record))
  } else if (row.void_record !== null) verifiedVoidRecord(row.void_record)
  return row
}

export async function voidManualCheck(client, rowOrId, reason = '') {
  const id = savedCheckId(rowOrId)
  const cleanReason = String(reason ?? '').trim()
  if (cleanReason.length > 140) throw Error('The void reason must be 140 characters or fewer.')
  const query = client.rpc('void_manual_check',{p_check_id:id,p_reason:cleanReason})
  const result = await (query.abortSignal ? query.abortSignal(AbortSignal.timeout(30000)) : query)
  if (result.error) throw result.error
  const record = Array.isArray(result.data) ? result.data[0] : result.data
  return verifiedVoidRecord(record,id)
}
