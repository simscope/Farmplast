import assert from 'node:assert/strict'
import test from 'node:test'
import { createEmployeeRequest, saveNewEmployee } from '../src/utils/createEmployee.js'

const payload = { first_name: 'New', last_name: 'Worker', plant_location: 'PA', employee_number: null, zkt_user_id: null }
const saved = (id, employee_number = 111) => ({ id, employee_number, zkt_enabled: false, zkt_sync_status: 'pending', zkt_sync_error: null })
const failure = (message, code = '') => ({ message, code })
const deferred = () => {
  let resolve
  const promise = new Promise(done => { resolve = done })
  return { promise, resolve }
}

function client({ insert, find = async () => ({ data: null, error: null }) }) {
  const calls = { inserts: [], lookups: [] }
  return {
    calls,
    from(table) {
      assert.equal(table, 'employees')
      return {
        insert(row) {
          calls.inserts.push(row)
          return { select() { return { single() { return insert(row, calls.inserts.length) } } } }
        },
        select() {
          return {
            eq(key, id) {
              assert.equal(key, 'id')
              calls.lookups.push(id)
              return { maybeSingle() { return find(id, calls.lookups.length) } }
            },
          }
        },
      }
    },
  }
}

test('each draft has a stable UUID; concurrent and completed saves create only one card', async () => {
  const request = createEmployeeRequest()
  assert.match(request.id, /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i)
  assert.notEqual(request.id, createEmployeeRequest().id)
  const response = deferred()
  const supabase = client({ insert: () => response.promise })
  const first = saveNewEmployee(supabase, request, payload)
  const second = saveNewEmployee(supabase, request, { ...payload })
  assert.equal(first, second)
  assert.equal(supabase.calls.inserts.length, 1)
  assert.equal(supabase.calls.inserts[0].id, request.id)
  assert.equal(supabase.calls.inserts[0].employee_number, null)
  response.resolve({ data: saved(request.id), error: null })
  assert.equal((await first).employee_number, 111)
  assert.deepEqual(await second, saved(request.id))
  assert.deepEqual(await saveNewEmployee(supabase, request, payload), saved(request.id))
  assert.equal(supabase.calls.inserts.length, 1)
  assert.equal(supabase.calls.lookups.length, 0)
})

test('a lost insert response recovers only the exact draft UUID', async () => {
  const request = createEmployeeRequest()
  const original = failure('Failed to fetch')
  const supabase = client({
    insert: async () => ({ data: null, error: original }),
    find: async id => ({ data: saved(id), error: null }),
  })
  assert.deepEqual(await saveNewEmployee(supabase, request, payload), saved(request.id))
  assert.deepEqual(supabase.calls.lookups, [request.id])
  await saveNewEmployee(supabase, request, payload)
  assert.equal(supabase.calls.inserts.length, 1)
})

test('unchanged retry after an unavailable recovery reuses the UUID and recovers a late commit', async () => {
  const request = createEmployeeRequest()
  const original = failure('Connection closed')
  const duplicate = failure('duplicate key value violates unique constraint employees_pkey', '23505')
  const supabase = client({
    insert: async (_row, count) => ({ data: null, error: count === 1 ? original : duplicate }),
    find: async (id, count) => count === 1
      ? { data: null, error: failure('Lookup also unavailable') }
      : { data: saved(id), error: null },
  })
  await assert.rejects(saveNewEmployee(supabase, request, payload), error => error === original)
  assert.deepEqual(await saveNewEmployee(supabase, request, payload), saved(request.id))
  assert.equal(supabase.calls.inserts.length, 2)
  assert.ok(supabase.calls.inserts.every(row => row.id === request.id))
})

test('a fresh validation failure can be corrected and retried without allocating another identity', async () => {
  const request = createEmployeeRequest()
  const invalid = failure('First name is required', '23514')
  const supabase = client({
    insert: async (row, count) => count === 1
      ? { data: null, error: invalid }
      : { data: saved(row.id), error: null },
  })
  await assert.rejects(saveNewEmployee(supabase, request, { ...payload, first_name: '' }), error => error === invalid)
  assert.deepEqual(await saveNewEmployee(supabase, request, payload), saved(request.id))
  assert.equal(supabase.calls.inserts.length, 2)
  assert.ok(supabase.calls.inserts.every(row => row.id === request.id))
})

test('changed fields after an uncertain creation open the saved card instead of silently losing edits', async () => {
  const request = createEmployeeRequest()
  const original = failure('Connection closed')
  const supabase = client({
    insert: async () => ({ data: null, error: original }),
    find: async (id, count) => ({ data: count === 1 ? null : saved(id), error: null }),
  })
  await assert.rejects(saveNewEmployee(supabase, request, payload), error => error === original)
  await assert.rejects(saveNewEmployee(supabase, request, { ...payload, first_name: 'Changed' }), error => {
    assert.match(error.message, /Employee #111 has already been saved/)
    assert.ok(error.message.includes(`/employees/${request.id}`))
    return true
  })
  assert.equal(supabase.calls.inserts.length, 1)
  assert.deepEqual(await saveNewEmployee(supabase, request, payload), saved(request.id))
})

test('a prior commit arriving after the changed-payload preflight cannot create a duplicate or confirm unknown edits', async () => {
  const request = createEmployeeRequest()
  const original = failure('Connection closed')
  const duplicate = failure('duplicate key value violates unique constraint employees_pkey', '23505')
  const supabase = client({
    insert: async (_row, count) => ({ data: null, error: count === 1 ? original : duplicate }),
    find: async (id, count) => ({ data: count <= 2 ? null : saved(id), error: null }),
  })
  await assert.rejects(saveNewEmployee(supabase, request, payload), error => error === original)
  await assert.rejects(saveNewEmployee(supabase, request, { ...payload, first_name: 'Changed' }), /already been saved/)
  assert.equal(supabase.calls.inserts.length, 2)
  assert.ok(supabase.calls.inserts.every(row => row.id === request.id))
  await assert.rejects(saveNewEmployee(supabase, request, payload), /already been saved/)
  assert.equal(supabase.calls.inserts.length, 2)
})

test('an unrelated insert failure with no saved UUID retains the original error', async () => {
  const request = createEmployeeRequest()
  const original = failure('new row violates row-level security policy', '42501')
  const supabase = client({ insert: async () => ({ data: null, error: original }) })
  await assert.rejects(saveNewEmployee(supabase, request, payload), error => error === original)
  assert.deepEqual(supabase.calls.lookups, [request.id])
  assert.equal(supabase.calls.inserts.length, 1)
})

test('a concurrent save with changed fields waits and then reports the already saved card', async () => {
  const request = createEmployeeRequest()
  const response = deferred()
  const supabase = client({ insert: () => response.promise })
  const first = saveNewEmployee(supabase, request, payload)
  const changed = saveNewEmployee(supabase, request, { ...payload, first_name: 'Changed' })
  const rejected = assert.rejects(changed, /already been saved/)
  response.resolve({ data: saved(request.id), error: null })
  await first
  await rejected
  assert.equal(supabase.calls.inserts.length, 1)
})
