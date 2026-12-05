import { createServer } from 'node:http';
import { Agent, request as httpsRequest } from 'node:https';

export const PUBLIC_RELAY_CONFIG = Object.freeze({
  listenHost: '127.0.0.1', listenPort: 18850,
  upstreamHost: '100.96.132.122', upstreamPort: 9447,
  upstreamServerName: 'msi.tail4626fb.ts.net',
  upstreamOrigin: 'https://msi.tail4626fb.ts.net:9447',
  publicOrigin: 'https://farmplast.tail4626fb.ts.net',
});
export const PUBLIC_RELAY_LIMITS = Object.freeze({
  maxBodyBytes: 2 * 1024 * 1024, maxConnections: 128,
  upstreamTimeoutMs: 75000, headerTimeoutMs: 10000, maxHeaderSize: 16384,
});
const hopHeaders = new Set(['connection', 'proxy-connection', 'keep-alive', 'transfer-encoding',
  'te', 'trailer', 'upgrade', 'proxy-authenticate', 'proxy-authorization']);

function cleanHeaders(headers, request = false) {
  const excluded = new Set(hopHeaders);
  const connection = headers.connection;
  for (const token of (Array.isArray(connection) ? connection.join(',') : connection || '').split(',')) {
    if (token.trim()) excluded.add(token.trim().toLowerCase());
  }
  const output = Object.create(null);
  for (const [name, value] of Object.entries(headers)) {
    const lower = name.toLowerCase();
    if (excluded.has(lower) || value === undefined) continue;
    if (request && (lower === 'forwarded' || lower === 'x-real-ip' ||
      lower.startsWith('x-forwarded-') || lower.startsWith('tailscale-'))) continue;
    output[lower] = value;
  }
  return output;
}

function publicLocation(value) {
  if (typeof value !== 'string' || !/^(?:https?:|\/\/)/i.test(value)) return value;
  try {
    const url = new URL(value, PUBLIC_RELAY_CONFIG.publicOrigin);
    if (url.origin === PUBLIC_RELAY_CONFIG.upstreamOrigin && !url.username && !url.password) {
      return PUBLIC_RELAY_CONFIG.publicOrigin + url.pathname + url.search + url.hash;
    }
  } catch { /* Leave unrelated application redirect values unchanged. */ }
  return value;
}

function limitsFor(overrides) {
  const limits = { ...PUBLIC_RELAY_LIMITS, ...overrides };
  if (Object.keys(overrides || {}).some(key => !Object.hasOwn(PUBLIC_RELAY_LIMITS, key)) ||
    Object.values(limits).some(value => !Number.isSafeInteger(value) || value < 1) ||
    limits.maxBodyBytes > PUBLIC_RELAY_LIMITS.maxBodyBytes || limits.maxConnections > 128 ||
    limits.maxHeaderSize > 32768) throw new Error('Invalid public relay limits');
  return limits;
}

/** Request injection is for isolated tests; production destination and TLS identity are fixed. */
export function createPublicRelay({ requestUpstream = httpsRequest, limits: overrides, onEvent = () => {} } = {}) {
  const limits = limitsFor(overrides);
  const agent = new Agent({ keepAlive: true, maxSockets: limits.maxConnections, maxFreeSockets: 16 });
  const sockets = new Set(), active = new Set();
  let closing = false, shutdown;
  const log = event => { try { onEvent(Object.freeze({ at: new Date().toISOString(), event })); } catch { /* no request data in diagnostics */ } };
  function reject(req, res, status, message) {
    res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff', Connection: 'close' });
    res.end(JSON.stringify({ error: message }));
    req.resume();
  }

  const server = createServer({ maxHeaderSize: limits.maxHeaderSize, connectionsCheckingInterval: 1000 }, (req, res) => {
    if (closing) return reject(req, res, 503, 'Farmplast gateway stopping');
    if (!req.url?.startsWith('/') || req.url.startsWith('//') || /[\\#\u0000-\u0020\u007f]/.test(req.url)) {
      log('relay-request-rejected');
      return reject(req, res, 400, 'Invalid request target');
    }
    const contentLength = req.headers['content-length'];
    if (contentLength !== undefined && (!/^\d+$/.test(contentLength) || Number(contentLength) > limits.maxBodyBytes)) {
      log('relay-request-rejected');
      return reject(req, res, 413, 'Request too large');
    }
    if (active.size >= limits.maxConnections) {
      log('relay-request-rejected');
      return reject(req, res, 503, 'Farmplast gateway busy');
    }
    const headers = cleanHeaders(req.headers, true);
    headers.host = PUBLIC_RELAY_CONFIG.upstreamServerName + ':' + PUBLIC_RELAY_CONFIG.upstreamPort;
    headers['x-forwarded-host'] = new URL(PUBLIC_RELAY_CONFIG.publicOrigin).host;
    headers['x-forwarded-proto'] = 'https';
    // Only the local Funnel connection is trusted. Never trust a caller-supplied identity or IP.
    headers['x-forwarded-for'] = PUBLIC_RELAY_CONFIG.listenHost;
    const record = { upstream: null, response: null, cancel: null };
    active.add(record);
    let complete = false, bytes = 0;
    const deadline = setTimeout(() => fail(502, 'relay-upstream-timeout'), limits.upstreamTimeoutMs);
    deadline.unref();
    function finish() {
      if (complete) return;
      complete = true;
      clearTimeout(deadline);
      active.delete(record);
      req.resume();
    }
    function cancel() {
      if (complete) return;
      finish();
      record.response?.destroy();
      record.upstream?.destroy();
    }
    record.cancel = () => { cancel(); res.destroy(); };
    function fail(status = 502, event = 'relay-upstream-error') {
      if (complete) return;
      log(event);
      cancel();
      if (!res.headersSent) reject(req, res, status, status === 413 ? 'Request too large' : 'Farmplast upstream unavailable');
      else res.destroy();
    }
    req.once('aborted', cancel);
    req.once('error', () => fail());
    res.once('finish', () => {
      const unfinishedUpload = record.upstream && !record.upstream.writableFinished;
      finish();
      // A finished upstream socket may already have been reused by the agent.
      // Only abort an upload that the upstream answered before it completed.
      if (unfinishedUpload) record.upstream.destroy();
    });
    res.once('close', cancel);
    res.once('error', cancel);
    try {
      record.upstream = requestUpstream({ protocol: 'https:', hostname: PUBLIC_RELAY_CONFIG.upstreamHost,
        port: PUBLIC_RELAY_CONFIG.upstreamPort, family: 4, servername: PUBLIC_RELAY_CONFIG.upstreamServerName,
        rejectUnauthorized: true, method: req.method, path: req.url, headers, agent }, upstream => {
        if (complete) return upstream.destroy();
        record.response = upstream;
        const responseHeaders = cleanHeaders(upstream.headers);
        if (responseHeaders.location !== undefined) responseHeaders.location = publicLocation(responseHeaders.location);
        upstream.once('error', () => fail());
        upstream.once('aborted', () => fail());
        res.writeHead(upstream.statusCode || 502, responseHeaders);
        upstream.pipe(res);
      });
      record.upstream.once('error', () => fail());
      record.upstream.on('drain', () => { if (!complete) req.resume(); });
      req.on('data', chunk => {
        if (complete) return;
        bytes += chunk.length;
        if (bytes > limits.maxBodyBytes) return fail(413, 'relay-request-rejected');
        if (!record.upstream.write(chunk)) req.pause();
      });
      req.once('end', () => { if (!complete) record.upstream.end(); });
    } catch { fail(); }
  });
  server.headersTimeout = limits.headerTimeoutMs;
  server.requestTimeout = limits.upstreamTimeoutMs;
  server.keepAliveTimeout = 5000;
  server.maxConnections = limits.maxConnections;
  server.maxRequestsPerSocket = 100;
  server.on('connection', socket => {
    sockets.add(socket);
    socket.on('error', () => {});
    socket.once('close', () => sockets.delete(socket));
  });
  const unsupported = socket => {
    socket.on('error', () => {});
    socket.end('HTTP/1.1 405 Method Not Allowed\r\nConnection: close\r\nContent-Length: 0\r\n\r\n');
    const deadline = setTimeout(() => socket.destroy(), 1000).unref();
    socket.once('close', () => clearTimeout(deadline));
  };
  server.on('connect', (_req, socket) => unsupported(socket));
  server.on('upgrade', (_req, socket) => unsupported(socket));
  server.on('clientError', (_error, socket) => {
    if (socket.writable) socket.end('HTTP/1.1 400 Bad Request\r\nConnection: close\r\nContent-Length: 0\r\n\r\n');
    else socket.destroy();
    const deadline = setTimeout(() => socket.destroy(), 1000).unref();
    socket.once('close', () => clearTimeout(deadline));
  });
  server.relayStats = () => ({ connections: sockets.size, activeRequests: active.size });
  server.closeRelay = () => shutdown ||= (async () => {
    closing = true;
    for (const record of [...active]) record.cancel();
    for (const socket of sockets) socket.destroy();
    agent.destroy();
    if (server.listening) await new Promise(resolve => server.close(resolve));
  })();
  return server;
}
