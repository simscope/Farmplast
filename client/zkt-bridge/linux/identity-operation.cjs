'use strict'

const crypto = require('node:crypto')
const fs = require('node:fs')
const path = require('node:path')
const { isDeepStrictEqual } = require('node:util')
const { COMMANDS, REQUEST_DATA } = require('node-zklib/constants')

const RECORD_SIZE = 72
const MAX_USERS = 5000
const TCP_MAGIC = Buffer.from([0x50, 0x50, 0x82, 0x7d])
const TCP_FRAME_LIMIT = 1024 * 1024
const TCP_ADAPTER = Symbol('verified-identity-tcp')
const requireSafe = (condition, message) => { if (!condition) throw new Error(message) }
const same = (a, b) => String(a) === String(b)
const digest = record => crypto.createHash('sha256').update(record).digest('hex')

/**
 * Pinned node-zklib resolves writeMessage on the first data event, including a
 * trailing ACK from a previous buffered transfer. Identity operations require
 * complete TCP frames and the exact session/wire reply ID before consuming an
 * acknowledgement. This adapter is installed only on the identity connection.
 */
function prepareIdentityTransport(zk) {
  requireSafe(zk?.connectionType === 'tcp', 'Verified identity transport requires TCP')
  const tcp = zk.zklibTcp, socket = tcp?.socket
  requireSafe(socket && typeof socket.on === 'function' && typeof socket.write === 'function'
    && typeof socket.removeAllListeners === 'function' && typeof tcp.writeMessage === 'function',
    'Verified identity transport requires the pinned TCP socket interface')
  if (tcp[TCP_ADAPTER]) return tcp[TCP_ADAPTER]
  const state = { active: false, poisoned: false, receiveBuffer: Buffer.alloc(0), failCurrent: null }
  tcp[TCP_ADAPTER] = state
  const emit = socket.emit
  const framingFailure = error => {
    state.poisoned = true
    if (state.failCurrent) state.failCurrent(error)
    else socket.destroy?.()
  }
  // Frame the identity socket once, including periods with no control request
  // listener and legacy requestData/readWithBuffer phases. A partial trailing ACK
  // must survive the request which preceded it, rather than becoming the next
  // request's invalid signature. No bytes are scanned away to guess a boundary.
  socket.emit = function (event, chunk, ...rest) {
    if (event !== 'data') return emit.call(this, event, chunk, ...rest)
    if (state.poisoned) return false
    if (!Buffer.isBuffer(chunk) || state.receiveBuffer.length + chunk.length > TCP_FRAME_LIMIT) {
      framingFailure(new Error('Identity TCP response exceeded its framing bound')); return false
    }
    state.receiveBuffer = Buffer.concat([state.receiveBuffer, chunk])
    let delivered = false
    while (state.receiveBuffer.length >= 8) {
      if (!state.receiveBuffer.subarray(0, 4).equals(TCP_MAGIC)) {
        framingFailure(new Error('Identity TCP response has an invalid frame signature')); return false
      }
      const size = state.receiveBuffer.readUInt32LE(4)
      if (size < 8 || size > TCP_FRAME_LIMIT - 8) {
        framingFailure(new Error('Identity TCP response has an invalid frame size')); return false
      }
      if (state.receiveBuffer.length < size + 8) break
      const frame = Buffer.from(state.receiveBuffer.subarray(0, size + 8))
      state.receiveBuffer = state.receiveBuffer.subarray(size + 8)
      delivered = emit.call(this, 'data', frame) || delivered
      if (state.poisoned) return false
    }
    return delivered
  }
  tcp.writeMessage = (message, connect) => {
    if (state.poisoned) return Promise.reject(new Error('Identity TCP connection requires reconnection after an uncertain response'))
    if (state.active) return Promise.reject(new Error('Concurrent identity TCP requests are forbidden'))
    if (!Buffer.isBuffer(message) || message.length < 16 || !message.subarray(0, 4).equals(TCP_MAGIC)
      || message.readUInt32LE(4) !== message.length - 8 || message.length > TCP_FRAME_LIMIT) {
      return Promise.reject(new Error('Invalid outgoing identity TCP frame'))
    }
    state.active = true
    const session = message.readUInt16LE(12), reply = message.readUInt16LE(14)
    const duration = connect ? 2000 : Math.min(Math.max(Number(tcp.timeout) || 10000, 1), 30000)
    return new Promise((resolve, reject) => {
      let buffer = Buffer.alloc(0), skipped = 0, settled = false, timer
      const cleanup = () => {
        clearTimeout(timer)
        socket.removeListener('data', onData)
        socket.removeListener('error', onError)
        socket.removeListener('close', onClose)
        state.active = false
        state.failCurrent = null
      }
      const fail = error => {
        if (settled) return
        settled = true; state.poisoned = true; cleanup()
        socket.destroy?.()
        reject(error)
      }
      const onError = () => fail(new Error('Identity TCP socket failed while awaiting its exact acknowledgement'))
      const onClose = () => fail(new Error('Identity TCP socket closed before its exact acknowledgement'))
      const onData = chunk => {
        if (settled) return
        if (!Buffer.isBuffer(chunk) || buffer.length + chunk.length > TCP_FRAME_LIMIT) {
          fail(new Error('Identity TCP response exceeded its framing bound')); return
        }
        buffer = Buffer.concat([buffer, chunk])
        while (buffer.length >= 8) {
          if (!buffer.subarray(0, 4).equals(TCP_MAGIC)) {
            fail(new Error('Identity TCP response has an invalid frame signature')); return
          }
          const size = buffer.readUInt32LE(4)
          if (size < 8 || size > TCP_FRAME_LIMIT - 8) {
            fail(new Error('Identity TCP response has an invalid frame size')); return
          }
          if (buffer.length < size + 8) return
          const frame = Buffer.from(buffer.subarray(0, size + 8))
          buffer = buffer.subarray(size + 8)
          if (frame.readUInt16LE(8) === COMMANDS.CMD_REG_EVENT
            || frame.readUInt16LE(12) !== session || frame.readUInt16LE(14) !== reply) {
            if (++skipped > 32) { fail(new Error('Too many stale identity TCP response frames')); return }
            continue
          }
          // Matching error/short ACKs remain visible to the strict operation
          // parser. No earlier ACK can stand in for a current write or count.
          settled = true; cleanup(); resolve(frame); return
        }
      }
      // Buffered SDK reads leave old data handlers installed. They have already
      // settled before the next serialized control command and must not consume
      // fragments or reinterpret the fresh command's response.
      socket.removeAllListeners('data')
      socket.on('data', onData)
      socket.once('error', onError)
      socket.once('close', onClose)
      state.failCurrent = fail
      timer = setTimeout(() => fail(new Error('Identity TCP acknowledgement deadline exceeded')), duration)
      try { socket.write(message, error => { if (error) onError() }) }
      catch { onError() }
    })
  }
  return state
}

function acknowledge(reply, operation) {
  requireSafe(Buffer.isBuffer(reply) && reply.length >= 8 && reply.readUInt16LE(0) === COMMANDS.CMD_ACK_OK,
    `Terminal did not acknowledge ${operation}`)
}

async function readSerial(zk, expected) {
  const reply = await zk.executeCmd(COMMANDS.CMD_OPTIONS_RRQ, Buffer.from('~SerialNumber\0'))
  acknowledge(reply, 'terminal serial read')
  const match = Buffer.from(reply || []).toString('ascii').match(/~SerialNumber=([^\x00\r\n]+)/)
  requireSafe(match && match[1].trim() === expected, 'Terminal serial identity mismatch')
  return expected
}

function decodeInventory(data, count) {
  requireSafe(Buffer.isBuffer(data) && data.length >= 4, 'Terminal user inventory is incomplete')
  const bytes = data.readUInt32LE(0)
  requireSafe(Number.isInteger(count) && count >= 0 && count <= MAX_USERS && bytes === count * RECORD_SIZE
    && data.length === bytes + 4, 'Unsupported or incomplete terminal user inventory')
  const users = [], ids = new Set(), numericIds = new Set(), uids = new Set()
  for (let offset = 4; offset < data.length; offset += RECORD_SIZE) {
    const record = Buffer.from(data.subarray(offset, offset + RECORD_SIZE))
    const uid = record.readUInt16LE(0)
    const id = record.subarray(48, 57).toString('ascii').split('\0', 1)[0]
    requireSafe(uid > 0 && /^[0-9]{1,9}$/.test(id) && !ids.has(id) && !numericIds.has(String(Number(id))) && !uids.has(uid),
      'Terminal user inventory has invalid or duplicate identifiers')
    ids.add(id); numericIds.add(String(Number(id))); uids.add(uid)
    users.push({ id, uid, record, name: record.subarray(11, 35).toString('utf8').split('\0', 1)[0].trim(),
      enabled: (record[2] & 1) === 0 })
  }
  return users
}

async function readUserCount(zk, { prepareTransport = prepareIdentityTransport } = {}) {
  prepareTransport(zk)
  // Validate only the required count field from its matched statistics ACK.
  // The stock SDK can mistake a stale short ACK for stats after buffered reads;
  // identity-local framing above prevents that response from being consumed.
  const reply = await zk.executeCmd(COMMANDS.CMD_GET_FREE_SIZES, '')
  acknowledge(reply, 'user-count read')
  requireSafe(reply.length >= 28, 'Terminal user-count reply is incomplete')
  const count = reply.readUInt32LE(24)
  requireSafe(count <= MAX_USERS, 'Terminal user count exceeds the supported inventory bound')
  return count
}

async function readCompleteInventory(zk, { prepareTransport = prepareIdentityTransport } = {}) {
  prepareTransport(zk)
  requireSafe(zk.connectionType === 'tcp' && typeof zk.zklibTcp?.readWithBuffer === 'function'
    && typeof zk.zklibTcp?.freeData === 'function', 'Verified enabled-state operations require the TCP 72-byte user format')
  const before = await readUserCount(zk, { prepareTransport })
  acknowledge(await zk.zklibTcp.freeData(), 'inventory buffer reset')
  let response
  try { response = await zk.zklibTcp.readWithBuffer(REQUEST_DATA.GET_USERS) }
  finally { acknowledge(await zk.zklibTcp.freeData(), 'inventory buffer release') }
  requireSafe(response && !response.err, 'Terminal user inventory read failed')
  const users = decodeInventory(response.data, before)
  const after = await readUserCount(zk, { prepareTransport })
  requireSafe(after === before && users.length === after,
    'Terminal user count changed during inventory verification')
  return users
}

/** Change only E0, the documented disabled bit. Preserve every other user byte. */
async function setVerifiedUserEnabled(zk, { userId, enabled, serialNumber, expectedName, absenceOnly = false,
  beforeWrite = async () => {}, prepareTransport = prepareIdentityTransport }) {
  requireSafe(/^[0-9]{1,9}$/.test(userId) && typeof enabled === 'boolean' && serialNumber,
    'Invalid terminal enabled-state request')
  prepareTransport(zk)
  await readSerial(zk, serialNumber)
  let lockAttempted = false, userWriteAttempted = false
  try {
    let before = await readCompleteInventory(zk, { prepareTransport })
    let user = before.find(row => row.id === userId)
    requireSafe(user || !before.some(row => Number(row.id) === Number(userId)),
      'Terminal identifier has an ambiguous noncanonical representation')
    requireSafe(!user || !absenceOnly, 'Unmapped terminal account cannot be disabled; only verified absence is allowed')
    if (user && expectedName) requireSafe(user.name.toLowerCase() === expectedName.trim().toLowerCase(),
      'Terminal account name does not match the verified employee')
    requireSafe(user || !enabled, 'Activation requires an existing verified terminal account; synchronize its assignment first')
    if (user && user.enabled !== enabled) {
      lockAttempted = true
      acknowledge(await zk.disableDevice(), 'device lock')
      const locked = await readCompleteInventory(zk, { prepareTransport })
      requireSafe(locked.length === before.length && before.every(previous => {
        const actual = locked.find(row => row.id === previous.id)
        return actual && actual.uid === previous.uid && actual.record.equals(previous.record)
      }), 'Terminal account changed before the reader lock was confirmed')
      before = locked
      user = before.find(row => row.id === userId)
    }
    await beforeWrite()
    const expected = user ? Buffer.from(user.record) : null
    if (expected) expected[2] = enabled ? expected[2] & 0xfe : expected[2] | 1
    if (user && user.enabled !== enabled) {
      userWriteAttempted = true
      acknowledge(await zk.executeCmd(COMMANDS.CMD_USER_WRQ, expected), 'user enabled-state write')
      try { acknowledge(await zk.executeCmd(COMMANDS.CMD_REFRESHDATA, ''), 'reader account refresh') }
      catch (cause) {
        const error = new Error('Terminal recognition refresh was not verified; SDK work must remain fenced')
        error.code = 'SDK_DEVICE_REFRESH_UNVERIFIED'
        error.cause = cause
        throw error
      }
    }
    const after = await readCompleteInventory(zk, { prepareTransport })
    await readSerial(zk, serialNumber)
    requireSafe(after.length === before.length, 'Terminal user inventory changed during enabled-state verification')
    for (const previous of before) {
      const actual = after.find(row => row.id === previous.id)
      requireSafe(actual && actual.uid === previous.uid && actual.record.equals(previous.id === userId ? expected : previous.record),
        'Terminal enabled-state readback changed another account field')
    }
    const actual = after.find(row => row.id === userId)
    requireSafe(user ? actual && actual.enabled === enabled : !actual,
      'Terminal enabled-state readback did not verify the requested state')
    return { ok: true, serialNumber, userId, enabled, readBackVerified: true,
      state: actual ? enabled ? 'enabled' : 'disabled' : 'absent', inventoryCount: after.length,
      proof: { format: 'tcp-user-72', preservedOtherUserBytes: true,
        ...(user ? { beforeSha256: digest(user.record), afterSha256: digest(actual.record) } : {}) } }
  } catch (cause) {
    if (userWriteAttempted && cause.code !== 'SDK_DEVICE_REFRESH_UNVERIFIED') {
      const error = new Error('Terminal account write outcome was not verified; SDK work must remain fenced')
      error.code = 'SDK_USER_WRITE_UNVERIFIED'
      error.cause = cause
      throw error
    }
    throw cause
  } finally {
    // Already-correct/absent states are read-only. Even a lost lock ACK for a
    // real change may have disabled the reader, so always attempt its unlock.
    if (lockAttempted) {
      try { acknowledge(await zk.enableDevice(), 'device unlock') }
      catch (cause) {
        const error = new Error('Terminal reader unlock was not verified; SDK work must remain fenced')
        error.code = 'SDK_DEVICE_UNLOCK_UNVERIFIED'
        error.cause = cause
        throw error
      }
    }
  }
}

async function unwrap(query) {
  const { data, error } = await query
  if (error) throw error
  return data
}

/** One terminal operation at a time; the durable file contains no account bytes. */
function createIntegrationProofStore(file) {
  requireSafe(typeof file === 'string' && path.isAbsolute(file), 'Integration proof requires an absolute private path')
  function load() {
    try {
      const stat = fs.lstatSync(file)
      requireSafe(stat.isFile() && !stat.isSymbolicLink() && stat.size <= 65536
        && (process.platform === 'win32' || (stat.mode & 0o077) === 0), 'Integration proof is not a private regular file')
      const value = JSON.parse(fs.readFileSync(file, 'utf8'))
      requireSafe(value?.schema === 1 && value.job?.id && value.job?.claim_token && value.commandId
        && value.pickedAt && value.expectedSerialNumber && (value.phase === 'intent' || value.phase === 'proof'
          && (value.result?.ok === true && value.result.readBackVerified === true
            || value.result?.ok === false && typeof value.result.error === 'string')), 'Invalid integration proof journal')
      return value
    } catch (error) { if (error.code === 'ENOENT') return null; throw error }
  }
  return {
    load,
    save(value) {
      const previous = load()
      requireSafe(!previous || previous.job.id === value.job.id && previous.job.claim_token === value.job.claim_token,
        'Another integration acknowledgement is still pending')
      fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 })
      requireSafe(!fs.lstatSync(path.dirname(file)).isSymbolicLink(), 'Integration proof directory cannot be a link')
      const temporary = file + '.' + crypto.randomUUID() + '.tmp'
      try {
        const descriptor = fs.openSync(temporary, 'wx', 0o600)
        try { fs.writeFileSync(descriptor, JSON.stringify(value) + '\n'); fs.fsyncSync(descriptor) }
        finally { fs.closeSync(descriptor) }
        fs.renameSync(temporary, file)
        if (process.platform !== 'win32') {
          const directory = fs.openSync(path.dirname(file), 'r')
          try { fs.fsyncSync(directory) } finally { fs.closeSync(directory) }
        }
      } finally { try { fs.unlinkSync(temporary) } catch (error) { if (error.code !== 'ENOENT') throw error } }
    },
    clear(id) {
      const previous = load()
      requireSafe(!previous || previous.job.id === id, 'Integration acknowledgement changed during finalization')
      if (previous) fs.unlinkSync(file)
    },
  }
}

function pendingAcknowledgement(cause) {
  const error = new Error('Verified terminal proof is saved; database acknowledgement remains pending')
  error.code = 'INTEGRATION_ACK_PENDING'
  error.cause = cause
  return error
}

async function reconcileIntegrationProof({ client, proofStore, deviceKey, serialNumber, plant, completeCommand, failCommand }) {
  const saved = proofStore.load()
  if (!saved) return null
  if (saved.phase === 'intent') {
    const error = new Error('A previous terminal operation has an uncertain physical outcome; SDK work is fenced until inspection')
    error.code = 'INTEGRATION_OUTCOME_UNCERTAIN'
    throw error
  }
  try {
    const { job, result, commandId } = saved
    const verified = result.ok === true
    requireSafe(job.device_key === deviceKey && job.target === plant && saved.expectedSerialNumber === serialNumber
      && (!verified || result.serialNumber === serialNumber && result.userId === job.terminal_user_id
        && result.enabled === (job.action === 'activate') && result.readBackVerified === true),
      'Saved integration proof targets another terminal or state')
    let stored = await unwrap(client.from('employee_integration_operations').select('status,claim_token,result').eq('id', job.id).single())
    requireSafe(stored?.claim_token === job.claim_token, 'Saved integration claim is no longer current')
    if (stored.status === 'running') {
      if (verified) await validateOwnership(client, job, deviceKey, plant, serialNumber)
      try {
        await unwrap(client.rpc('finish_employee_integration', { p_operation_id: job.id, p_claim_token: job.claim_token, p_result: result }))
      } catch {
        // A failed HTTP response may follow a committed database transaction.
      }
      stored = await unwrap(client.from('employee_integration_operations').select('status,claim_token,result').eq('id', job.id).single())
    }
    requireSafe(stored?.status === (verified ? 'succeeded' : 'failed') && stored.claim_token === job.claim_token && isDeepStrictEqual(stored.result, result),
      'Database has not accepted this exact verified terminal acknowledgement')
    const queueResult = { ...result, operation_id: job.id, employee_id: job.employee_id, target: job.target }
    if (verified) await completeCommand(commandId, queueResult, saved.pickedAt)
    else await failCommand(commandId, new Error(result.error), saved.pickedAt)
    proofStore.clear(job.id)
    return queueResult
  } catch (error) { throw pendingAcknowledgement(error) }
}

function integrationJournal(command, job, result, serialNumber) {
  const savedJob = Object.fromEntries(['id', 'employee_id', 'period_id', 'terminal_user_id', 'action', 'target',
    'device_key', 'claim_token', 'disableOwnershipVerified'].map(key => [key, job[key]]))
  return { schema: 1, phase: result ? 'proof' : 'intent', commandId: command.id, pickedAt: command.picked_at,
    job: savedJob, ...(result ? { result } : {}), expectedSerialNumber: serialNumber, savedAt: new Date().toISOString() }
}

async function validateOwnership(client, job, deviceKey, plant, serialNumber) {
  // Protected histories/principals/reservations deliberately have no direct
  // service-role SELECT grant. The reviewed read-only RPC checks the exact live
  // claim nonce and current HR state without exposing those tables.
  const current = await unwrap(client.rpc('validate_zkt_integration_claim', {
    p_operation_id: job.id, p_claim_token: job.claim_token, p_device_key: deviceKey,
  }))
  requireSafe(current && current.id === job.id && current.claim_token === job.claim_token
    && current.status === 'running' && current.device_key === deviceKey && current.device_key === job.device_key
    && current.target === plant && current.target === job.target && current.action === job.action
    && same(current.employee_id, job.employee_id) && same(current.period_id, job.period_id)
    && same(current.terminal_user_id, job.terminal_user_id) && same(current.sourcePeriodId, job.period_id)
    && current.expectedSerialNumber === serialNumber && current.systemIdentifierAllowed === true
    && current.reservedPrincipalVerified === true, 'Current integration claim or protected identity proof is stale')
  const enabled = job.action === 'activate'
  requireSafe(['disable', 'activate'].includes(job.action) && current.desiredEnabled === enabled
    && current.sourceEmployeeInactive === !enabled && current.sourcePeriodClosed === !enabled,
    'Current employment state does not authorize the requested terminal operation')
  if (!enabled) {
    requireSafe(typeof current.disableOwnershipVerified === 'boolean'
      && current.disableAbsenceOnly === !current.disableOwnershipVerified,
      'Current device ownership or absence-only proof is unavailable')
  }
  const expectedName = current.currentConfiguredTerminalName
  requireSafe(typeof expectedName === 'string' && expectedName.trim() && expectedName.length <= 48,
    'Current configured employee name is unavailable for the additional physical check')
  return { expectedName: expectedName.trim(), disableOwnershipVerified: current.disableOwnershipVerified === true }
}

async function runIdentityOperation(command, options) {
  const { client, withZkt, verifyDevice, deviceKey, serialNumber, plant, proofStore, completeCommand, failCommand,
    prepareTransport = prepareIdentityTransport } = options
  const payload = command.payload
  const action = command.command === 'identity_disable_employee' ? 'disable'
    : command.command === 'identity_activate_employee' ? 'activate' : null
  requireSafe(proofStore && typeof completeCommand === 'function' && typeof failCommand === 'function'
    && command.id && typeof command.picked_at === 'string' && command.picked_at
    && action && payload && typeof payload === 'object' && !Array.isArray(payload)
    && typeof payload.operation_id === 'string' && payload.operation_id && payload.device_key === deviceKey
    && payload.plant_location === plant && deviceKey && serialNumber, 'Verified integration operation and plant are required')
  const previous = proofStore.load()
  if (previous) {
    const recovered = await reconcileIntegrationProof(options)
    if (previous.commandId === command.id && previous.job.id === payload.operation_id) {
      if (recovered.ok) return recovered
      const error = new Error('Previous terminal operation failed without a verified acknowledgement')
      error.queueAcknowledged = true
      throw error
    }
  }
  const job = await unwrap(client.rpc('claim_employee_integration', { p_operation_id: payload.operation_id, p_device_key: deviceKey }))
  let proof
  try {
    requireSafe(job && job.id === payload.operation_id && job.action === action && job.device_key === deviceKey
      && job.target === plant && job.status === 'running' && typeof job.claim_token === 'string' && job.claim_token
      && /^[0-9]{1,9}$/.test(String(job.terminal_user_id)) && job.period_id && job.employee_id,
      'Claimed integration operation does not match the requested identity')
    job.terminal_user_id = String(job.terminal_user_id)
    const ownership = await validateOwnership(client, job, deviceKey, plant, serialNumber)
    const expectedName = ownership.expectedName
    // A process/power failure before readback leaves this durable fence. A new
    // worker must not infer that the prior SDK write failed and repeat it.
    proofStore.save(integrationJournal(command, job, null, serialNumber))
    proof = await withZkt(async zk => {
      prepareTransport(zk)
      const identity = await verifyDevice(zk)
      requireSafe(identity && identity.deviceKey === deviceKey && identity.serialNumber === serialNumber,
        'Configured terminal identity is not verified')
      return setVerifiedUserEnabled(zk, { userId: job.terminal_user_id, enabled: action === 'activate', serialNumber, expectedName,
        absenceOnly: action === 'disable' && !ownership.disableOwnershipVerified, prepareTransport,
        beforeWrite: async () => {
          const current = await validateOwnership(client, job, deviceKey, plant, serialNumber)
          requireSafe(action !== 'disable' || !ownership.disableOwnershipVerified || current.disableOwnershipVerified,
            'Verified terminal ownership changed before the account write')
          requireSafe(current.expectedName.toLowerCase() === expectedName.toLowerCase(),
            'Current configured employee name changed before the account write')
        } })
    })
    // Persist physical evidence before the first finish RPC. Restart recovery
    // must retry only that exact database ACK, never another SDK operation.
    proofStore.save(integrationJournal(command, job, proof, serialNumber))
    return await reconcileIntegrationProof(options)
  } catch (error) {
    if (['SDK_DEVICE_UNLOCK_UNVERIFIED', 'SDK_DEVICE_REFRESH_UNVERIFIED', 'SDK_USER_WRITE_UNVERIFIED'].includes(error.code)) {
      const uncertain = new Error('Terminal account, recognition or reader unlock is uncertain; the saved intent requires operator inspection')
      uncertain.code = 'INTEGRATION_OUTCOME_UNCERTAIN'
      uncertain.cause = error
      throw uncertain
    }
    // Positive proof must never be converted to a negative ACK after a network
    // or local journal failure. Keep the operation and number held for recovery.
    if (proof) throw error.code === 'INTEGRATION_ACK_PENDING' ? error : pendingAcknowledgement(error)
    if (job?.id && job?.claim_token) {
      try {
        proofStore.save(integrationJournal(command, job,
          { ok: false, error: 'Terminal outcome unverified; the employee number remains reserved' }, serialNumber))
        await reconcileIntegrationProof(options)
        error.queueAcknowledged = true
      } catch (acknowledgementError) { throw pendingAcknowledgement(acknowledgementError) }
    }
    throw error
  }
}

module.exports = { acknowledge, prepareIdentityTransport, decodeInventory, readUserCount, readCompleteInventory, setVerifiedUserEnabled, validateOwnership,
  createIntegrationProofStore, reconcileIntegrationProof, runIdentityOperation }
