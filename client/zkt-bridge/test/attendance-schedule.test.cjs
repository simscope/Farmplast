'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const {createAttendanceSchedule, createAttendanceScheduler} = require('../linux/attendance-schedule.cjs');

function fixture(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'zkt-schedule-'));
  t.after(() => { assert.equal(path.dirname(dir), os.tmpdir()); assert.match(path.basename(dir), /^zkt-schedule-/); fs.rmSync(dir, {recursive: true, force: true}); });
  let time = new Date(2026, 11, 11, 11, 31);
  return {dir, file: path.join(dir, 'schedule.json'), now: () => new Date(time), set: value => {time = new Date(value);}};
}
test('late startup catches up the morning slot and persists completion across restart without prematurely running evening', async t => {
  const f = fixture(t); let calls = 0;
  const options = {stateFile: f.file, now: f.now, run: async () => {calls++; return {ok: true};}};
  const scheduler = createAttendanceScheduler(options);
  assert.equal((await scheduler.tick()).status, 'completed');
  assert.equal((await scheduler.tick()).status, 'idle');
  const restarted = createAttendanceScheduler(options);
  assert.equal((await restarted.tick()).status, 'idle');
  assert.equal(calls, 1);
  f.set(new Date(2026, 11, 11, 20, 1));
  assert.equal((await restarted.tick()).status, 'completed');
  assert.equal(calls, 2);
  assert.equal(restarted.nextDelayMs(), null);
  assert.equal(fs.readdirSync(f.dir).length, 1);
});
test('fetch failure remains uncompleted, waits bounded backoff through restart and succeeds after recovery', async t => {
  const f = fixture(t); let calls = 0;
  const events = [];
  const options = {stateFile: f.file, now: f.now, run: async () => {calls++; if (calls === 1) throw Error('fetch failed PRIVATE'); return {ok: true};}, onEvent: (name, fields) => events.push({name, fields})};
  const scheduler = createAttendanceScheduler(options);
  assert.equal((await scheduler.tick()).status, 'retry');
  assert.equal(scheduler.state().completed.length, 0);
  assert.equal(scheduler.nextDelayMs(), 30000);
  const restarted = createAttendanceScheduler(options);
  f.set(new Date(f.now().getTime() + 29999));
  assert.equal((await restarted.tick()).status, 'idle');
  f.set(new Date(f.now().getTime() + 1));
  assert.equal((await restarted.tick()).status, 'completed');
  assert.equal(calls, 2);
  assert.equal(restarted.state().completed.length, 1);
  assert.deepEqual(restarted.state().failures, {});
  assert.ok(!JSON.stringify(events).includes('PRIVATE'));
  assert.ok(!fs.readFileSync(f.file, 'utf8').includes('PRIVATE'));
});
test('repeated failure backs off only to the configured cap, and ok:false never consumes the slot', async t => {
  const f = fixture(t);
  const scheduler = createAttendanceScheduler({stateFile: f.file, now: f.now, retryBaseMs: 1000, retryMaxMs: 4000, run: async () => ({ok: false})});
  for (const delay of [1000, 2000, 4000, 4000, 4000]) {
    assert.equal((await scheduler.tick()).status, 'retry');
    assert.equal(scheduler.nextDelayMs(), delay);
    f.set(new Date(f.now().getTime() + delay));
  }
  assert.equal(scheduler.state().completed.length, 0);
});
test('concurrent ticks coalesce around one SDK/import operation and closing does not replay it', async t => {
  const f = fixture(t); let calls = 0, release;
  const gate = new Promise(resolve => {release = resolve;});
  const scheduler = createAttendanceScheduler({stateFile: f.file, now: f.now, run: async () => {calls++; await gate; return {ok: true};}});
  const first = scheduler.tick(), second = scheduler.tick();
  assert.equal(first, second);
  await Promise.resolve();
  assert.equal(calls, 1);
  const closed = scheduler.close();
  release(); await Promise.all([first, second, closed]);
  assert.equal((await scheduler.tick()).status, 'closed');
  assert.equal(calls, 1);
});
test('old Windows completion keys suppress a duplicate after upgrade', t => {
  const f = fixture(t);
  const date = f.now();
  const old = `auto:${date.getFullYear()}-${date.getMonth() + 1}-${date.getDate()}:8`;
  const engine = createAttendanceSchedule({stateFile: f.file, now: f.now, getCompleted: () => [old]});
  assert.equal(engine.next(), null);
});
test('corrupt or linked state fails closed before running attendance', async t => {
  const f = fixture(t);
  fs.writeFileSync(f.file, '{invalid');
  assert.throws(() => createAttendanceScheduler({stateFile: f.file, run: () => assert.fail('No SDK on invalid state')}));
  fs.unlinkSync(f.file);
  const outside = path.join(f.dir, 'outside.json');
  fs.writeFileSync(outside, JSON.stringify({schema: 1, completed: [], failures: {}}));
  try { fs.symlinkSync(outside, f.file, 'file'); }
  catch (error) { if (error.code === 'EPERM') return; throw error; }
  assert.throws(() => createAttendanceScheduler({stateFile: f.file, run: () => assert.fail('No SDK through state link')}), /state file/);
});
