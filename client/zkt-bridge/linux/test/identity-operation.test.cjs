'use strict'

const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { COMMANDS } = require('node-zklib/constants')
const { setVerifiedUserEnabled, runIdentityOperation, createIntegrationProofStore, reconcileIntegrationProof } = require('../identity-operation.cjs')

const SERIAL = 'PA-SERIAL'
const DEVICE = 'PA:PA-SERIAL'
const ack = (code = COMMANDS.CMD_ACK_OK) => { const buffer = Buffer.alloc(8); buffer.writeUInt16LE(code); return buffer }
function record({ id = '110', uid = 7, role = 14, name = 'Fixture Person' } = {}) {
  const value = Buffer.alloc(72, 0x55)
  value.writeUInt16LE(uid, 0); value[2] = role
  value.fill(0, 11, 35); value.write(name, 11, 'utf8')
  value.fill(0, 48, 57); value.write(id, 48, 'ascii')
  return value
}
function sdkFixture(initial = [record()], options = {}) {
  let records = initial.map(value => Buffer.from(value)), serialReads = 0, inventories = 0, infoReads = 0
  const calls = { writes: [], locks: 0, unlocks: 0, frees: 0, refreshes: 0 }
  const zk = {
    connectionType: options.udp ? 'udp' : 'tcp',
    disableDevice: async () => { calls.locks++; return ack(options.lockError ? COMMANDS.CMD_ACK_ERROR : undefined) },
    enableDevice: async () => { calls.unlocks++; return ack(options.unlockError ? COMMANDS.CMD_ACK_ERROR : undefined) },
    getInfo: async () => { throw new RangeError('Legacy SDK logCapacity offset exceeds the short stats packet') },
    executeCmd: async (command, value) => {
      if (command === COMMANDS.CMD_OPTIONS_RRQ) {
        serialReads++
        const serial = options.wrongSerial || options.wrongPostSerial && serialReads > 1 ? 'OTHER-SERIAL' : SERIAL
        return Buffer.concat([ack(), Buffer.from('~SerialNumber=' + serial + '\0')])
      }
      if (command === COMMANDS.CMD_GET_FREE_SIZES) {
        const data = Buffer.alloc(options.shortStats ? 24 : 28)
        ack(options.countAckError ? COMMANDS.CMD_ACK_ERROR : undefined).copy(data)
        if (data.length >= 28) data.writeUInt32LE(options.counts?.[infoReads++] ?? records.length, 24)
        return data
      }
      if (command === COMMANDS.CMD_REFRESHDATA) {
        calls.refreshes++
        return ack(options.refreshError ? COMMANDS.CMD_ACK_ERROR : undefined)
      }
      assert.equal(command, COMMANDS.CMD_USER_WRQ, 'Never delete users or biometric templates')
      calls.writes.push(Buffer.from(value))
      if (options.pauseWrite) await options.pauseWrite
      if (options.writeThrows) throw Error('SDK socket failed')
      if (options.writeAckError) return ack(COMMANDS.CMD_ACK_ERROR)
      const uid = value.readUInt16LE(0)
      records = records.map(previous => previous.readUInt16LE(0) === uid ? Buffer.from(value) : previous)
      if (options.badReadback) records[0][39] ^= 1
      return ack()
    },
    zklibTcp: {
      freeData: async () => { calls.frees++; return ack() },
      readWithBuffer: async () => {
        inventories++
        const length = records.length * 72
        const data = Buffer.alloc(4 + length)
        data.writeUInt32LE(length)
        records.forEach((value, index) => value.copy(data, 4 + index * 72))
        return { data: options.truncated ? data.subarray(0, data.length - 1) : data,
          err: options.partialRead ? Error('Partial socket read') : null }
      },
    },
  }
  return { zk, calls, records: () => records, inventories: () => inventories }
}
const request = { userId: '110', enabled: false, serialNumber: SERIAL, expectedName: 'Fixture Person', prepareTransport() {} }

test('disable changes only documented bit zero, preserves the complete account and confirms a second physical inventory', async () => {
  const first = record(), other = record({ id: '111', uid: 8, name: 'Other Person' })
  const f = sdkFixture([first, other])
  let guards = 0
  const result = await setVerifiedUserEnabled(f.zk, { ...request, beforeWrite: async () => { guards++ } })
  assert.equal(result.ok, true); assert.equal(result.enabled, false); assert.equal(result.readBackVerified, true)
  assert.equal(result.state, 'disabled'); assert.equal(result.inventoryCount, 2)
  assert.equal(f.calls.writes.length, 1); assert.equal(guards, 1); assert.equal(f.inventories(), 3)
  const expected = Buffer.from(first); expected[2] |= 1
  assert.deepEqual(f.calls.writes[0], expected)
  assert.deepEqual(f.records()[1], other)
  assert.equal(f.calls.unlocks, 1)
  assert.equal(f.calls.refreshes, 1)
  assert.equal(result.proof.beforeSha256.length, 64)
  assert.ok(!JSON.stringify(result).includes(first.subarray(3, 11).toString('hex')))
})

test('an already disabled account is verified without another write; reactivation preserves privilege and every other byte', async () => {
  const original = record({ role: 15 })
  const f = sdkFixture([original])
  assert.equal((await setVerifiedUserEnabled(f.zk, request)).enabled, false)
  assert.equal(f.calls.writes.length, 0)
  assert.equal(f.calls.locks, 0); assert.equal(f.calls.unlocks, 0)
  assert.equal(f.calls.refreshes, 0)
  const result = await setVerifiedUserEnabled(f.zk, { ...request, enabled: true })
  assert.equal(result.enabled, true); assert.equal(result.state, 'enabled')
  const expected = Buffer.from(original); expected[2] &= 0xfe
  assert.deepEqual(f.calls.writes[0], expected)
})

test('absence requires two complete counted inventories; an existing unmapped account is never changed or acknowledged', async () => {
  const absent = sdkFixture([])
  assert.equal((await setVerifiedUserEnabled(absent.zk, { ...request, absenceOnly: true })).state, 'absent')
  assert.equal(absent.inventories(), 2); assert.equal(absent.calls.writes.length, 0)
  const present = sdkFixture()
  await assert.rejects(setVerifiedUserEnabled(present.zk, { ...request, absenceOnly: true }), /Unmapped/)
  assert.equal(present.calls.writes.length, 0); assert.equal(present.calls.unlocks, 0)
  assert.equal(present.calls.locks, 0); assert.equal(absent.calls.locks, 0); assert.equal(absent.calls.unlocks, 0)
  await assert.rejects(setVerifiedUserEnabled(sdkFixture([]).zk, { ...request, enabled: true }), /synchronize its assignment/)
})

test('wrong serial, unsupported format, partial reads, duplicate identifiers and changing counts fail before any account write', async () => {
  const scenarios = [
    { options: { wrongSerial: true } }, { options: { udp: true } }, { options: { truncated: true } },
    { options: { partialRead: true } }, { options: { counts: [1, 2] } },
    { options: { shortStats: true } }, { options: { countAckError: true } },
    { records: [record(), record({ uid: 8 })] }, { records: [record(), record({ id: '111' })] },
    { records: [record(), record({ id: '00110', uid: 8 })] },
  ]
  for (const scenario of scenarios) {
    const f = sdkFixture(scenario.records, scenario.options)
    await assert.rejects(setVerifiedUserEnabled(f.zk, request))
    assert.equal(f.calls.writes.length, 0)
    assert.equal(f.calls.unlocks, 0)
  }
})

test('a leading-zero account cannot be guessed absent under its normalized employee number', async () => {
  const f = sdkFixture([record({ id: '00110' })])
  await assert.rejects(setVerifiedUserEnabled(f.zk, { ...request, absenceOnly: true }), /noncanonical/)
  assert.equal(f.calls.locks, 0); assert.equal(f.calls.writes.length, 0)
})

test('lock failure still unlocks; failed write ACK, SDK failure, wrong readback or post-write serial cannot report success', async () => {
  for (const options of [{ lockError: true }, { writeAckError: true }, { writeThrows: true },
    { badReadback: true }, { wrongPostSerial: true }, { unlockError: true }]) {
    const f = sdkFixture(undefined, options)
    await assert.rejects(setVerifiedUserEnabled(f.zk, request))
    assert.equal(f.calls.unlocks, 1)
    if (options.lockError) assert.equal(f.calls.writes.length, 0)
  }
})

function integrationFixture(options = {}) {
  const calls = [], f = sdkFixture(options.records, options.sdk)
  const job = { id: 'operation', employee_id: 'employee', period_id: 83, terminal_user_id: '110', action: 'disable',
    target: 'PA', device_key: DEVICE, status: 'running', claim_token: 'claim', disableOwnershipVerified: true, ...options.job }
  const employee = { id: 'employee', employee_number: 110, zkt_user_id: 110, active: false,
    plant_location: 'PA', first_name: 'Fixture', last_name: 'Person', ...options.employee }
  const period = { id: 83, employee_id: 'employee', employee_number: 110, terminal_user_id: 110,
    termination_date: '2026-12-01', legacy_inactive: false, plant_location: 'PA', ...options.period }
  let stored = { status: 'running', claim_token: 'claim' }, finishCalls = 0, sdkConnections = 0, validations = 0, privateSelects = 0
  const rows = {
    zkt_identifier_history: options.mappings ?? [{ employee_id: 'employee', period_id: 83, processing_verified: true, valid_to: null }],
    zkt_reserved_terminal_identifiers: options.reserved || [],
    zkt_identity_principals: { employee_id: 'employee', terminal_user_id: 110 },
    employee_number_reservations: { employee_id: 'employee', employee_number: 110, released_at: null },
  }
  const client = {
    from(table) {
      if (table !== 'employee_integration_operations') {
        privateSelects++
        throw new Error('Private guard-table SELECT is forbidden: ' + table)
      }
      const filters = {}
      const query = { select() { return query }, eq(key, value) { filters[key] = value; return query },
        is() { return query }, or() { return query }, single() { return query },
        then(resolve, reject) {
          let data
          if (table === 'employee_integration_operations') data = stored
          assert.notEqual(data, undefined, 'Unexpected table ' + table)
          return Promise.resolve({ data, error: null }).then(resolve, reject)
        } }
      return query
    },
    async rpc(name, args) {
      calls.push({ name, args })
      if (name === 'claim_employee_integration') return { data: { ...job }, error: null }
      if (name === 'validate_zkt_integration_claim') {
        validations++
        assert.deepEqual(args, { p_operation_id: job.id, p_claim_token: job.claim_token, p_device_key: DEVICE })
        if (validations === options.validationErrorOn) throw TypeError('fetch failed during claim validation')
        if ((options.activeOwners || []).some(owner => owner.id !== job.employee_id)
          || (options.openPeriods || []).some(owner => String(owner.id) !== String(job.period_id) || owner.employee_id !== job.employee_id)
          || rows.zkt_identifier_history.some(mapping => mapping.valid_to == null
            && (mapping.employee_id !== job.employee_id || String(mapping.period_id) !== String(job.period_id)))) {
          return { data: null, error: Error('Current protected claim validation denied') }
        }
        const owned = job.disableOwnershipVerified === true && rows.zkt_identifier_history.some(mapping =>
          mapping.employee_id === job.employee_id && String(mapping.period_id) === String(job.period_id) && mapping.processing_verified === true)
        return { data: { ...job, terminal_user_id: String(period.terminal_user_id), sourcePeriodId: period.id,
          disableOwnershipVerified: owned, disableAbsenceOnly: !owned, reservedPrincipalVerified: true,
          systemIdentifierAllowed: !rows.zkt_reserved_terminal_identifiers.length,
          sourceEmployeeInactive: employee.active === false, sourcePeriodClosed: Boolean(period.termination_date),
          desiredEnabled: job.action === 'activate', expectedSerialNumber: SERIAL, expectedTerminalName: null,
          currentConfiguredTerminalName: 'Fixture Person', ...options.validationOverrides,
          ...options.validationByCall?.[validations] }, error: null }
      }
      assert.equal(name, 'finish_employee_integration')
      finishCalls++
      if (options.finishUnavailable && finishCalls === 1) throw Error('fetch failed')
      stored = { status: args.p_result.ok ? 'succeeded' : 'failed', claim_token: job.claim_token, result: args.p_result }
      if (options.lostSuccessResponse && args.p_result.ok) throw Error('Response lost after commit')
      return { data: null, error: null }
    },
  }
  let pending = null
  const proofStore = options.proofStore || { load: () => pending, save: value => { pending = JSON.parse(JSON.stringify(value)) }, clear: () => { pending = null } }
  const completedCommands = []
  const failedCommands = []
  const command = { id: 'queue-command', picked_at: '2026-12-11T16:00:00.000Z', command: 'identity_disable_employee',
    payload: { operation_id: 'operation', plant_location: 'PA', device_key: DEVICE } }
  return { f, calls, job, command, stored: () => stored, sdkConnections: () => sdkConnections,
    privateSelects: () => privateSelects, validations: () => validations,
    proofStore, completedCommands, failedCommands,
    dependencies: { client, deviceKey: DEVICE, serialNumber: SERIAL, plant: 'PA', proofStore,
      prepareTransport() {},
      completeCommand: async (id, result) => { completedCommands.push({ id, result }) },
      failCommand: async (id, error) => { failedCommands.push({ id, message: error.message }) },
      withZkt: async operation => { sdkConnections++; return operation(f.zk) },
      verifyDevice: async () => ({ deviceKey: DEVICE, serialNumber: options.badVerifiedSerial ? 'WRONG' : SERIAL }) } }
}

test('claimed operation succeeds only after physical proof and the database acceptance; logs/results contain no raw credentials', async () => {
  const f = integrationFixture()
  const result = await runIdentityOperation(f.command, f.dependencies)
  assert.equal(result.operation_id, 'operation'); assert.equal(result.readBackVerified, true)
  assert.equal(f.stored().status, 'succeeded'); assert.equal(f.f.calls.writes.length, 1)
  assert.equal(f.calls[0].name, 'claim_employee_integration')
  assert.equal(f.calls.at(-1).args.p_claim_token, 'claim')
  assert.equal(f.privateSelects(), 0); assert.equal(f.validations(), 3)
})

test('stale period, conflicting owner or claim action fails before SDK, and records an unverified failed operation', async () => {
  for (const options of [{ period: { termination_date: null } }, { activeOwners: [{ id: 'other' }] },
    { openPeriods: [{ id: 99, employee_id: 'other' }] }, { period: { terminal_user_id: 111 } },
    { job: { action: 'activate' } }, { mappings: [{ employee_id: 'other', period_id: 99, valid_to: null }] }]) {
    const f = integrationFixture(options)
    await assert.rejects(runIdentityOperation(f.command, f.dependencies))
    assert.equal(f.sdkConnections(), 0); assert.equal(f.stored().status, 'failed')
    assert.equal(f.calls.at(-1).args.p_result.ok, false)
  }
})

test('unverified physical outcomes fail the integration without an affirmative acknowledgement', async () => {
  for (const options of [{ badVerifiedSerial: true }, { sdk: { writeThrows: true } }, { sdk: { badReadback: true } }]) {
    const f = integrationFixture(options)
    await assert.rejects(runIdentityOperation(f.command, f.dependencies))
    assert.equal(f.stored().status, options.badVerifiedSerial ? 'failed' : 'running')
    if (!options.badVerifiedSerial) assert.equal(f.proofStore.load().phase, 'intent')
    assert.ok(!f.calls.some(call => call.name === 'finish_employee_integration' && call.args.p_result.ok))
  }
})

test('missing historical ownership permits only physical absence, even when an untrusted claim boolean is true', async () => {
  for (const options of [{ job: { disableOwnershipVerified: false } }, { mappings: [] }]) {
    const present = integrationFixture(options)
    await assert.rejects(runIdentityOperation(present.command, present.dependencies), /Unmapped/)
    assert.equal(present.f.calls.writes.length, 0); assert.equal(present.stored().status, 'failed')
    const absent = integrationFixture({ ...options, records: [] })
    assert.equal((await runIdentityOperation(absent.command, absent.dependencies)).state, 'absent')
    assert.equal(absent.f.calls.writes.length, 0); assert.equal(absent.stored().status, 'succeeded')
  }
})

test('lost response after accepted ACK recovers that exact claim without repeating SDK', async () => {
  const accepted = integrationFixture({ lostSuccessResponse: true })
  assert.equal((await runIdentityOperation(accepted.command, accepted.dependencies)).ok, true)
  assert.equal(accepted.f.calls.writes.length, 1)
  assert.equal(accepted.calls.filter(call => call.name === 'claim_employee_integration').length, 1)
  assert.equal(accepted.calls.filter(call => call.name === 'finish_employee_integration').length, 1)
  assert.equal(accepted.completedCommands.length, 1); assert.equal(accepted.proofStore.load(), null)
})

test('a failed finish persists exact proof, then a restarted worker retries only the database ACK and queue completion', async t => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'farmplast-pa-proof-'))
  t.after(() => {
    assert.equal(path.dirname(directory), path.resolve(os.tmpdir()))
    assert.ok(path.basename(directory).startsWith('farmplast-pa-proof-'))
    fs.rmSync(directory, { recursive: true })
  })
  const file = path.join(directory, 'proof.json')
  const firstStore = createIntegrationProofStore(file)
  const f = integrationFixture({ finishUnavailable: true, proofStore: firstStore })
  await assert.rejects(runIdentityOperation(f.command, f.dependencies), error => error.code === 'INTEGRATION_ACK_PENDING')
  assert.equal(f.stored().status, 'running'); assert.equal(f.f.calls.writes.length, 1)
  assert.equal(f.completedCommands.length, 0)
  const saved = JSON.parse(fs.readFileSync(file, 'utf8'))
  assert.equal(saved.job.claim_token, 'claim'); assert.equal(saved.result.enabled, false)
  assert.ok(!('record' in saved.result)); assert.ok(!('password' in saved.result))
  const restartedStore = createIntegrationProofStore(file)
  const result = await reconcileIntegrationProof({ ...f.dependencies, proofStore: restartedStore })
  assert.equal(result.ok, true); assert.equal(f.stored().status, 'succeeded')
  assert.equal(f.f.calls.writes.length, 1); assert.equal(f.sdkConnections(), 1)
  assert.equal(f.completedCommands.length, 1); assert.equal(restartedStore.load(), null)
  assert.ok(!f.calls.some(call => call.name === 'finish_employee_integration' && call.args.p_result.ok === false))
})

test('readback compares UTF-8 account names conservatively without modifying their bytes', async () => {
  const original = record({ name: 'José Person' })
  const f = sdkFixture([original])
  assert.equal((await setVerifiedUserEnabled(f.zk, { ...request, expectedName: 'José Person' })).ok, true)
  const expected = Buffer.from(original); expected[2] |= 1
  assert.deepEqual(f.calls.writes[0], expected)
})

test('a pre-write verification failure survives a failed database response and closes the claim as failed after recovery without SDK replay', async () => {
  const f = integrationFixture({ badVerifiedSerial: true, finishUnavailable: true })
  await assert.rejects(runIdentityOperation(f.command, f.dependencies), error => error.code === 'INTEGRATION_ACK_PENDING')
  assert.equal(f.stored().status, 'running')
  assert.equal(f.proofStore.load().result.ok, false)
  assert.equal(f.failedCommands.length, 0)
  const result = await reconcileIntegrationProof(f.dependencies)
  assert.equal(result.ok, false); assert.equal(f.stored().status, 'failed')
  assert.equal(f.f.calls.writes.length, 0); assert.equal(f.sdkConnections(), 1)
  assert.equal(f.failedCommands.length, 1); assert.equal(f.proofStore.load(), null)
  assert.equal(f.completedCommands.length, 0)
})

test('a hard-stop window has durable intent before the account write, and a restarted worker fences SDK rather than guessing its outcome', async t => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'farmplast-pa-proof-'))
  t.after(() => {
    assert.equal(path.dirname(directory), path.resolve(os.tmpdir()))
    assert.ok(path.basename(directory).startsWith('farmplast-pa-proof-'))
    fs.rmSync(directory, { recursive: true })
  })
  const file = path.join(directory, 'proof.json')
  let release
  const gate = new Promise(resolve => { release = resolve })
  const f = integrationFixture({ sdk: { pauseWrite: gate }, proofStore: createIntegrationProofStore(file) })
  const active = runIdentityOperation(f.command, f.dependencies)
  while (!f.f.calls.writes.length) await new Promise(resolve => setTimeout(resolve, 1))
  assert.equal(JSON.parse(fs.readFileSync(file, 'utf8')).phase, 'intent')
  const restarted = createIntegrationProofStore(file)
  await assert.rejects(reconcileIntegrationProof({ ...f.dependencies, proofStore: restarted }),
    error => error.code === 'INTEGRATION_OUTCOME_UNCERTAIN')
  assert.equal(f.sdkConnections(), 1); assert.equal(f.f.calls.writes.length, 1)
  release()
  assert.equal((await active).ok, true)
  assert.equal(restarted.load(), null)
})

test('an unverified reader unlock retains the intent fence instead of clearing it with a negative ACK', async () => {
  const f = integrationFixture({ sdk: { unlockError: true } })
  await assert.rejects(runIdentityOperation(f.command, f.dependencies), error => error.code === 'INTEGRATION_OUTCOME_UNCERTAIN')
  assert.equal(f.stored().status, 'running')
  assert.equal(f.proofStore.load().phase, 'intent')
  assert.ok(!f.calls.some(call => call.name === 'finish_employee_integration'))
  await assert.rejects(reconcileIntegrationProof(f.dependencies), error => error.code === 'INTEGRATION_OUTCOME_UNCERTAIN')
  assert.equal(f.sdkConnections(), 1); assert.equal(f.f.calls.writes.length, 1)
})

test('an unverified recognition refresh preserves the intent fence after safely unlocking the reader', async () => {
  const f = integrationFixture({ sdk: { refreshError: true } })
  await assert.rejects(runIdentityOperation(f.command, f.dependencies), error => error.code === 'INTEGRATION_OUTCOME_UNCERTAIN')
  assert.equal(f.f.calls.writes.length, 1); assert.equal(f.f.calls.refreshes, 1); assert.equal(f.f.calls.unlocks, 1)
  assert.equal(f.proofStore.load().phase, 'intent'); assert.equal(f.stored().status, 'running')
  assert.ok(!f.calls.some(call => call.name === 'finish_employee_integration'))
})

test('fresh nonce-bound RPC proof rejects changed identity fields or protected guard booleans without any private-table SELECT', async () => {
  for (const validationOverrides of [{ id: 'other-operation' }, { claim_token: 'other-claim' }, { device_key: 'other-device' },
    { employee_id: 'other-employee' }, { period_id: 99 }, { sourcePeriodId: 99 }, { target: 'NJ' },
    { terminal_user_id: '111' }, { action: 'activate' }, { status: 'failed' }, { expectedSerialNumber: 'WRONG' },
    { systemIdentifierAllowed: false }, { reservedPrincipalVerified: false }, { desiredEnabled: true },
    { sourceEmployeeInactive: false }, { sourcePeriodClosed: false }, { disableAbsenceOnly: true }]) {
    const f = integrationFixture({ validationOverrides })
    await assert.rejects(runIdentityOperation(f.command, f.dependencies))
    assert.equal(f.sdkConnections(), 0); assert.equal(f.privateSelects(), 0)
    assert.equal(f.stored().status, 'failed')
  }
})

test('a post-readback validation network failure retains already-fsynced physical proof and retries only the database', async () => {
  const f = integrationFixture({ validationErrorOn: 3 })
  await assert.rejects(runIdentityOperation(f.command, f.dependencies), error => error.code === 'INTEGRATION_ACK_PENDING')
  assert.equal(f.proofStore.load().phase, 'proof'); assert.equal(f.proofStore.load().result.ok, true)
  assert.equal(f.stored().status, 'running'); assert.equal(f.f.calls.writes.length, 1)
  assert.ok(!f.calls.some(call => call.name === 'finish_employee_integration'))
  assert.equal((await reconcileIntegrationProof(f.dependencies)).ok, true)
  assert.equal(f.sdkConnections(), 1); assert.equal(f.f.calls.writes.length, 1)
  assert.equal(f.stored().status, 'succeeded'); assert.equal(f.proofStore.load(), null)
  assert.equal(f.privateSelects(), 0)
})

test('fresh ownership or configured-name changes at the before-write validation cannot change the account', async () => {
  for (const second of [{ disableOwnershipVerified: false, disableAbsenceOnly: true }, { currentConfiguredTerminalName: 'Other Person' }]) {
    const f = integrationFixture({ validationByCall: { 2: second } })
    await assert.rejects(runIdentityOperation(f.command, f.dependencies))
    assert.equal(f.f.calls.writes.length, 0); assert.equal(f.f.calls.unlocks, 1)
    assert.equal(f.stored().status, 'failed'); assert.equal(f.privateSelects(), 0)
  }
})
