const pending = new Set(['pending', 'pending_pa', 'pending_attendance'])
const uuid = /^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/i

export async function enqueueZktCommand(client, command, payload) {
  const { data, error } = await client.rpc('enqueue_zkt_manual_command', {
    p_command: command,
    p_payload: payload,
  }).abortSignal(AbortSignal.timeout(20000))
  if (error) throw error
  if (!data?.id) throw new Error('Could not confirm the ZKT request.')
  return data
}

export function zktStatusText(row) {
  if (row.unavailable) return 'Request saved. Checking status again when connected. No need to resend.'
  if (row.status === 'running') return row.reused ? 'Already running on the bridge.' : 'Running on the bridge.'
  if (pending.has(row.status)) {
    return (row.reused ? 'Already queued.' : 'Queued.') + ' Waiting for the bridge to connect or finish its current task. No need to resend.'
  }
  if (row.status === 'error') return 'Failed · ' + (row.error || row.result_error || row.message || 'Bridge command failed.')
  if (row.status !== 'done') return 'Checking status…'

  const parts = ['Completed']
  if (row.message) parts.push(row.message)
  for (const [key, label] of [
    ['total', 'Total'], ['synced', 'Synced'], ['verified', 'Verified'],
    ['already_on_device', 'Already on device'], ['on_device', 'On ZKT'],
    ['missing_on_zkt', 'Missing'], ['inserted', 'Inserted'], ['skipped', 'Skipped'],
    ['failed', 'Failed'],
  ]) {
    if (row[key] != null) parts.push(label + ' ' + row[key])
  }
  if (row.result_error) parts.push(row.result_error)
  return parts.join(' · ')
}

// Select just the counters shown in the dashboard. Verification results can
// also contain the terminal's entire inventory.
const fields = [
  'id,command,status,error,plant:payload->>plant_location,employee:payload->>employee_id',
  'result_error:result->>error',
  ...['ok', 'message', 'total', 'synced', 'verified', 'already_on_device',
    'on_device', 'missing_on_zkt', 'inserted', 'skipped', 'failed'].map(key => key + ':result->>' + key),
].join(',')

export function zktPollDelay(ageMs) {
  if (ageMs < 15000) return 1500
  if (ageMs < 60000) return 5000
  if (ageMs < 300000) return 15000
  return 60000
}

// Track only the current operator's requests. A tab reload resumes reads of
// the same IDs. It never sends a command or replays a SACS operation.
export function watchZktCommands({ client, userId, onChange, onRestoredDone, win = window }) {
  const key = userId && 'farmplast.zkt.pending.' + userId
  const active = new Map()
  const callbacks = new Map()
  let recent = []
  let stopped = false, reading = false, timer, started = Date.now()
  try {
    const ids = key && JSON.parse(win.sessionStorage.getItem(key))
    if (Array.isArray(ids)) {
      for (const id of ids) if (uuid.test(id)) active.set(id, { id })
    }
  } catch { /* In-memory tracking still works without session storage. */ }

  function publish() {
    if (stopped) return
    try {
      if (key && active.size) win.sessionStorage.setItem(key, JSON.stringify([...active.keys()]))
      else if (key) win.sessionStorage.removeItem(key)
    } catch { /* Private browsing can restrict storage. */ }
    onChange([...active.values(), ...recent])
  }

  function schedule(delay) {
    win.clearTimeout(timer)
    if (!stopped && active.size && !win.document.hidden) timer = win.setTimeout(poll, delay)
  }

  async function poll() {
    if (stopped || reading || !active.size || win.document.hidden) return
    reading = true
    const ids = [...active.keys()]
    const reload = new Set()
    try {
      for (let i = 0; i < ids.length && !stopped; i += 50) {
        const batch = ids.slice(i, i + 50)
        let rows
        try {
          const { data, error } = await client.from('zkt_bridge_commands')
            .select(fields).in('id', batch).abortSignal(AbortSignal.timeout(15000))
          if (!error) rows = new Map(data.map(row => [row.id, row]))
        } catch { /* A failed status read is not a bridge failure. */ }
        if (stopped) return
        for (const id of batch) {
          const previous = active.get(id)
          const row = rows?.get(id)
          if (!row) {
            active.set(id, { ...previous, unavailable: true })
            continue
          }
          const next = { ...previous, ...row, unavailable: false }
          if (pending.has(row.status) || row.status === 'running') {
            active.set(id, next)
            continue
          }
          if (row.status === 'done' && row.command !== 'test') {
            reload.add(callbacks.get(id) || onRestoredDone)
          }
          if (row.status === 'done' && (String(row.ok) === 'false' || Number(row.failed) > 0)) {
            next.status = 'error'
            if (!next.result_error && Number(row.failed) > 0) next.error = `${row.failed} employee records failed to sync.`
          }
          if (row.status !== 'done' && row.status !== 'error') {
            next.status = 'error'
            next.error = 'Unexpected bridge status. Check the command before retrying.'
          }
          active.delete(id)
          callbacks.delete(id)
          recent = [next, ...recent].slice(0, 3)
        }
      }
      publish()
    } finally {
      reading = false
      schedule(zktPollDelay(Date.now() - started))
    }
    for (const callback of reload) if (callback) await callback()
  }

  const resume = () => schedule(0)
  win.addEventListener('online', resume)
  win.addEventListener('focus', resume)
  win.document.addEventListener('visibilitychange', resume)
  publish()
  resume()

  return {
    track(command, label, afterDone) {
      if (stopped) return
      started = Date.now()
      recent = recent.filter(item => item.id !== command.id)
      active.set(command.id, { ...command, label })
      if (afterDone) callbacks.set(command.id, afterDone)
      publish()
      schedule(500)
    },
    stop() {
      stopped = true
      win.clearTimeout(timer)
      win.removeEventListener('online', resume)
      win.removeEventListener('focus', resume)
      win.document.removeEventListener('visibilitychange', resume)
    },
  }
}
