import test from 'node:test'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { PGlite } from '@electric-sql/pglite'

const admin = '00000000-0000-0000-0000-000000000001'
const viewer = '00000000-0000-0000-0000-000000000002'
const migration = await readFile(new URL('../../supabase/migrations/20261208223938_pa_climate_shared_map_layout.sql', import.meta.url), 'utf8')
const positions = { 'pa-zone-1': { x: 24.5, y: 81 }, 'pa-zone-9': { x: 7, y: 93 } }

async function database() {
  const db = new PGlite()
  await db.exec(`
    create role anon;
    create role authenticated;
    create schema auth;
    create function auth.uid() returns uuid language sql stable as $$
      select nullif(current_setting('test.uid', true), '')::uuid
    $$;
    grant usage on schema public, auth to anon, authenticated;
    create table public.profiles (id uuid primary key, role text);
    insert into public.profiles values ('${admin}', 'admin'), ('${viewer}', 'user');
    alter table public.profiles enable row level security;
    grant select on public.profiles to authenticated;
    create policy profiles_own_read on public.profiles
      for select to authenticated using (id = (select auth.uid()));
  `)
  await db.exec(migration)
  return db
}

async function asUser(db, role, uid = '') {
  await db.exec('reset role')
  await db.query("select set_config('test.uid', $1, false)", [uid])
  await db.exec(`set role ${role}`)
}

async function save(db, value, revision) {
  return db.query(`update public.pa_climate_map_layout set positions = $1::jsonb
    where id = 'pa' and revision = $2 returning positions, revision, updated_at`, [JSON.stringify(value), revision])
}

test('public readers share one layout while only the current profile admin can update', async () => {
  const db = await database()
  try {
    await asUser(db, 'anon')
    assert.deepEqual((await db.query('select id, positions, revision from public.pa_climate_map_layout')).rows,
      [{ id: 'pa', positions: {}, revision: 0 }])
    await assert.rejects(save(db, positions, 0), /permission denied/)

    await asUser(db, 'authenticated', viewer)
    assert.equal((await save(db, positions, 0)).rows.length, 0)
    // An admin row exists but the caller cannot borrow its role or see its profile.
    assert.equal((await db.query('select count(*)::int n from profiles')).rows[0].n, 1)
    await asUser(db, 'authenticated')
    assert.equal((await save(db, positions, 0)).rows.length, 0)

    await asUser(db, 'authenticated', admin)
    const saved = (await save(db, positions, 0)).rows[0]
    assert.deepEqual(saved.positions, positions)
    assert.equal(saved.revision, 1)
    assert.ok(saved.updated_at)

    // Another browser editing revision zero cannot overwrite the accepted layout.
    assert.equal((await save(db, { 'pa-zone-2': { x: 30, y: 40 } }, 0)).rows.length, 0)
    assert.equal((await save(db, positions, 1)).rows[0].revision, 2)
    for (const role of ['anon', 'authenticated']) {
      await asUser(db, role, viewer)
      assert.deepEqual((await db.query('select positions, revision from public.pa_climate_map_layout')).rows[0],
        { positions, revision: 2 })
    }
  } finally { await db.close() }
})

test('invalid coordinates and identities cannot replace the shared map', async () => {
  const db = await database()
  try {
    await asUser(db, 'authenticated', admin)
    const invalid = [null, [], 'map', { zone: null }, { zone: [] },
      { zone: { x: '20', y: 30 } }, { zone: { x: 20 } },
      { zone: { x: 6.999, y: 30 } }, { zone: { x: 20, y: 93.001 } },
      { zone: { x: 20, y: 30, other: true } },
      { 'unsafe.zone': { x: 20, y: 30 } }, { '': { x: 20, y: 30 } },
      { ['x'.repeat(65)]: { x: 20, y: 30 } },
      Object.fromEntries(Array.from({ length: 129 }, (_, i) => ['zone_' + i, { x: 20, y: 30 }])),
    ]
    for (const value of invalid) await assert.rejects(save(db, value, 0), /Map |map |Invalid /)
    assert.deepEqual((await db.query('select positions, revision from public.pa_climate_map_layout')).rows[0],
      { positions: {}, revision: 0 })
    assert.equal((await save(db, positions, 0)).rows[0].revision, 1)
  } finally { await db.close() }
})

test('clients cannot replace singleton identity, revisions, timestamps, or delete the map', async () => {
  const db = await database()
  try {
    await asUser(db, 'authenticated', admin)
    for (const query of [
      "insert into public.pa_climate_map_layout (id) values ('pa')",
      'delete from public.pa_climate_map_layout',
      "update public.pa_climate_map_layout set id = 'other'",
      'update public.pa_climate_map_layout set revision = 100',
      "update public.pa_climate_map_layout set updated_at = '2000-01-01'",
      'select public.validate_pa_climate_map_layout()',
    ]) await assert.rejects(db.query(query), /permission denied/)
    const initial = (await db.query('select updated_at from public.pa_climate_map_layout')).rows[0].updated_at
    const saved = (await save(db, positions, 0)).rows[0]
    assert.equal(saved.revision, 1)
    assert.ok(saved.updated_at >= initial)
  } finally { await db.close() }
})
