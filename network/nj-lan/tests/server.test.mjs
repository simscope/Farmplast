import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer as createTcpServer, connect, Socket } from 'node:net';
import { request } from 'node:http';
import { once } from 'node:events';
import { runInNewContext } from 'node:vm';
import { mkdtemp, readdir, readFile, stat, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createGateway, isNjLanConnection, allowedAuthority, createBoundedEventLogger, CONFIG, PAC } from '../server.mjs';

class Reader {
  constructor(socket) {
    this.socket = socket; this.buffer = Buffer.alloc(0); this.waiters = new Set(); this.closed = false;
    socket.on('data', value => { this.buffer = Buffer.concat([this.buffer, value]); this.wake(); });
    socket.on('error', error => { this.error = error; this.wake(); });
    socket.on('close', () => { this.closed = true; this.wake(); });
  }
  wake() { for (const callback of [...this.waiters]) callback(); }
  async wait() {
    if (this.error) throw this.error;
    if (this.closed) throw new Error('Test socket closed before expected data');
    await new Promise((resolve, reject) => {
      const done = () => { clearTimeout(deadline); this.waiters.delete(done); resolve(); };
      const deadline = setTimeout(() => { this.waiters.delete(done); reject(new Error('Test socket read timeout')); }, 2500);
      this.waiters.add(done);
    });
  }
  async header() {
    let at;
    while ((at = this.buffer.indexOf('\r\n\r\n')) < 0) await this.wait();
    const header = this.buffer.subarray(0, at + 4).toString('latin1');
    this.buffer = this.buffer.subarray(at + 4);
    return header;
  }
  async bytes(size) {
    while (this.buffer.length < size) await this.wait();
    const value = this.buffer.subarray(0, size);
    this.buffer = this.buffer.subarray(size);
    return value;
  }
}

async function fixture(t, options = {}) {
  const receivedTargets = [], events = [], upstreamSockets = new Set();
  const upstream = createTcpServer(socket => {
    upstreamSockets.add(socket);
    socket.on('error', () => {});
    socket.once('close', () => upstreamSockets.delete(socket));
    if (options.onUpstream) options.onUpstream(socket);
    else socket.pipe(socket);
  });
  upstream.listen(0, '127.0.0.1');
  await once(upstream, 'listening');
  const gateway = createGateway({
    allowConnection: options.allowConnection || (() => true),
    connectUpstream: options.connectUpstream || (target => {
      receivedTargets.push(target);
      return connect({ host: '127.0.0.1', port: upstream.address().port });
    }),
    limits: options.limits || {}, onEvent: value => events.push(value),
  });
  gateway.listen(0, '127.0.0.1');
  await once(gateway, 'listening');
  t.after(async () => {
    await gateway.closeGateway();
    for (const socket of upstreamSockets) socket.destroy();
    await new Promise(resolve => upstream.close(resolve));
  });
  return { gateway, upstream, receivedTargets, events };
}

async function tcp(gateway) {
  const socket = connect({ host: '127.0.0.1', port: gateway.address().port });
  const reader = new Reader(socket);
  await once(socket, 'connect');
  return reader;
}
async function tunnel(gateway, authority = CONFIG.authority, head = Buffer.alloc(0)) {
  const reader = await tcp(gateway);
  reader.socket.write(Buffer.concat([Buffer.from(`CONNECT ${authority} HTTP/1.1\r\nHost: ${authority}\r\n\r\n`), head]));
  const header = await reader.header();
  return { reader, header, status: Number(header.split(' ')[1]) };
}
function http(gateway, path, { method = 'GET', headers = {}, body } = {}) {
  return new Promise((resolve, reject) => {
    const req = request({ host: '127.0.0.1', port: gateway.address().port, path, method, headers, agent: false }, res => {
      const parts = [];
      res.on('data', value => parts.push(value));
      res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, text: Buffer.concat(parts).toString('utf8') }));
    });
    req.on('error', reject); req.end(body);
  });
}
async function eventually(predicate) {
  const until = Date.now() + 2000;
  while (!predicate()) {
    if (Date.now() > until) throw new Error('Test condition timed out');
    await new Promise(resolve => setTimeout(resolve, 10));
  }
}

test('production LAN admission requires both real IPv4 endpoints in the NJ subnet', () => {
  assert.equal(isNjLanConnection({ remoteAddress: '192.168.22.15', localAddress: '192.168.22.69' }), true);
  for (const [remoteAddress, localAddress] of [
    ['127.0.0.1', '192.168.22.69'], ['100.78.100.2', '192.168.22.69'],
    ['192.168.23.15', '192.168.22.69'], ['192.168.22.15', '100.78.100.2'],
    ['192.168.22.15', '127.0.0.1'], ['::1', '192.168.22.69'],
    ['::ffff:192.168.22.15', '192.168.22.69'], ['192.168.22.0', '192.168.22.69'],
    ['192.168.22.255', '192.168.22.69'], ['192.168.22.256', '192.168.22.69'],
  ]) assert.equal(isNjLanConnection({ remoteAddress, localAddress }), false, remoteAddress + '/' + localAddress);
});

test('CONNECT authority is exact except ASCII case', () => {
  assert.equal(allowedAuthority('MSI.TAIL4626FB.TS.NET:9447'), true);
  for (const value of ['msi.tail4626fb.ts.net', 'msi.tail4626fb.ts.net:443', 'msi.tail4626fb.ts.net:09447',
    'msi.tail4626fb.ts.net.:9447', 'msi.tail4626fb.ts.net.evil:9447', '100.96.132.122:9447',
    'user:password@msi.tail4626fb.ts.net:9447', 'https://msi.tail4626fb.ts.net:9447', ' msi.tail4626fb.ts.net:9447', undefined]) assert.equal(allowedAuthority(value), false, String(value));
});

test('PAC routes only the exact HTTPS origin through the one proxy without a DIRECT fallback', () => {
  const context = {}; runInNewContext(PAC, context);
  const find = context.FindProxyForURL;
  for (const url of ['https://msi.tail4626fb.ts.net:9447/', 'HTTPS://MSI.TAIL4626FB.TS.NET:9447/dashboard', 'https://msi.tail4626fb.ts.net:9447?x=1']) {
    assert.equal(find(url, 'MSI.TAIL4626FB.TS.NET'), 'PROXY 192.168.22.69:8878');
  }
  for (const [url, host] of [
    ['http://msi.tail4626fb.ts.net:9447/', 'msi.tail4626fb.ts.net'],
    ['https://msi.tail4626fb.ts.net/', 'msi.tail4626fb.ts.net'],
    ['https://msi.tail4626fb.ts.net:9444/', 'msi.tail4626fb.ts.net'],
    ['https://msi.tail4626fb.ts.net:9447.evil/', 'msi.tail4626fb.ts.net'],
    ['https://msi.tail4626fb.ts.net.evil:9447/', 'msi.tail4626fb.ts.net.evil'],
    ['https://example.com/', 'example.com'], ['https://100.96.132.122:9447/', '100.96.132.122'],
    ['https://msi.tail4626fb.ts.net:9447/', 'another-host.test'],
  ]) assert.equal(find(url, host), 'DIRECT', url);
  assert.doesNotMatch(PAC, /\b(?:let|const)\b|=>/);
});

test('real CONNECT preserves initial head and subsequent opaque binary TLS bytes; target is fixed without DNS', async t => {
  const f = await fixture(t);
  const head = Buffer.from([22, 3, 3, 0, 6, 255, 0, 128, 13, 10]);
  const connected = await tunnel(f.gateway, 'MSI.TAIL4626FB.TS.NET:9447', head);
  assert.equal(connected.status, 200);
  assert.deepEqual(await connected.reader.bytes(head.length), head);
  const bytes = Buffer.concat([Buffer.from('opaque Authorization: never-log-token\r\n'), Buffer.from([0, 255, 42])]);
  connected.reader.socket.write(bytes);
  assert.deepEqual(await connected.reader.bytes(bytes.length), bytes);
  assert.deepEqual(f.receivedTargets, [{ host: '100.96.132.122', port: 9447, family: 4 }]);
  assert.doesNotMatch(JSON.stringify(f.events), /never-log|Authorization|Bearer/);
  connected.reader.socket.destroy();
  await eventually(() => f.gateway.gatewayStats().tunnels === 0);
});

test('upstream ending flushes a full binary response instead of truncating queued bytes', async t => {
  const bytes = Buffer.alloc(256 * 1024, 253);
  const f = await fixture(t, { onUpstream: socket => socket.once('data', () => socket.end(bytes)) });
  const connected = await tunnel(f.gateway, CONFIG.authority, Buffer.from([22, 3, 3]));
  assert.equal(connected.status, 200);
  assert.deepEqual(await connected.reader.bytes(bytes.length), bytes);
  await eventually(() => connected.reader.closed);
  assert.equal(f.gateway.gatewayStats().tunnels, 0);
});

test('other CONNECT destinations and a real non-LAN client are denied without upstream creation', async t => {
  const f = await fixture(t);
  for (const authority of ['example.com:443', 'msi.tail4626fb.ts.net:9444', '100.96.132.122:9447', 'msi.tail4626fb.ts.net:9447?token=secret']) {
    const denied = await tunnel(f.gateway, authority);
    assert.equal(denied.status, 403);
  }
  assert.equal(f.receivedTargets.length, 0);
  const outside = await fixture(t, { allowConnection: isNjLanConnection });
  assert.equal((await http(outside.gateway, '/healthz')).status, 403);
  const denied = await tunnel(outside.gateway);
  assert.equal(denied.status, 403);
  assert.equal(outside.receivedTargets.length, 0);
});

test('PAC, HEAD health and Russian instructions contain no credential fields or proxy authentication', async t => {
  const f = await fixture(t);
  const pac = await http(f.gateway, '/farmplast.pac');
  assert.equal(pac.status, 200); assert.equal(pac.text, PAC);
  assert.match(pac.headers['content-type'], /^application\/x-ns-proxy-autoconfig/);
  assert.equal(pac.headers['cache-control'], 'no-store');
  const health = await http(f.gateway, '/healthz', { method: 'HEAD' });
  assert.equal(health.status, 200); assert.equal(health.text, '');
  const page = await http(f.gateway, '/');
  assert.equal(page.status, 200);
  assert.match(page.text, /Windows 10\/11/); assert.match(page.text, /iPhone\/iPad/); assert.match(page.text, /Android/);
  assert.match(page.text, /корпоративный PAC/); assert.match(page.text, /DHCP/);
  assert.doesNotMatch(page.text, /<form\b|<input\b|<textarea\b/i);
  assert.equal(page.headers['proxy-authenticate'], undefined);
});

test('absolute HTTP forwarding, other methods and unknown paths are not served or forwarded', async t => {
  const f = await fixture(t);
  const absolute = await http(f.gateway, 'http://example.com/private?token=never-log-url', { headers: { Authorization: 'Bearer never-log-header' } });
  assert.equal(absolute.status, 403);
  assert.equal((await http(f.gateway, '/farmplast.pac', { method: 'POST', body: 'password=never-log-body' })).status, 405);
  assert.equal((await http(f.gateway, '/unknown?password=never-log-query')).status, 404);
  assert.equal((await http(f.gateway, '//example.com/')).status, 403);
  assert.equal(f.receivedTargets.length, 0);
  assert.doesNotMatch(JSON.stringify(f.events), /never-log|password|Authorization|example.com/);
});

test('malformed HTTP and excessive headers return bounded errors without reflecting content', async t => {
  const f = await fixture(t, { limits: { maxHeaderSize: 1024 } });
  for (const [data, status] of [
    ['BAD REQUEST never-log-secret\r\n\r\n', 400],
    ['GET / HTTP/1.1\r\nHost: localhost\r\nX-Test: ' + 'x'.repeat(2048) + '\r\n\r\n', 431],
  ]) {
    const reader = await tcp(f.gateway); reader.socket.write(data);
    assert.match(await reader.header(), new RegExp('^HTTP/1.1 ' + status));
  }
  assert.doesNotMatch(JSON.stringify(f.events), /never-log|X-Test|REQUEST/);
});

test('global and per-IP tunnel limits include pending/established sockets and release capacity after close', async t => {
  for (const limits of [{ maxTunnels: 1, maxTunnelsPerIp: 8 }, { maxTunnels: 8, maxTunnelsPerIp: 1 }]) {
    const f = await fixture(t, { limits });
    const first = await tunnel(f.gateway); assert.equal(first.status, 200);
    const second = await tunnel(f.gateway); assert.equal(second.status, 503);
    assert.equal(f.gateway.gatewayStats().tunnels, 1);
    assert.equal(f.receivedTargets.length, 1);
    first.reader.socket.destroy(); await eventually(() => f.gateway.gatewayStats().tunnels === 0);
    const next = await tunnel(f.gateway); assert.equal(next.status, 200); next.reader.socket.destroy();
  }
});

test('per-IP raw connection limit rejects a slow-header second socket', async t => {
  const f = await fixture(t, { limits: { maxConnectionsPerIp: 1 } });
  const slow = await tcp(f.gateway);
  const blocked = await tunnel(f.gateway);
  assert.equal(blocked.status, 503);
  assert.equal(f.receivedTargets.length, 0);
  slow.socket.destroy();
});

test('upstream connection timeout is bounded, returns 504 and frees reserved tunnel capacity', async t => {
  let pending;
  const f = await fixture(t, { limits: { connectTimeoutMs: 40 }, connectUpstream: () => { pending = new Socket(); return pending; } });
  const result = await tunnel(f.gateway);
  assert.equal(result.status, 504);
  await eventually(() => f.gateway.gatewayStats().tunnels === 0);
  assert.equal(pending.destroyed, true);
});

test('pending upstream connections consume tunnel capacity before a CONNECT can succeed', async t => {
  let attempts = 0;
  const f = await fixture(t, { limits: { maxTunnels: 1, maxTunnelsPerIp: 1, connectTimeoutMs: 100 },
    connectUpstream: () => { attempts++; return new Socket(); } });
  const first = await tcp(f.gateway);
  first.socket.write(`CONNECT ${CONFIG.authority} HTTP/1.1\r\nHost: ${CONFIG.authority}\r\n\r\n`);
  await eventually(() => f.gateway.gatewayStats().tunnels === 1);
  const rejected = await tunnel(f.gateway);
  assert.equal(rejected.status, 503);
  assert.equal(attempts, 1);
  assert.match(await first.header(), /^HTTP\/1\.1 504/);
  await eventually(() => f.gateway.gatewayStats().tunnels === 0);
});

test('upstream exceptions are generic and cannot leak error messages or request headers', async t => {
  const f = await fixture(t, { connectUpstream: () => { throw new Error('secret-upstream-password'); } });
  const result = await tunnel(f.gateway);
  assert.equal(result.status, 502);
  assert.doesNotMatch(result.header, /secret|password/);
  assert.doesNotMatch(JSON.stringify(f.events), /secret|password|100\.96/);
  assert.equal(f.gateway.gatewayStats().tunnels, 0);
});

test('idle/lifetime bounds and shutdown destroy both ends without writing HTTP into an established tunnel', async t => {
  for (const limits of [{ tunnelIdleMs: 40 }, { tunnelIdleMs: 1000, maxTunnelMs: 40 }]) {
    const f = await fixture(t, { limits });
    const connected = await tunnel(f.gateway); assert.equal(connected.status, 200);
    await eventually(() => connected.reader.closed);
    assert.equal(connected.reader.buffer.length, 0);
    assert.equal(f.gateway.gatewayStats().tunnels, 0);
  }
  const f = await fixture(t);
  const connected = await tunnel(f.gateway); assert.equal(connected.status, 200);
  await f.gateway.closeGateway();
  await eventually(() => connected.reader.closed);
  assert.equal(f.gateway.gatewayStats().tunnels, 0);
});

test('event logs rotate within a fixed disk bound and discard caller-supplied sensitive fields', async t => {
  const folder = await mkdtemp(join(tmpdir(), 'farmplast-lan-log-'));
  t.after(() => rm(folder, { recursive: true, force: true }));
  const log = createBoundedEventLogger({ logFile: join(folder, 'gateway.log'), maxBytes: 160, backups: 2, maxEventsPerInterval: 100 });
  for (let index = 0; index < 40; index++) log({ event: 'connect-denied', url: 'never-log-url', token: 'never-log-token', at: 'never-log-time' });
  const files = await readdir(folder);
  assert.deepEqual(files.sort(), ['gateway.log', 'gateway.log.1', 'gateway.log.2']);
  for (const file of files) {
    assert.ok((await stat(join(folder, file))).size <= 160);
    const text = await readFile(join(folder, file), 'utf8');
    assert.doesNotMatch(text, /never-log|token|url/);
    for (const line of text.trim().split('\n')) assert.deepEqual(Object.keys(JSON.parse(line)).sort(), ['at', 'event']);
  }
});

test('event rate limit also bounds stdout fallback when the fixed log directory is unavailable', () => {
  const lines = [];
  let time = 100000;
  const log = createBoundedEventLogger({ logFile: join(tmpdir(), 'not-existing-farmplast-log-folder', 'gateway.log'),
    maxEventsPerInterval: 3, intervalMs: 1000, now: () => time, fallback: line => lines.push(line) });
  for (let index = 0; index < 100; index++) log({ event: 'client-denied', message: 'never-log-password' });
  assert.equal(lines.length, 3);
  time += 1000;
  log({ event: 'listening' });
  assert.equal(lines.length, 4);
  assert.doesNotMatch(lines.join(''), /never-log|password/);
});
