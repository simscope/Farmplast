export const EMPTY_TAX_ADDRESS = Object.freeze({ street: '', unit: '', city: '', state: '', zip: '' })

export function normalizeTaxAddress(value) {
  const address = value && typeof value === 'object' ? value : {}
  return Object.fromEntries(Object.keys(EMPTY_TAX_ADDRESS).map(key => [key, String(address[key] ?? '').trim().slice(0, key === 'state' ? 2 : 160)]))
}

export function taxAddressErrors(value) {
  const address = normalizeTaxAddress(value)
  const errors = []
  if (!address.street) errors.push('Enter the home street address.')
  if (!address.city) errors.push('Enter the home city.')
  if (!['PA', 'NJ'].includes(address.state)) errors.push('Choose PA or NJ as the home state. Other states require separate payroll setup.')
  if (!/^\d{5}(?:-\d{4})?$/.test(address.zip)) errors.push('Enter a valid home ZIP code.')
  return errors
}

export function formatTaxAddress(value) {
  const a = normalizeTaxAddress(value)
  return [a.street, a.unit, [a.city, a.state, a.zip].filter(Boolean).join(', ')].filter(Boolean).join(', ')
}

export async function loadTaxAddress(client, employeeId) {
  const result = await client.from('employee_tax_addresses').select('address,version').eq('employee_id', employeeId).maybeSingle()
  if (result.error) throw result.error
  return result.data ? { residence_address: normalizeTaxAddress(result.data.address), address_version: result.data.version } : { residence_address: { ...EMPTY_TAX_ADDRESS } }
}

// Save the address first. Its database trigger invalidates old verification on
// change; a failed profile save can never leave a moved employee tax-ready.
export async function saveTaxAddress(client, employeeId, form) {
  if (!form.residence_address) return null
  const result = await client.from('employee_tax_addresses').upsert({
    employee_id: employeeId, address: normalizeTaxAddress(form.residence_address),
  }, { onConflict: 'employee_id' }).select('version').single()
  if (result.error) throw result.error
  return result.data.version
}
