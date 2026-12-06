import { normalizeTaxAddress, taxAddressErrors } from '../src/utils/taxAddress.js'

export const DCED_LOOKUP_URL = 'https://apps.dced.pa.gov/munstats-public/FindLocalTax.aspx'
const factory = { street: '100 Sherman Street', city: 'Muncy', zip: '17756' }
const decode = text => String(text || '').replace(/&(?:amp|lt|gt|quot|apos|#39|#x27|nbsp);/gi, x => ({'&amp;':'&','&lt;':'<','&gt;':'>','&quot;':'"','&apos;':"'",'&#39;':"'",'&#x27;':"'",'&nbsp;':' '}[x.toLowerCase()] || x))
const attribute = (tag, name) => decode(tag.match(new RegExp(`\\b${name}="([^"]*)"`, 'i'))?.[1] || '')
function span(html, name) {
  const content = html.match(new RegExp(`<span[^>]*\\bid="ContentPlaceHolder1_${name}"[^>]*>([\\s\\S]*?)<\\/span>`, 'i'))?.[1]
  return decode(content?.replace(/<[^>]*>/g, ' ')).replace(/\s+/g, ' ').trim()
}
const number = value => value === '' ? 0 : Number(value.replace(/[$,%\s]/g, ''))

export function parseDcedResult(html, address, now = new Date()) {
  for (const name of ['lblErrorMessage','lblHomeValidation','lblWorkVaildation','lblHomeAndWorkValidation']) {
    if (span(html, name)) throw Error('The official lookup could not identify this address. Check the address or verify the municipality manually.')
  }
  const homePsd = span(html, 'lblHomePSD'), workPsd = span(html, 'lblWorkPSD')
  if (!/^\d{6}$/.test(homePsd) || !/^\d{6}$/.test(workPsd) || !span(html, 'lblWorkAddress') || !span(html, 'lblHomeAddress')) throw Error('The official lookup returned incomplete tax locations.')
  for (const name of ['lblHomeMuniName','lblHomeSchoolDistrictName','lblWorkMuniName','lblWorkSchoolDistrictName','lblHomeREIT','lblHomeSchoolReit','lblWorkNREIT','lblWorkLST','lblWorkLSTLow','lblWorkSchoolLST','lblWorkSchoolLSTLow','lblLSTTotal']) {
    if (!span(html,name)) throw Error('The official lookup returned incomplete local tax rates. Verify the location manually.')
  }
  if (homePsd.startsWith('51') || workPsd.startsWith('51')) throw Error('Philadelphia wage tax requires separate payroll setup.')
  const residentRate = number(span(html, 'lblHomeREIT')) + number(span(html, 'lblHomeSchoolReit'))
  const workRate = number(span(html, 'lblWorkNREIT')) + number(span(html, 'lblWorkSchoolNRIET'))
  const municipalLst = number(span(html, 'lblWorkLST')), schoolLst = number(span(html, 'lblWorkSchoolLST'))
  const municipalThreshold = number(span(html, 'lblWorkLSTLow')), schoolThreshold = number(span(html, 'lblWorkSchoolLSTLow'))
  const lstAnnual = number(span(html, 'lblLSTTotal'))
  if ([residentRate, workRate, municipalLst, schoolLst, municipalThreshold, schoolThreshold, lstAnnual].some(x => !Number.isFinite(x) || x < 0) || Math.abs(municipalLst + schoolLst - lstAnnual) > 0.001) throw Error('The official lookup returned inconsistent tax rates.')
  const outside = address.state === 'NJ'
  return {
    source: DCED_LOOKUP_URL, checked_at: now.toISOString(), rates_year: Number(span(html,'lblRates').match(/\d{4}/)?.[0] || now.getFullYear()),
    home: { matched_address: outside ? [address.street,address.unit,address.city,'NJ',address.zip].filter(Boolean).join(', ') : span(html,'lblHomeAddress'), municipality: outside ? 'Outside Pennsylvania (NJ)' : span(html,'lblHomeMuniName'), school_district: outside ? '' : span(html,'lblHomeSchoolDistrictName'), psd: outside ? '880000' : homePsd, resident_eit_rate: outside ? 0 : residentRate },
    work: { matched_address: span(html,'lblWorkAddress'), municipality: span(html,'lblWorkMuniName'), school_district: span(html,'lblWorkSchoolDistrictName'), psd: workPsd, nonresident_eit_rate: workRate, lst_annual: lstAnnual, lst_low_income_threshold: municipalThreshold, lst_nonexempt_annual: (municipalThreshold === 0 ? municipalLst : 0) + (schoolThreshold === 0 ? schoolLst : 0) },
  }
}

export async function lookupDcedAddress(address, { fetchImpl = fetch, now = () => new Date() } = {}) {
  const first = await fetchImpl(DCED_LOOKUP_URL, { signal: AbortSignal.timeout(10000), redirect: 'error', cache: 'no-store' })
  if (!first.ok) throw Error('The official PA tax lookup is unavailable. Try again or verify rates manually.')
  const html = await first.text()
  const fields = new URLSearchParams()
  for (const match of html.matchAll(/<input\b[^>]*>/gi)) {
    const tag = match[0], type = attribute(tag,'type'), name = attribute(tag,'name')
    if (name && ['hidden','text'].includes(type)) fields.set(name, attribute(tag,'value'))
  }
  const home = address.state === 'NJ' ? factory : address
  for (const [side, value] of [['Home',home],['Work',factory]]) {
    for (const [field,key] of [['Street','street'],['City','city'],['Zip','zip']]) fields.set(`ctl00$ContentPlaceHolder1$txt${side}${field}`, value[key].slice(0, field === 'Zip' ? 5 : 160))
  }
  fields.set('ctl00$ContentPlaceHolder1$btnViewInformation','View Information')
  const cookies = first.headers.getSetCookie?.() || (first.headers.get('set-cookie') ? [first.headers.get('set-cookie')] : [])
  const response = await fetchImpl(DCED_LOOKUP_URL, { method: 'POST', body: fields, headers: { 'Content-Type':'application/x-www-form-urlencoded', ...(cookies.length ? { Cookie: cookies.map(cookie => cookie.split(';')[0]).join('; ') } : {}) }, signal: AbortSignal.timeout(15000), redirect: 'error', cache: 'no-store' })
  if (!response.ok) throw Error('The official PA tax lookup is unavailable. Try again or verify rates manually.')
  return parseDcedResult(await response.text(), address, now())
}

export function createPaTaxLookup({ clientForToken, lookup = lookupDcedAddress }) {
  return async ({ method, authorization, body }) => {
    if (method !== 'POST') return { status:405, body:{ error:'Method not allowed' } }
    const token = authorization?.match(/^Bearer\s+(\S+)$/i)?.[1]
    if (!token) return { status:401, body:{ error:'Sign in to look up tax rates.' } }
    const address = normalizeTaxAddress(body?.address)
    const errors = taxAddressErrors(address)
    if (errors.length) return { status:400, body:{ error:errors.join(' ') } }
    try {
      const client = clientForToken(token)
      const user = await client.auth.getUser(token)
      if (user.error || !user.data?.user) return { status:401, body:{ error:'Sign in again.' } }
      const admin = await client.rpc('employee_archive_admin')
      if (admin.error || admin.data !== true) return { status:403, body:{ error:'Administrator access required.' } }
      return { status:200, body:await lookup(address) }
    } catch (error) { return { status:502, body:{ error: error.message || 'The official lookup is unavailable.' } } }
  }
}
