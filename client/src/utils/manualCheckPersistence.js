import { getManualCheckErrors, parseManualCheckAmount } from './manualCheck.js'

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

export async function loadManualChecks(client) {
  const result = await client.from('manual_checks').select('id,request_id,check_number,payee,pay_date,amount_cents,memo,created_at')
    .order('check_number',{ascending:false}).limit(20)
  if (result.error) throw result.error
  return result.data || []
}
