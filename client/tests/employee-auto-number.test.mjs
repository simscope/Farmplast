import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import test from 'node:test'
import { PGlite } from '@electric-sql/pglite'
import { employeeNumberForSave } from '../src/utils/employeeNumber.js'
import { initializeTerminationDb } from './helpers/employee-termination-db.mjs'

const allocationSql = await readFile(new URL('../../supabase/employee_plant_transfer.sql', import.meta.url), 'utf8')
const withAllocationDb = async run => {
  const db = new PGlite()
  try {
    await initializeTerminationDb(db)
    await db.exec(allocationSql)
    await run(db)
  } finally {
    await db.close()
  }
}
const nextNumber = async (db, plant = 'PA') => (await db.query(
  'select next_available_employee_number($1) number', [plant],
)).rows[0].number
const createFromForm = async (db, form, id = null) => (await db.query(`
  insert into employees(id, employee_number, first_name, plant_location, active, zkt_enabled)
  values(coalesce($1::uuid, gen_random_uuid()), $2, 'Auto number fixture', $3, true, false)
  returning id, employee_number, zkt_user_id`,
  [id, employeeNumberForSave(form), form.plant_location],
)).rows[0]

test('stale automatic suggestion 110 saves as 111, while a manual 110 still reports a conflict', async () => {
  await withAllocationDb(async db => {
    await db.exec(`insert into employees(employee_number, first_name, plant_location, active, zkt_enabled)
      select number, 'Occupied fixture', 'PA', true, false from generate_series(100, 109) number`)
    const form = { employee_number: String(await nextNumber(db)), plant_location: 'PA' }
    assert.equal(form.employee_number, '110')

    // A different form takes the suggested number while this one remains open.
    const other = await createFromForm(db, form)
    assert.equal(other.employee_number, 110)
    const saved = await createFromForm(db, form)
    assert.equal(saved.employee_number, 111)
    assert.equal(saved.zkt_user_id, 111)
    assert.notEqual(saved.id, other.id)

    await assert.rejects(
      createFromForm(db, { ...form, employee_number_edited: true }),
      error => error.code === '23505' && /Next free Employee Number: 112/.test(error.message),
    )
    assert.equal(await nextNumber(db), 112)
  })
})

test('retrying one client UUID cannot duplicate the employee, employment period, or reservation', async () => {
  await withAllocationDb(async db => {
    const id = '00000000-0000-4000-8000-000000000110'
    const form = { employee_number: String(await nextNumber(db)), plant_location: 'PA' }
    const saved = await createFromForm(db, form, id)
    const nextBeforeRetry = await nextNumber(db)
    const counts = async () => (await db.query(`select
      (select count(*)::int from employees) employees,
      (select count(*)::int from employee_employment_periods) periods,
      (select count(*)::int from employee_number_reservations) reservations`)).rows[0]
    const before = await counts()

    // The insert committed, but the browser did not receive its successful response.
    await assert.rejects(createFromForm(db, form, id), error => error.code === '23505')
    const recovered = (await db.query(
      'select id, employee_number, zkt_user_id from employees where id=$1', [id],
    )).rows
    assert.deepEqual(recovered, [saved])
    assert.deepEqual(await counts(), before)
    assert.equal(await nextNumber(db), nextBeforeRetry)
    assert.deepEqual((await db.query(`select
      (select count(*)::int from employee_employment_periods where employee_id=$1) periods,
      (select count(*)::int from employee_number_reservations where employee_id=$1) reservations`,
    [id])).rows[0], { periods: 1, reservations: 1 })
  })
})

test('automatic allocation reports an exhausted plant range without creating an employee', async () => {
  await withAllocationDb(async db => {
    await db.exec(`insert into employees(employee_number, first_name, plant_location, active, zkt_enabled)
      select number, 'Occupied fixture', 'PA', true, false from generate_series(100, 199) number`)
    const before = (await db.query('select count(*)::int count from employees')).rows[0].count
    const nextNj = await nextNumber(db, 'NJ')
    await assert.rejects(
      createFromForm(db, { employee_number: '199', plant_location: 'PA' }),
      error => error.code === '23514' && /No free Employee Number for PA/.test(error.message),
    )
    assert.equal((await db.query('select count(*)::int count from employees')).rows[0].count, before)
    assert.equal(await nextNumber(db, 'NJ'), nextNj)
  })
})
