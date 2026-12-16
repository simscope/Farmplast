import assert from 'node:assert/strict'
import test from 'node:test'
import { enqueueZktCommand, watchZktCommands, zktPollDelay, zktStatusText } from '../src/utils/zktManualCommands.js'

const id = '11111111-1111-4111-8111-111111111111'
const other = '22222222-2222-4222-8222-222222222222'
const sync = { id, command: 'sync_one_employee', status: 'pending_pa' }

function harness() {
  const storage = new Map()
  const requests = []
  const win = Object.assign(new EventTarget(), {
    document: Object.assign(new EventTarget(), { hidden: false }),
    sessionStorage: {
      getItem: key => storage.get(key),
      setItem: (key, value) => storage.set(key, value),
      removeItem: key => storage.delete(key),
    },
    setTimeout(callback, ms) { win.pending = { callback, ms }; return win.pending },
    clearTimeout(handle) { if (win.pending === handle) win.pending = undefined },
  })
  const client = {
    from(table) {
      assert.equal(table, 'zkt_bridge_commands')
      return {
        select(fields) {
          assert.match(fields, /message:result->>message/)
          assert.doesNotMatch(fields, /(^|,)result(,|$)|users|password|card_number/)
          return this
        },
        in(column, values) {
          assert.equal(column, 'id')
          requests.push(values)
          return this
        },
        async abortSignal() { return win.read() },
      }
    },
  }
  return {
    storage, win, requests,
    watch(userId, onRestoredDone) {
      return watchZktCommands({ client, userId, win, onRestoredDone, onChange: rows => { win.rows = rows } })
    },
    async poll(read) {
      assert.ok(win.pending)
      win.read = read
      const { callback } = win.pending
      win.pending = undefined
      await callback()
    },
  }
}

test('only the atomic manual enqueue RPC receives the original command and selection', async () => {
  const payload = { plant_location: 'PA', employee_id: other }
  let calls = 0
  const client = {
    rpc(fn, args) {
      calls++
      assert.equal(fn, 'enqueue_zkt_manual_command')
      assert.deepEqual(args, { p_command: sync.command, p_payload: payload })
      return { abortSignal: async () => ({ data: { ...sync, reused: calls > 1 } }) }
    },
  }
  assert.equal((await enqueueZktCommand(client, sync.command, payload)).reused, false)
  assert.equal((await enqueueZktCommand(client, sync.command, payload)).reused, true)
  const denied = { rpc: () => ({ abortSignal: async () => ({ error: Error('Access denied') }) }) }
  await assert.rejects(enqueueZktCommand(denied, sync.command, payload), /Access denied/)
})

test('one queued ID for repeated actions, grouped with the other plant, polls until completion', async () => {
  const h = harness()
  let completions = 0
  const watcher = h.watch('operator')
  const done = () => { completions++ }
  watcher.track(sync, 'Employee name', done)
  watcher.track({ ...sync, reused: true }, 'Employee name', done)
  assert.match(zktStatusText(h.win.rows[0]), /Already queued/)
  const pull = { id: other, command: 'pull_attendance', status: 'pending_attendance' }
  watcher.track(pull, 'Pull NJ', done)
  assert.equal(h.win.rows.length, 2)
  assert.doesNotMatch([...h.storage.values()].join(), /Employee name/)
  await h.poll(() => ({ data: [sync, pull] }))
  assert.deepEqual(h.requests, [[id, other]])
  assert.match(zktStatusText(h.win.rows[1]), /Waiting for the bridge/)
  await h.poll(() => ({ data: [{ ...sync, status: 'running' }, { ...pull, status: 'done', inserted: '3' }] }))
  assert.match(zktStatusText(h.win.rows[0]), /running/i)
  assert.match(zktStatusText(h.win.rows[1]), /Inserted 3/)
  assert.equal(completions, 1)
  await h.poll(() => ({ data: [{ ...sync, status: 'done', ok: 'true', synced: '1' }] }))
  assert.match(zktStatusText(h.win.rows[0]), /Completed.*Synced 1/)
  assert.deepEqual(h.requests.at(-1), [id])
  assert.equal(completions, 2)
  assert.equal(h.win.pending, undefined)
  assert.equal(h.storage.size, 0)
  watcher.stop()
})

test('status read failures keep the request; late terminal failures are explicit', async () => {
  const h = harness()
  const watcher = h.watch('operator')
  watcher.track(sync, 'Sync')
  for (const read of [() => { throw Error('offline') }, () => ({ error: Error('network') }), () => ({ data: [] })]) {
    await h.poll(read)
    assert.match(zktStatusText(h.win.rows[0]), /Request saved.*No need to resend/)
    assert.equal(h.storage.size, 1)
  }
  await h.poll(() => ({ data: [sync] }))
  assert.match(zktStatusText(h.win.rows[0]), /Queued/)
  await h.poll(() => ({ data: [{ ...sync, status: 'error', error: 'No acknowledgement' }] }))
  assert.match(zktStatusText(h.win.rows[0]), /Failed.*No acknowledgement/)
  assert.equal(h.win.pending, undefined)
  assert.equal(h.storage.size, 0)
  watcher.stop()
})

test('reload tracks the same request only for this user and updates employee state after completion', async () => {
  const h = harness()
  let refreshed = 0
  const first = h.watch('operator')
  first.track(sync, 'Employee name')
  first.stop()
  const different = h.watch('another')
  assert.equal(h.win.rows.length, 0)
  different.stop()
  const restored = h.watch('operator', () => refreshed++)
  assert.equal(h.win.rows[0].id, id)
  h.win.document.hidden = true
  h.win.document.dispatchEvent(new Event('visibilitychange'))
  assert.equal(h.win.pending, undefined)
  h.win.document.hidden = false
  h.win.document.dispatchEvent(new Event('visibilitychange'))
  await h.poll(() => ({ data: [{ ...sync, status: 'done', ok: 'false', failed: '1' }] }))
  assert.equal(refreshed, 1)
  assert.match(zktStatusText(h.win.rows[0]), /Failed/)
  restored.stop()
  h.win.dispatchEvent(new Event('online'))
  assert.equal(h.win.pending, undefined)
})

test('slow poll backs off instead of timing out and stops when the view is removed', async () => {
  assert.ok(zktPollDelay(15000) > zktPollDelay(0))
  assert.equal(zktPollDelay(300000), 60000)
  assert.equal(zktPollDelay(86400000), 60000)
  const h = harness()
  const watcher = h.watch('operator')
  watcher.track(sync, 'Sync')
  let complete
  const request = h.poll(() => new Promise(resolve => { complete = resolve }))
  watcher.stop()
  complete({ data: [{ ...sync, status: 'done' }] })
  await request
  assert.equal(h.win.pending, undefined)
  assert.equal(h.storage.size, 1)
})
