import test from 'node:test';
import assert from 'node:assert/strict';
import { Agent, createServer, request } from 'node:http';
import { once } from 'node:events';
import { gzipSync } from 'node:zlib';
import { createPublicRelay, PUBLIC_RELAY_CONFIG, PUBLIC_RELAY_LIMITS } from '../public-relay.mjs';

async function fixture(t, { handler = (_req, res) => res.end('ok'), limits, requestUpstream, upstreamAgent } = {}) {
  const calls = [], events = [], upstreamRequests = [];
  const upstream = createServer((req, res) => {
    upstreamRequests.push(req);
    req.on('error', () => {});
    handler(req, res);
  });
  upstream.listen(0, '127.0.0.1');
  await once(upstream, 'listening');
  const relay = createPublicRelay({ limits, onEvent: event => events.push(event),
    requestUpstream: requestUpstream || ((options, callback) => {
      calls.push(options);
      return request({ hostname: '127.0.0.1', port: upstream.address().port, method: options.method,
        path: options.path, headers: options.headers, agent: upstreamAgent || false }, callback);
    }),
  });
  relay.listen(0, '127.0.0.1');
  await once(relay, 'listening');
  t.after(async () => {
    await relay.closeRelay();
    upstreamAgent?.destroy();
    upstream.closeAllConnections();
    await new Promise(resolve => upstream.close(resolve));
  });
  return { relay, upstream, calls, events, upstreamRequests };
}

function send(relay, path = '/', { method = 'GET', headers = {}, body, chunks, onData } = {}) {
  return new Promise((resolve, reject) => {
    const req = request({ host: '127.0.0.1', port: relay.address().port, path, method, headers, agent: false }, res => {
      const parts = [];
      res.on('data', chunk => { parts.push(chunk); onData?.(chunk); });
      res.on('error', reject);
      res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body: Buffer.concat(parts),
        text: Buffer.concat(parts).toString('utf8') }));
    });
    req.on('error', reject);
    if (chunks) { for (const chunk of chunks) req.write(chunk); req.end(); }
    else req.end(body);
  });
}
async function eventually(predicate) {
  const until = Date.now() + 2000;
  while (!predicate()) {
    if (Date.now() > until) throw new Error('Test condition timed out');
    await new Promise(resolve => setTimeout(resolve, 5));
  }
}

test('production relay binds loopback and always targets MSI IP with verified named HTTPS', async t => {
  assert.equal(PUBLIC_RELAY_CONFIG.listenHost, '127.0.0.1');
  assert.equal(PUBLIC_RELAY_CONFIG.listenPort, 18850);
  assert.equal(PUBLIC_RELAY_LIMITS.maxBodyBytes, 2097152);
  assert.equal(PUBLIC_RELAY_LIMITS.maxConnections, 128);
  assert.equal(PUBLIC_RELAY_LIMITS.upstreamTimeoutMs, 75000);
  const f = await fixture(t);
  assert.equal((await send(f.relay)).status, 200);
  const options = f.calls[0];
  assert.equal(options.protocol, 'https:');
  assert.equal(options.hostname, '100.96.132.122');
  assert.equal(options.port, 9447);
  assert.equal(options.family, 4);
  assert.equal(options.servername, 'msi.tail4626fb.ts.net');
  assert.equal(options.rejectUnauthorized, true);
  assert.equal(options.ca, undefined);
  assert.equal(options.headers.host, 'msi.tail4626fb.ts.net:9447');
});

test('method, exact escaped path/query, body, authorization and application headers are preserved', async t => {
  let received;
  const f = await fixture(t, { handler(req, res) {
    const parts = [];
    req.on('data', chunk => parts.push(chunk));
    req.on('end', () => { received = { method: req.method, url: req.url, headers: req.headers, body: Buffer.concat(parts) }; res.end('saved'); });
  } });
  const body = Buffer.from('{"synthetic":"binary \u0000 payroll is not changed"}');
  const path = '/api/example?route=a%2Fb&day=2026-12-04&empty=';
  const r = await send(f.relay, path, { method: 'POST', body, headers: {
    Authorization: 'Bearer synthetic-test-token', 'Content-Type': 'application/json', 'X-Device': 'test-device',
    Cookie: 'synthetic=test', Accept: 'application/json',
  } });
  assert.equal(r.status, 200);
  assert.equal(received.method, 'POST'); assert.equal(received.url, path);
  assert.deepEqual(received.body, body);
  assert.equal(received.headers.authorization, 'Bearer synthetic-test-token');
  assert.equal(received.headers['content-type'], 'application/json');
  assert.equal(received.headers['x-device'], 'test-device');
  assert.equal(received.headers.cookie, 'synthetic=test');
  assert.doesNotMatch(JSON.stringify(f.events), /synthetic|payroll|Bearer|route/);
});

test('spoofed identity, forwarded and hop-by-hop headers are stripped and trustworthy routing headers replaced', async t => {
  let received;
  const f = await fixture(t, { handler(req, res) { received = req.headers; res.end(); } });
  await send(f.relay, '/', { headers: {
    Host: 'evil.example', Connection: 'close, X-Secret-Hop', 'X-Secret-Hop': 'do-not-forward',
    'Proxy-Authorization': 'Basic test-secret', 'Proxy-Connection': 'keep-alive',
    Forwarded: 'for=evil', 'X-Forwarded-For': '198.51.100.9', 'X-Forwarded-Host': 'evil.example',
    'X-Forwarded-Proto': 'http', 'X-Forwarded-Port': '80', 'X-Real-IP': '198.51.100.8',
    'Tailscale-User-Login': 'pretend-admin@example.test', 'Tailscale-App-Capabilities': 'pretend-admin',
  } });
  for (const name of ['x-secret-hop', 'proxy-authorization', 'proxy-connection', 'forwarded',
    'x-forwarded-port', 'x-real-ip', 'tailscale-user-login', 'tailscale-app-capabilities']) assert.equal(received[name], undefined, name);
  assert.equal(received.host, 'msi.tail4626fb.ts.net:9447');
  assert.equal(received['x-forwarded-host'], 'farmplast.tail4626fb.ts.net');
  assert.equal(received['x-forwarded-proto'], 'https');
  assert.equal(received['x-forwarded-for'], '127.0.0.1');
});

test('compressed PDF bytes stream unchanged, preserving content encoding, length, cookies and status', async t => {
  const content = gzipSync(Buffer.from('%PDF-1.7\nsynthetic test file\n'.repeat(4096)));
  let release;
  const mayFinish = new Promise(resolve => { release = resolve; });
  const split = Math.ceil(content.length / 2);
  const f = await fixture(t, { handler(_req, res) {
    res.writeHead(206, { 'Content-Type': 'application/pdf', 'Content-Encoding': 'gzip',
      'Content-Length': content.length, 'Set-Cookie': ['one=test; Secure', 'two=test; Secure'],
      Connection: 'close, X-Remove-Me', 'X-Remove-Me': 'never-forward', 'Proxy-Authenticate': 'Basic realm=test' });
    res.write(content.subarray(0, split));
    mayFinish.then(() => res.end(content.subarray(split)));
  } });
  let firstChunk = false;
  const pending = send(f.relay, '/synthetic.pdf', { onData() { firstChunk = true; release(); } });
  const r = await pending;
  assert.equal(firstChunk, true);
  assert.equal(r.status, 206); assert.deepEqual(r.body, content);
  assert.equal(r.headers['content-type'], 'application/pdf'); assert.equal(r.headers['content-encoding'], 'gzip');
  assert.equal(Number(r.headers['content-length']), content.length);
  assert.deepEqual(r.headers['set-cookie'], ['one=test; Secure', 'two=test; Secure']);
  assert.equal(r.headers['x-remove-me'], undefined); assert.equal(r.headers['proxy-authenticate'], undefined);
});

test('only redirects to exact private MSI web origin are changed to public Farmplast origin', async t => {
  const cases = [
    ['https://msi.tail4626fb.ts.net:9447/login?a=1#part', 'https://farmplast.tail4626fb.ts.net/login?a=1#part'],
    ['//msi.tail4626fb.ts.net:9447/login', 'https://farmplast.tail4626fb.ts.net/login'],
    ['/login?a=1', '/login?a=1'],
    ['https://msi.tail4626fb.ts.net:9444/private', 'https://msi.tail4626fb.ts.net:9444/private'],
    ['https://sacs.example.test/login', 'https://sacs.example.test/login'],
  ];
  let location;
  const f = await fixture(t, { handler(_req, res) { res.writeHead(302, { Location: location }); res.end(); } });
  for (const [input, expected] of cases) { location = input; assert.equal((await send(f.relay)).headers.location, expected); }
});

test('absolute URLs, authority targets and malformed targets never create an upstream request', async t => {
  const f = await fixture(t);
  for (const path of ['https://evil.example/secret', '//evil.example/secret', '/bad\\path', '/bad#fragment']) {
    assert.equal((await send(f.relay, path)).status, 400);
  }
  assert.equal(f.calls.length, 0);
});

test('known-length oversized requests are refused before upstream creation', async t => {
  const f = await fixture(t, { limits: { maxBodyBytes: 128 } });
  const r = await send(f.relay, '/', { method: 'POST', body: Buffer.alloc(129), headers: { 'Content-Length': '129' } });
  assert.equal(r.status, 413); assert.equal(f.calls.length, 0);
});

test('chunked oversized requests abort upstream and release active capacity', async t => {
  const f = await fixture(t, { limits: { maxBodyBytes: 128 }, handler(req, res) { req.on('end', () => res.end('unexpected')); } });
  const r = await send(f.relay, '/', { method: 'POST', chunks: [Buffer.alloc(64), Buffer.alloc(65)] });
  assert.equal(r.status, 413);
  await eventually(() => f.relay.relayStats().activeRequests === 0);
  assert.equal(f.calls.length, 1);
});

test('upstream failures and absolute timeout produce generic 502 without leaking sensitive diagnostics', async t => {
  const failure = await fixture(t, { requestUpstream() { throw new Error('secret-upstream-password'); } });
  const failed = await send(failure.relay, '/?secret-query', { headers: { Authorization: 'Bearer secret-token' } });
  assert.equal(failed.status, 502); assert.doesNotMatch(failed.text, /password|token|query/);
  assert.doesNotMatch(JSON.stringify(failure.events), /secret|password|token|query/);
  const timeout = await fixture(t, { limits: { upstreamTimeoutMs: 40 }, handler() {} });
  const r = await send(timeout.relay);
  assert.equal(r.status, 502);
  assert.equal(timeout.relay.relayStats().activeRequests, 0);
  assert.equal(timeout.events[0].event, 'relay-upstream-timeout');
});

test('client abort closes its upstream and graceful relay shutdown leaves no active sockets', async t => {
  const f = await fixture(t, { handler() {} });
  const req = request({ hostname: '127.0.0.1', port: f.relay.address().port, path: '/', agent: false });
  req.on('error', () => {}); req.end();
  await eventually(() => f.upstreamRequests.length === 1);
  req.destroy();
  await eventually(() => f.relay.relayStats().activeRequests === 0);
  await f.relay.closeRelay();
  await eventually(() => f.relay.relayStats().connections === 0);
  assert.equal(f.relay.listening, false);
});

test('normal downstream close leaves a completed upstream keep-alive socket reusable', async t => {
  const upstreamAgent = new Agent({ keepAlive: true, maxSockets: 1 });
  const f = await fixture(t, { upstreamAgent });
  let connections = 0;
  f.upstream.on('connection', () => { connections++; });
  assert.equal((await send(f.relay, '/one')).text, 'ok');
  assert.equal((await send(f.relay, '/two')).text, 'ok');
  assert.equal(connections, 1);
  assert.equal(f.relay.relayStats().activeRequests, 0);
});
