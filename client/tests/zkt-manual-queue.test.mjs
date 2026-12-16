import test from 'node:test'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { PGlite } from '@electric-sql/pglite'

const migration = await readFile(new URL('../../supabase/migrations/20261216025815_zkt_manual_command_queue.sql', import.meta.url), 'utf8')
const person = '12345678-abcd-4321-9876-123456789123'

test('manual ZKT queue under operator permissions', async t => {
  const db = new PGlite()
  t.after(() => db.close())
  await db.exec(`create role anon;
    create role authenticated;
    create role service_role;
    create schema farmplast_zkt_private;
    revoke all on schema farmplast_zkt_private from public;
    create table public.zkt_bridge_commands(
      id uuid primary key default gen_random_uuid(), command text, payload jsonb,
      status text, created_at timestamptz default now()
    );
    alter table public.zkt_bridge_commands enable row level security;
    grant select, insert on public.zkt_bridge_commands to authenticated;
    create policy manual_read on public.zkt_bridge_commands for select to authenticated using (true);
    create policy manual_write on public.zkt_bridge_commands for insert to authenticated with check (true);
    create function route_zkt_general_import() returns trigger language plpgsql as $$
    begin
      if new.status = 'pending' and new.payload->>'plant_location' = 'NJ'
        and new.command in ('pull_attendance','sync_one_employee')
        then new.status := 'pending_attendance'; end if;
      return new;
    end $$;
    create trigger zz_route_zkt_general_import before insert on public.zkt_bridge_commands
      for each row execute function route_zkt_general_import();`)
  await db.exec(migration)
  const enqueue = async (command, payload) => (await db.query(
    'select public.enqueue_zkt_manual_command($1,$2::jsonb) as request', [command, JSON.stringify(payload)]
  )).rows[0].request
  const nj = { plant_location: 'NJ' }, pa = { plant_location: 'PA' }
  const employee = { ...nj, employee_id: person }
  await db.exec('set role anon')
  await assert.rejects(enqueue('test', nj), /permission denied/)
  await db.exec('set role authenticated')

  for (const [command, payload] of [
    ['identity_disable_employee', employee], ['delete_employee_from_zkt', nj],
    ['pull_attendance', employee], ['verify_employees', { ...pa, employee_id: null }],
    ['test', { plant_location: 'NY' }], ['sync_one_employee', { ...pa, employee_id: 'not-uuid' }],
    ['test', { ...pa, status: 'done' }], ['test', null],
  ]) await assert.rejects(enqueue(command, payload), /Invalid|Select an employee/)

  for (const command of ['test', 'verify_employees', 'pull_attendance']) {
    const first = await enqueue(command, nj)
    assert.equal(first.status, command === 'pull_attendance' ? 'pending_attendance' : 'pending')
    assert.deepEqual(await enqueue(command, nj), { ...first, reused: true })
    const other = await enqueue(command, pa)
    assert.equal(other.status, 'pending_pa')
    assert.notEqual(other.id, first.id)
  }
  const verify = await enqueue('verify_employees', employee)
  assert.equal(verify.reused, false)
  const sync = await enqueue('sync_one_employee', employee)
  assert.equal(sync.status, 'pending_attendance')
  assert.deepEqual(await enqueue('sync_one_employee', { ...employee, employee_id: person.toUpperCase() }),
    { ...sync, reused: true })
  await assert.rejects(enqueue('delete_employee_from_zkt', employee), /conflicting/)
  await db.exec('reset role')
  const automatic = await db.query("insert into zkt_bridge_commands(command,payload,status) values('sync_one_employee',$1,'pending') returning id", [JSON.stringify(employee)])
  assert.equal(automatic.rows.length, 0)
  const transition = async (id, status) => {
    await db.exec('reset role')
    await db.query('update zkt_bridge_commands set status=$2 where id=$1', [id, status])
    await db.exec('set role authenticated')
  }
  await transition(sync.id, 'running')
  assert.equal((await enqueue('sync_one_employee', employee)).id, sync.id)
  await transition(sync.id, 'done')
  const deletion = await enqueue('delete_employee_from_zkt', employee)
  await assert.rejects(enqueue('sync_one_employee', employee), /conflicting/)
  await assert.rejects(enqueue('sync_employees', nj), /conflicting/)
  assert.equal((await enqueue('sync_employees', pa)).status, 'pending_pa')
  await transition(deletion.id, 'error')
  assert.notEqual((await enqueue('delete_employee_from_zkt', employee)).id, deletion.id)
  await db.exec('reset role')
  await db.exec("insert into zkt_bridge_commands(command,payload,status) select 'identity_disable_employee','{}'::jsonb,'pending_pa' from generate_series(1,2)")
})
