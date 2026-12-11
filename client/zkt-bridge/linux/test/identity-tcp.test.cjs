'use strict'

const test = require('node:test')
const assert = require('node:assert/strict')
const { EventEmitter } = require('node:events')
const ZKLib = require('node-zklib')
const { COMMANDS } = require('node-zklib/constants')
const { prepareIdentityTransport, readUserCount, readCompleteInventory } = require('../identity-operation.cjs')

function frame(command, session, reply, payload = Buffer.alloc(0)) {
  const value = Buffer.alloc(16 + payload.length)
  Buffer.from([0x50, 0x50, 0x82, 0x7d]).copy(value)
  value.writeUInt32LE(value.length - 8, 4)
  value.writeUInt16LE(command, 8); value.writeUInt16LE(session, 12); value.writeUInt16LE(reply, 14)
  payload.copy(value, 16)
  return value
}
class Socket extends EventEmitter {
  constructor() { super(); this.writes = []; this.destroyed = false }
  write(message, callback) { this.writes.push(Buffer.from(message)); callback?.(); this.respond?.(message) }
  destroy() { this.destroyed = true; this.emit('close') }
}
function fixture() {
  const socket = new Socket()
  const zk = { connectionType: 'tcp', zklibTcp: { socket, timeout: 20, writeMessage() { assert.fail('Original one-chunk reader must not execute') } } }
  prepareIdentityTransport(zk)
  return { zk, tcp: zk.zklibTcp, socket }
}

test('split TCP responses wait for the complete matching frame and clean every request listener', async () => {
  const f = fixture(), request = frame(50, 77, 9), response = frame(COMMANDS.CMD_ACK_OK, 77, 9, Buffer.alloc(112))
  const pending = f.tcp.writeMessage(request)
  let done = false; pending.then(() => { done = true })
  for (const part of [response.subarray(0, 3), response.subarray(3, 8), response.subarray(8, 15)]) f.socket.emit('data', part)
  await Promise.resolve(); assert.equal(done, false)
  f.socket.emit('data', response.subarray(15))
  assert.deepEqual(await pending, response)
  for (const event of ['data', 'error', 'close']) assert.equal(f.socket.listenerCount(event), 0)
  assert.equal(f.socket.destroyed, false)
})

test('stale coalesced replies or another session cannot acknowledge a current command', async () => {
  const f = fixture(), request = frame(COMMANDS.CMD_USER_WRQ, 77, 9)
  const current = frame(COMMANDS.CMD_ACK_OK, 77, 9)
  const pending = f.tcp.writeMessage(request)
  f.socket.emit('data', Buffer.concat([frame(COMMANDS.CMD_ACK_OK, 77, 8), frame(COMMANDS.CMD_ACK_OK, 78, 9),
    frame(COMMANDS.CMD_REG_EVENT, 77, 9), current]))
  assert.deepEqual(await pending, current)
  assert.equal(f.socket.writes.length, 1)
})

test('a matching ACK followed by a partial stale frame survives the request boundary and idle TCP fragments', async () => {
  const f = fixture(), firstAck = frame(COMMANDS.CMD_ACK_OK, 77, 10), stale = frame(COMMANDS.CMD_ACK_OK, 77, 9)
  const first = f.tcp.writeMessage(frame(50, 77, 10))
  f.socket.emit('data', Buffer.concat([firstAck, stale.subarray(0, 10)]))
  assert.deepEqual(await first, firstAck)
  const secondAck = frame(COMMANDS.CMD_ACK_OK, 77, 11)
  const second = f.tcp.writeMessage(frame(50, 77, 11))
  f.socket.emit('data', Buffer.concat([stale.subarray(10), secondAck]))
  assert.deepEqual(await second, secondAck)
  assert.equal(f.socket.destroyed, false)
  // An idle prefix is also kept while there is no command data listener.
  f.socket.emit('data', stale.subarray(0, 5))
  const thirdAck = frame(COMMANDS.CMD_ACK_OK, 77, 12)
  const third = f.tcp.writeMessage(frame(50, 77, 12))
  f.socket.emit('data', Buffer.concat([stale.subarray(5), thirdAck]))
  assert.deepEqual(await third, thirdAck)
  assert.equal(f.socket.destroyed, false)
})

test('matching error ACK is returned for strict rejection; another request cannot run concurrently', async () => {
  const f = fixture(), request = frame(8, 77, 9), denied = frame(COMMANDS.CMD_ACK_ERROR, 77, 9)
  const first = f.tcp.writeMessage(request)
  await assert.rejects(f.tcp.writeMessage(frame(8, 77, 10)), /Concurrent/)
  f.socket.emit('data', denied)
  assert.deepEqual(await first, denied)
  assert.equal(f.socket.writes.length, 1)
})

test('invalid signatures, huge frames, excessive stale replies and deadlines poison the socket with bounded cleanup', async () => {
  for (const kind of ['signature', 'size', 'buffer', 'stale', 'deadline']) {
    const f = fixture(), pending = f.tcp.writeMessage(frame(50, 77, 9))
    if (kind === 'signature') f.socket.emit('data', Buffer.alloc(8))
    if (kind === 'size') { const header = frame(2000, 77, 9); header.writeUInt32LE(2 ** 24, 4); f.socket.emit('data', header) }
    if (kind === 'buffer') f.socket.emit('data', Buffer.alloc(1024 * 1024 + 1))
    if (kind === 'stale') f.socket.emit('data', Buffer.concat(Array.from({ length: 33 }, () => frame(2000, 77, 8))))
    await assert.rejects(pending)
    assert.equal(f.socket.destroyed, true)
    for (const event of ['data', 'error', 'close']) assert.equal(f.socket.listenerCount(event), 0)
    await assert.rejects(f.tcp.writeMessage(frame(50, 77, 10)), /reconnection/)
    assert.equal(f.socket.writes.length, 1)
  }
})

test('real pinned SDK wire IDs survive a legacy inventory read followed by strict inventory and stale free-data ACKs', async () => {
  const zk = new ZKLib('127.0.0.1', 4370, 30, 4000)
  const socket = new Socket()
  zk.connectionType = 'tcp'; zk.zklibTcp.socket = socket
  zk.zklibTcp.sessionId = 77; zk.zklibTcp.replyId = 1
  const record = Buffer.alloc(72); record.writeUInt16LE(1); record.write('Fixture Person', 11); record.write('110', 48)
  const data = Buffer.alloc(76); data.writeUInt32LE(72); record.copy(data, 4)
  let stale = null
  zk.zklibTcp.readWithBuffer = async () => {
    zk.zklibTcp.replyId++
    stale = frame(COMMANDS.CMD_ACK_OK, 77, zk.zklibTcp.replyId + 1)
    return { data }
  }
  socket.respond = message => {
    const command = message.readUInt16LE(8), session = message.readUInt16LE(12), reply = message.readUInt16LE(14)
    const payload = command === COMMANDS.CMD_GET_FREE_SIZES ? Buffer.alloc(112) : Buffer.alloc(0)
    if (payload.length) payload.writeUInt32LE(1, 16)
    const response = frame(COMMANDS.CMD_ACK_OK, session, reply, payload)
    const responseData = stale ? Buffer.concat([stale, response]) : response
    stale = null
    queueMicrotask(() => socket.emit('data', responseData))
  }
  prepareIdentityTransport(zk)
  assert.equal((await zk.getUsers()).data.length, 1, 'Exercise the actual legacy verifyDevice inventory API first')
  const inventory = await readCompleteInventory(zk)
  assert.equal(inventory.length, 1); assert.equal(inventory[0].id, '110')
  assert.equal(await readUserCount(zk), 1)
  assert.equal(socket.destroyed, false)
  assert.equal(socket.listenerCount('data'), 0)
})

test('a current short ACK can never masquerade as a count, even after correct framing', async () => {
  const zk = new ZKLib('127.0.0.1', 4370, 30, 4000), socket = new Socket()
  zk.connectionType = 'tcp'; zk.zklibTcp.socket = socket; zk.zklibTcp.sessionId = 77
  socket.respond = message => queueMicrotask(() => socket.emit('data', frame(COMMANDS.CMD_ACK_OK,
    message.readUInt16LE(12), message.readUInt16LE(14))))
  await assert.rejects(readUserCount(zk), /incomplete/)
})

test('the real pinned legacy inventory parser receives complete split frames through the connection-scoped assembler', async () => {
  const zk = new ZKLib('127.0.0.1', 4370, 1500, 4000), socket = new Socket()
  zk.connectionType = 'tcp'; zk.zklibTcp.socket = socket; zk.zklibTcp.sessionId = 77
  const record = Buffer.alloc(72); record.writeUInt16LE(1); record.write('Fixture Person', 11); record.write('110', 48)
  const inventory = Buffer.alloc(76); inventory.writeUInt32LE(72); record.copy(inventory, 4)
  socket.respond = message => {
    const command = message.readUInt16LE(8), session = message.readUInt16LE(12), reply = message.readUInt16LE(14)
    const response = command === COMMANDS.CMD_DATA_WRRQ ? frame(COMMANDS.CMD_DATA, session, reply, inventory)
      : frame(COMMANDS.CMD_ACK_OK, session, reply)
    queueMicrotask(() => {
      socket.emit('data', response.subarray(0, 3))
      socket.emit('data', response.subarray(3, 13))
      socket.emit('data', response.subarray(13))
    })
  }
  prepareIdentityTransport(zk)
  assert.equal((await zk.getUsers()).data[0].userId, '110')
  assert.equal(socket.destroyed, false)
})
