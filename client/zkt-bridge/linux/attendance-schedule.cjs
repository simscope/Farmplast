'use strict';
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');

const slotPattern = /^auto:\d{4}-\d{2}-\d{2}:(?:[0-9]|1[0-9]|2[0-3])$/;
function dateValue(value) {
  const date = value instanceof Date ? new Date(value) : new Date(value);
  if (!Number.isFinite(date.getTime())) throw Error('Invalid attendance schedule time');
  return date;
}
function dayKey(date) {
  return [date.getFullYear(), String(date.getMonth() + 1).padStart(2, '0'), String(date.getDate()).padStart(2, '0')].join('-');
}
function readState(file) {
  try {
    const info = fs.lstatSync(file);
    if (!info.isFile() || info.isSymbolicLink() || info.size > 65536) throw Error('Invalid attendance schedule state file');
    const state = JSON.parse(fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, ''));
    if (state?.schema !== 1 || !Array.isArray(state.completed) || !state.failures || typeof state.failures !== 'object' || Array.isArray(state.failures)) throw Error('Invalid attendance schedule state');
    for (const key of state.completed) if (typeof key !== 'string' || !slotPattern.test(key)) throw Error('Invalid completed attendance slot');
    for (const [key, value] of Object.entries(state.failures)) {
      if (!slotPattern.test(key) || !Number.isSafeInteger(value?.attempt) || value.attempt < 1 || !Number.isFinite(value.nextRetryAt) || value.nextRetryAt < 0) throw Error('Invalid failed attendance slot');
    }
    return state;
  } catch (error) {
    if (error.code === 'ENOENT') return {schema: 1, completed: [], failures: {}};
    throw error;
  }
}
function writeState(file, state) {
  fs.mkdirSync(path.dirname(file), {recursive: true, mode: 0o700});
  try { if (fs.lstatSync(file).isSymbolicLink()) throw Error('Attendance state cannot be a link'); }
  catch (error) { if (error.code !== 'ENOENT') throw error; }
  const temporary = file + '.' + crypto.randomUUID() + '.tmp';
  try {
    fs.writeFileSync(temporary, JSON.stringify(state) + '\n', {flag: 'wx', mode: 0o600});
    fs.renameSync(temporary, file);
  } finally {
    try { fs.unlinkSync(temporary); } catch (error) { if (error.code !== 'ENOENT') throw error; }
  }
}

/** State contains only clock slots and bounded retry metadata, never attendance. */
function createAttendanceSchedule({hours = [8, 20], stateFile, now = () => new Date(), retryBaseMs = 30000, retryMaxMs = 300000, getCompleted = () => []} = {}) {
  if (!Array.isArray(hours) || hours.some(hour => !Number.isInteger(hour) || hour < 0 || hour > 23)) throw Error('Invalid attendance schedule hours');
  hours = [...new Set(hours)].sort((a, b) => a - b);
  if (typeof stateFile !== 'string' || !path.isAbsolute(stateFile)) throw Error('Attendance schedule requires an absolute state path');
  if (!Number.isFinite(retryBaseMs) || !Number.isFinite(retryMaxMs) || retryBaseMs < 1 || retryMaxMs < retryBaseMs) throw Error('Invalid attendance retry interval');
  let state = readState(stateFile);
  function done(date, hour) {
    const key = 'auto:' + dayKey(date) + ':' + hour;
    const legacy = `auto:${date.getFullYear()}-${date.getMonth() + 1}-${date.getDate()}:${hour}`;
    const previous = getCompleted();
    return state.completed.includes(key) || previous.includes(key) || previous.includes(legacy);
  }
  function save(next, date) {
    const oldest = new Date(date.getFullYear(), date.getMonth(), date.getDate() - 7);
    const cutoff = dayKey(oldest);
    next.completed = [...new Set(next.completed)].filter(key => key.slice(5, 15) >= cutoff).slice(-192);
    next.failures = Object.fromEntries(Object.entries(next.failures).filter(([key]) => key.slice(5, 15) >= cutoff));
    writeState(stateFile, next);
    state = next;
  }
  function slot(date, hour) {
    const slotKey = 'auto:' + dayKey(date) + ':' + hour;
    return {slotKey, date: dayKey(date), hour, attempt: (state.failures[slotKey]?.attempt || 0) + 1};
  }
  return {
    next(value = now()) {
      const date = dateValue(value);
      for (const hour of hours) {
        if (hour > date.getHours() || done(date, hour)) continue;
        const candidate = slot(date, hour);
        if ((state.failures[candidate.slotKey]?.nextRetryAt || 0) <= date.getTime()) return candidate;
      }
      return null;
    },
    succeed(candidate, value = now()) {
      if (!slotPattern.test(candidate?.slotKey || '')) throw Error('Invalid successful attendance slot');
      const next = JSON.parse(JSON.stringify(state));
      next.completed.push(candidate.slotKey);
      delete next.failures[candidate.slotKey];
      save(next, dateValue(value));
    },
    fail(candidate, value = now()) {
      if (!slotPattern.test(candidate?.slotKey || '')) throw Error('Invalid failed attendance slot');
      const date = dateValue(value);
      const attempt = Math.min((state.failures[candidate.slotKey]?.attempt || 0) + 1, 1000000);
      const delay = Math.min(retryMaxMs, retryBaseMs * (2 ** Math.min(attempt - 1, 30)));
      const next = JSON.parse(JSON.stringify(state));
      next.failures[candidate.slotKey] = {attempt, nextRetryAt: date.getTime() + delay};
      save(next, date);
      return {...state.failures[candidate.slotKey]};
    },
    nextDelayMs(value = now()) {
      const date = dateValue(value);
      const deadlines = hours.filter(hour => !done(date, hour)).map(hour => {
        const candidate = slot(date, hour);
        const due = new Date(date.getFullYear(), date.getMonth(), date.getDate(), hour).getTime();
        return Math.max(due, state.failures[candidate.slotKey]?.nextRetryAt || 0);
      });
      return deadlines.length ? Math.max(0, Math.min(...deadlines) - date.getTime()) : null;
    },
    state: () => JSON.parse(JSON.stringify(state)),
  };
}

/** Caller serializes this tick with command handling; simultaneous ticks coalesce. */
function createAttendanceScheduler(options = {}) {
  if (typeof options.run !== 'function') throw Error('Attendance scheduler requires a runner');
  const engine = createAttendanceSchedule(options);
  const emit = options.onEvent || (() => {});
  const now = options.now || (() => new Date());
  let active = null, closed = false;
  return {
    tick(value = now()) {
      if (closed) return Promise.resolve({status: 'closed'});
      if (active) return active;
      const candidate = engine.next(value);
      if (!candidate) return Promise.resolve({status: 'idle'});
      active = Promise.resolve().then(async () => {
        emit('attendance_started', candidate);
        let result;
        try {
          result = await options.run(candidate);
          if (result?.ok !== true) throw Error('Attendance import was not confirmed');
        } catch (error) {
          const retry = engine.fail(candidate, now());
          emit('attendance_retry_scheduled', {...candidate, ...retry});
          return {status: 'retry', slot: candidate, ...retry};
        }
        // A local write failure propagates. It must not be reported as completed.
        engine.succeed(candidate, now());
        emit('attendance_succeeded', candidate);
        return {status: 'completed', slot: candidate, result};
      }).finally(() => { active = null; });
      return active;
    },
    close() { closed = true; return active || Promise.resolve(); },
    nextDelayMs: value => engine.nextDelayMs(value),
    state: engine.state,
  };
}

module.exports = {createAttendanceSchedule, createAttendanceScheduler};
