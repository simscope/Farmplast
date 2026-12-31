import { isManualCheckVoid } from './manualCheckPersistence.js'

const normalized = value => value.trim().replace(/\s+/g,' ')

export function manualPayees(employees, savedNames) {
  const names = new Map()
  function add(value) {
    if (typeof value !== 'string') return
    const name = normalized(value)
    const key = name.toLowerCase()
    if (name && name.length <= 100 && !names.has(key)) names.set(key,name)
  }
  for (const name of savedNames) add(name)
  for (const person of employees) {
    if (person.active === false) continue
    add([person.first_name, person.last_name].filter(Boolean).join(' '))
    if (person.employer_form === 'Other') add(person.company_name)
  }
  return [...names.values()].sort((a,b)=>a.localeCompare(b,'en',{sensitivity:'base',numeric:true}))
}

// The history panel has its own search and pagination. Read only the names
// for this picker and never transfer check details into a new draft.
export async function loadManualPayeeNames(client, signal) {
  const names = new Set()
  const size = 250
  for (let offset = 0; ; ) {
    const {data, error, count} = await client.from('manual_checks')
      .select('payee,void_record:manual_check_voids(voided_at)', { count:'exact' })
      .order('check_number',{ascending:false}).range(offset,offset+size-1).abortSignal(signal)
    if (error) throw error
    if (!data?.length) break
    for (const row of data) if (!isManualCheckVoid(row)) names.add(row.payee)
    offset += data.length
    if (count == null ? data.length < size : offset >= count) break
  }
  return [...names]
}
