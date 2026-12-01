const savedEmployeeFields = 'id,employee_number,zkt_enabled,zkt_sync_status,zkt_sync_error'

export function createEmployeeRequest() {
  return {
    id: globalThis.crypto.randomUUID(),
    pending: null,
    saved: null,
    attemptedPayloads: new Set(),
    lastError: null,
  }
}

function sorted(value) {
  if (Array.isArray(value)) return value.map(sorted)
  if (value && typeof value === 'object') {
    return Object.fromEntries(Object.keys(value).sort().map(key => [key, sorted(value[key])]))
  }
  return value
}

function savedResult(request, fingerprint) {
  if (request.saved.fingerprint === fingerprint) return request.saved.employee
  const employee = request.saved.employee
  throw Error(`Employee #${employee.employee_number} has already been saved. These changes were not confirmed. Open /employees/${employee.id} to review the saved card and apply changes.`)
}

async function findSavedEmployee(supabase, id) {
  const { data, error } = await supabase.from('employees')
    .select(savedEmployeeFields).eq('id', id).maybeSingle()
  if (error) throw error
  if (data && data.id !== id) throw Error('The saved employee identity could not be verified.')
  return data
}

function rememberRecovered(request, employee) {
  // Several different payloads may have reached the server after a lost
  // response. The UUID proves which card exists, but not which edits won.
  request.saved = {
    employee,
    fingerprint: request.attemptedPayloads.size === 1
      ? request.attemptedPayloads.values().next().value
      : null,
  }
}

export function saveNewEmployee(supabase, request, payload) {
  // Snapshot the submitted data before waiting for another request. Always
  // reuse this draft's UUID, including retries whose response was lost.
  const submitted = JSON.parse(JSON.stringify({ ...payload, id: request.id }))
  const fingerprint = JSON.stringify(sorted(submitted))

  if (request.pending) {
    if (request.pending.fingerprint === fingerprint) return request.pending.promise
    return request.pending.promise.catch(() => {}).then(() => saveNewEmployee(supabase, request, submitted))
  }
  if (request.saved) return Promise.resolve().then(() => savedResult(request, fingerprint))

  const operation = (async () => {
    if ([...request.attemptedPayloads].some(previous => previous !== fingerprint)) {
      // Check the earlier attempt before submitting changed fields. The same
      // UUID still prevents a duplicate if that attempt commits after this read.
      let existing
      try {
        existing = await findSavedEmployee(supabase, request.id)
      } catch (error) {
        throw request.lastError || error
      }
      if (existing) {
        rememberRecovered(request, existing)
        return savedResult(request, fingerprint)
      }
    }

    request.attemptedPayloads.add(fingerprint)
    try {
      const { data, error } = await supabase.from('employees').insert(submitted)
        .select(savedEmployeeFields).single()
      if (error) throw error
      if (!data || data.id !== request.id) throw Error('Employee creation did not return the saved employee identity.')
      request.saved = { employee: data, fingerprint }
      return data
    } catch (error) {
      request.lastError = error
      let existing
      try {
        existing = await findSavedEmployee(supabase, request.id)
      } catch {
        // A failed verification must not hide the original save error.
        throw error
      }
      if (!existing) throw error
      rememberRecovered(request, existing)
      return savedResult(request, fingerprint)
    }
  })()

  const promise = operation.finally(() => {
    if (request.pending?.promise === promise) request.pending = null
  })
  request.pending = { fingerprint, promise }
  return promise
}
