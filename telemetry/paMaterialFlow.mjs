// R8PlcWire.h: a complete v8 Snapshot in response to Read. The PLC sends
// self-contained reports so losing one cannot invalidate the following ones.
const SIZE = 16 + 3 + 80 + 25 + 84 + 4
const LINK_TIMEOUT_MS = 3500
const P1_OUTPUTS = Buffer.from([1, 2, 3, 4, 5, 0x21])

function validSnapshot(bytes) {
  if (bytes.length !== SIZE || bytes.readUInt32BE(0) !== 0xa55a0851 ||
      !bytes.readUInt32LE(4) || !bytes.readUInt32LE(8) || bytes[16] !== 0x41 ||
      bytes.readUInt16BE(SIZE - 2) !== 0x0d0a) return false
  const flags = bytes[18]
  // Allow MemoryError reports to surface a PLC storage fault. Never admit
  // action acknowledgements, delta reports or simulated sensor values.
  if ((flags & 0xc0) || !(flags & 4) || bytes[17] !== ((flags & 1) ? 0 : 3) ||
      !bytes.subarray(24, 30).equals(P1_OUTPUTS) || bytes[30] > 1 ||
      (bytes[31] & 0xc0) || (bytes[32] & ~bytes[31]) || (!bytes[30] && bytes[31]) ||
      bytes[99] !== 1 || bytes[124] !== 1) return false
  for (let offset = 33; offset < 99; offset += 11) {
    if (bytes[offset] > 11) return false
  }
  // R8LinkProtocol.h buswire::crc, little-endian on the wire.
  let crc = 0xffff
  for (const byte of bytes.subarray(0, SIZE - 4)) {
    crc ^= byte << 8
    for (let bit = 0; bit < 8; bit++) crc = ((crc << 1) ^ (crc & 0x8000 ? 0x1021 : 0)) & 0xffff
  }
  return crc === bytes.readUInt16LE(SIZE - 4)
}

export function createPaMaterialFlow(now = () => performance.now()) {
  let received = -Infinity, boot = 0, sequence = 0, frame = null
  const previousBoots = []

  async function ingest(req) {
    if (!/^application\/octet-stream(?:;|$)/i.test(req.headers['content-type'] || '')) return 415
    if (Number(req.headers['content-length']) > SIZE) return 413
    const started = now()
    if (started - received < 100) return 429
    const bytes = Buffer.alloc(SIZE)
    let offset = 0
    try {
      for await (const chunk of req.iterator({ destroyOnReturn: false })) {
        if (offset + chunk.length > SIZE) return 413
        offset += chunk.copy(bytes, offset)
      }
    } catch { return 400 }
    if (offset !== SIZE || !validSnapshot(bytes)) return 400
    if (now() - started >= LINK_TIMEOUT_MS || started < received) return 409
    const newBoot = bytes.readUInt32LE(8), next = bytes.readUInt32LE(4)
    if (newBoot === boot) {
      // Accept gaps and uint32 wrap. Old/duplicate frames must not refresh age.
      const delta = (next - sequence) >>> 0
      if (delta === 0 || delta >= 0x80000000) return 409
    } else if (boot) {
      if (previousBoots.includes(newBoot)) return 409
      previousBoots.push(boot)
      if (previousBoots.length > 32) previousBoots.shift()
    }
    boot = newBoot
    sequence = next
    received = started
    frame = bytes.toString('base64')
    return 204
  }

  function read() {
    const ageMs = boot ? Math.floor(now() - received) : null
    if (ageMs >= LINK_TIMEOUT_MS) frame = null
    return { online: frame !== null, ageMs, frame }
  }

  return { ingest, read }
}
