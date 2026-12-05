import { createServer } from 'node:http';
import { connect, isIP } from 'node:net';
import { appendFileSync, lstatSync, renameSync, unlinkSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createPublicRelay, PUBLIC_RELAY_CONFIG } from './public-relay.mjs';

export const CONFIG = Object.freeze({
  listenHost: '0.0.0.0', listenPort: 8878, lanHost: '192.168.22.69',
  authority: 'msi.tail4626fb.ts.net:9447', upstreamHost: '100.96.132.122', upstreamPort: 9447,
});
export const DEFAULT_LIMITS = Object.freeze({
  maxHeaderSize: 8192, headerTimeoutMs: 10000, connectTimeoutMs: 10000,
  tunnelIdleMs: 120000, maxTunnelMs: 3600000,
  maxConnections: 128, maxConnectionsPerIp: 16, maxTunnels: 32, maxTunnelsPerIp: 8,
});
const PAC_URL = `http://${CONFIG.lanHost}:${CONFIG.listenPort}/farmplast.pac`;
const APP_URL = `https://${CONFIG.authority}/`;
export const PAC = `function FindProxyForURL(url, host) {
  if (typeof url === "string" && typeof host === "string" &&
      host.toLowerCase() === "msi.tail4626fb.ts.net" &&
      /^https:\\/\\/msi\\.tail4626fb\\.ts\\.net:9447(?:[\\/?#]|$)/i.test(url)) {
    return "PROXY 192.168.22.69:8878";
  }
  return "DIRECT";
}
`;
const LANDING = `<!doctype html><html lang="ru"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Farmplast — доступ в NJ</title>
<style>body{font:17px/1.55 system-ui,sans-serif;max-width:820px;margin:36px auto;padding:0 20px;color:#172b24;background:#f5f8f5}h1{line-height:1.2}code{overflow-wrap:anywhere;background:#e5eee8;padding:3px 6px;border-radius:4px}section{background:white;padding:18px 22px;margin:18px 0;border-radius:12px}a{color:#13643d}li{margin:8px 0}</style>
<h1>Farmplast в локальной сети NJ</h1><p>Чтобы открыть Farmplast без Tailscale на этом устройстве, один раз настройте автоматический прокси для сети Wi-Fi NJ. Открытие этой страницы само по себе настройки не меняет.</p>
<section><h2>1. Адрес сценария настройки</h2><p><code>${PAC_URL}</code></p><p>Вставьте этот адрес в поле URL автоматической настройки прокси (PAC). Сценарий направляет через шлюз только Farmplast по адресу ниже. Остальные сайты открываются напрямую.</p><p>Если уже указан корпоративный PAC или прокси, не заменяйте его самостоятельно: сохраните прежние настройки и согласуйте объединение сценариев с администратором.</p></section>
<section><h2>2. Настройка устройства</h2><ul>
<li><strong>Windows 10/11:</strong> Параметры → Сеть и Интернет → Прокси → Использовать сценарий настройки. Включите настройку, вставьте URL сценария и сохраните. Chrome и Edge используют системные настройки; Firefox должен использовать системный прокси.</li>
<li><strong>iPhone/iPad:</strong> Настройки → Wi-Fi → ⓘ рядом с сетью NJ → Настройка прокси → Авто. Вставьте URL сценария и сохраните.</li>
<li><strong>Android:</strong> Настройки → Wi-Fi/Интернет → текущая сеть NJ → Изменить/Дополнительно → Прокси → Автоматическая настройка/PAC. Вставьте URL сценария и сохраните. Названия пунктов зависят от версии; если PAC не поддерживается, этот способ на устройстве недоступен.</li>
</ul></section>
<section><h2>3. Откройте Farmplast</h2><p><a href="${APP_URL}" rel="noreferrer">${APP_URL}</a></p><p>Используйте обычную учётную запись Farmplast. Шлюз не расшифровывает HTTPS и не содержит формы входа.</p></section>
<p>Шлюз доступен только из сети <code>192.168.22.0/24</code>. Компьютер NJ должен быть включён и подключён к Tailscale. Его текущий адрес <code>${CONFIG.lanHost}</code> получен по DHCP: при изменении адреса потребуется обновить URL PAC и адрес прокси. Для отключения верните настройку прокси в прежнее состояние.</p></html>`;

function njAddress(address) {
  if (typeof address !== 'string' || isIP(address) !== 4) return false;
  const parts = address.split('.').map(Number);
  return parts[0] === 192 && parts[1] === 168 && parts[2] === 22 && parts[3] > 0 && parts[3] < 255;
}
export function isNjLanConnection(socket) { return njAddress(socket.remoteAddress) && njAddress(socket.localAddress); }
export function allowedAuthority(authority) { return typeof authority === 'string' && authority.toLowerCase() === CONFIG.authority; }

const logEvents = new Set(['http-forward-denied', 'client-denied', 'connection-limit', 'tunnel-closed',
  'tunnel-opened', 'connect-denied', 'tunnel-limit', 'bad-request', 'client-error', 'upstream-error',
  'upstream-timeout', 'tunnel-timeout', 'tunnel-lifetime', 'stopping', 'stopped', 'startup-failed', 'listening',
  'relay-request-rejected', 'relay-upstream-error', 'relay-upstream-timeout']);
/** CLI uses one fixed file. Injectable paths/clock support isolated bounded-log tests. */
export function createBoundedEventLogger({ logFile, maxBytes = 1048576, backups = 2,
  maxEventsPerInterval = 60, intervalMs = 60000, now = Date.now, fallback = () => {} } = {}) {
  if (typeof logFile !== 'string' || ![maxBytes, backups, maxEventsPerInterval, intervalMs].every(Number.isSafeInteger) ||
      maxBytes < 128 || backups < 0 || backups > 5 || maxEventsPerInterval < 1 || intervalMs < 1) throw new Error('Invalid log bounds');
  const path = resolve(logFile);
  let windowStart = now(), count = 0;
  const size = file => {
    try {
      const info = lstatSync(file);
      if (!info.isFile() || info.isSymbolicLink()) throw new Error('Invalid log file');
      return info.size;
    } catch (error) { if (error.code === 'ENOENT') return null; throw error; }
  };
  return entry => {
    const time = now();
    if (time < windowStart || time - windowStart >= intervalMs) { windowStart = time; count = 0; }
    if (count >= maxEventsPerInterval) return;
    count++;
    // Only a known event code is retained; callers cannot add arbitrary strings or request data.
    const line = JSON.stringify({ at: new Date(time).toISOString(), event: logEvents.has(entry?.event) ? entry.event : 'diagnostic' }) + '\n';
    try {
      if ((size(path) || 0) + Buffer.byteLength(line) > maxBytes) {
        // Every rotated path is the same fixed file plus a numeric suffix, never an input-derived target.
        for (let index = 1; index <= backups; index++) size(path + '.' + index);
        if (backups) {
          if (size(path + '.' + backups) !== null) unlinkSync(path + '.' + backups);
          for (let index = backups - 1; index >= 1; index--) if (size(path + '.' + index) !== null) renameSync(path + '.' + index, path + '.' + (index + 1));
          if (size(path) !== null) renameSync(path, path + '.1');
        } else if (size(path) !== null) unlinkSync(path);
      }
      appendFileSync(path, line, { encoding: 'utf8', flag: 'a' });
    } catch { try { fallback(line); } catch { /* logging failure cannot change network behavior */ } }
  };
}

function validatedLimits(overrides) {
  const limits = { ...DEFAULT_LIMITS, ...overrides };
  if (Object.keys(overrides || {}).some(key => !Object.hasOwn(DEFAULT_LIMITS, key)) ||
      Object.values(limits).some(value => !Number.isSafeInteger(value) || value <= 0) ||
      limits.maxHeaderSize > 32768 || limits.maxConnections > 4096 || limits.maxTunnels > 1024) throw new Error('Invalid gateway limits');
  return limits;
}

function socketStatus(socket, status, label) {
  if (socket.destroyed || !socket.writable || socket.writableEnded) return;
  socket.end(`HTTP/1.1 ${status} ${label}\r\nConnection: close\r\nContent-Length: 0\r\n\r\n`);
  const deadline = setTimeout(() => socket.destroy(), 1000).unref();
  socket.once('close', () => clearTimeout(deadline));
}

function reply(req, res, status, body, contentType = 'application/json; charset=utf-8') {
  res.writeHead(status, {
    'Content-Type': contentType, 'Content-Length': Buffer.byteLength(body), 'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'no-referrer',
    'Content-Security-Policy': "default-src 'none'; style-src 'unsafe-inline'; form-action 'none'; base-uri 'none'; frame-ancestors 'none'",
  });
  res.end(req.method === 'HEAD' ? undefined : body);
}

/** Injection points are for isolated tests; the CLI below always uses the fixed LAN/upstream configuration. */
export function createGateway({ allowConnection = isNjLanConnection,
  connectUpstream = options => connect(options), limits: overrides = {}, onEvent = () => {} } = {}) {
  const limits = validatedLimits(overrides);
  const clients = new Set(), tunnels = new Set(), contexts = new WeakMap(), clientTunnels = new WeakMap();
  const connectionsPerIp = new Map(), tunnelsPerIp = new Map();
  let closing = false, shutdown;
  const log = event => { try { onEvent(Object.freeze({ at: new Date().toISOString(), event })); } catch { /* diagnostics cannot change proxy behavior */ } };
  const increase = (map, key) => map.set(key, (map.get(key) || 0) + 1);
  const decrease = (map, key) => { const count = (map.get(key) || 0) - 1; if (count > 0) map.set(key, count); else map.delete(key); };
  const server = createServer({ maxHeaderSize: limits.maxHeaderSize, connectionsCheckingInterval: Math.min(limits.headerTimeoutMs, 1000) }, (req, res) => {
    if (!contexts.get(req.socket)?.allowed) return;
    if (closing) return reply(req, res, 503, '{"error":"Gateway stopping"}');
    if (!req.url?.startsWith('/') || req.url.startsWith('//')) {
      log('http-forward-denied');
      return reply(req, res, 403, '{"error":"Forwarding denied"}');
    }
    if (!['GET', 'HEAD'].includes(req.method)) {
      res.setHeader('Allow', 'GET, HEAD');
      return reply(req, res, 405, '{"error":"Method not allowed"}');
    }
    const pathname = req.url.split(/[?#]/, 1)[0];
    if (pathname === '/farmplast.pac') return reply(req, res, 200, PAC, 'application/x-ns-proxy-autoconfig; charset=utf-8');
    if (pathname === '/') return reply(req, res, 200, LANDING, 'text/html; charset=utf-8');
    if (pathname === '/healthz') return reply(req, res, 200, JSON.stringify({ status: 'ok', app: 'farmplast-nj-lan', activeTunnels: tunnels.size, maxTunnels: limits.maxTunnels }));
    return reply(req, res, 404, '{"error":"Not found"}');
  });
  server.headersTimeout = limits.headerTimeoutMs;
  server.requestTimeout = limits.headerTimeoutMs;
  server.keepAliveTimeout = Math.min(5000, limits.headerTimeoutMs);
  server.maxRequestsPerSocket = 50;
  server.maxConnections = limits.maxConnections;

  function finish(record) {
    if (record.done) return;
    record.done = true;
    clearTimeout(record.connectDeadline);
    clearTimeout(record.lifetimeDeadline);
    tunnels.delete(record);
    clientTunnels.delete(record.client);
    decrease(tunnelsPerIp, record.ip);
    if (record.established) log('tunnel-closed');
  }
  function fail(record, status, event) {
    if (record.done) return;
    log(event);
    if (record.established) record.client.destroy();
    else socketStatus(record.client, status, status === 504 ? 'Gateway Timeout' : 'Bad Gateway');
    finish(record);
    record.upstream?.destroy();
  }

  server.on('connection', socket => {
    clients.add(socket);
    const context = { allowed: false, ip: socket.remoteAddress || '' };
    contexts.set(socket, context);
    socket.on('error', () => {});
    socket.once('close', () => {
      clients.delete(socket);
      if (context.allowed) decrease(connectionsPerIp, context.ip);
      const record = clientTunnels.get(socket);
      if (record) { finish(record); record.upstream?.destroy(); }
    });
    let allowed = false;
    try { allowed = allowConnection(socket) === true; } catch { /* fail closed */ }
    if (!allowed || closing) { log('client-denied'); return socketStatus(socket, 403, 'Forbidden'); }
    if ((connectionsPerIp.get(context.ip) || 0) >= limits.maxConnectionsPerIp) { log('connection-limit'); return socketStatus(socket, 503, 'Service Unavailable'); }
    context.allowed = true;
    increase(connectionsPerIp, context.ip);
    socket.setTimeout(limits.headerTimeoutMs);
    socket.on('timeout', () => {
      const record = clientTunnels.get(socket);
      if (record) fail(record, 504, record.established ? 'tunnel-timeout' : 'upstream-timeout');
      else socket.destroy();
    });
  });

  server.on('connect', (req, client, head) => {
    const context = contexts.get(client);
    if (!context?.allowed || closing) return socketStatus(client, 403, 'Forbidden');
    if (!allowedAuthority(req.url)) { log('connect-denied'); return socketStatus(client, 403, 'Forbidden'); }
    if (tunnels.size >= limits.maxTunnels || (tunnelsPerIp.get(context.ip) || 0) >= limits.maxTunnelsPerIp) {
      log('tunnel-limit');
      return socketStatus(client, 503, 'Service Unavailable');
    }
    const record = { client, ip: context.ip, upstream: null, established: false, done: false };
    tunnels.add(record);
    increase(tunnelsPerIp, record.ip);
    clientTunnels.set(client, record);
    client.setTimeout(limits.connectTimeoutMs + 1000);
    client.on('error', () => fail(record, 502, 'client-error'));
    try {
      record.upstream = connectUpstream({ host: CONFIG.upstreamHost, port: CONFIG.upstreamPort, family: 4 });
      const upstream = record.upstream;
      upstream.on('error', () => fail(record, 502, 'upstream-error'));
      upstream.on('timeout', () => fail(record, 504, 'tunnel-timeout'));
      upstream.once('close', () => {
        if (record.done) return;
        if (!record.established) return fail(record, 502, 'upstream-error');
        finish(record);
        if (!client.destroyed && !client.writableEnded) client.end();
      });
      record.connectDeadline = setTimeout(() => fail(record, 504, 'upstream-timeout'), limits.connectTimeoutMs).unref();
      upstream.once('connect', () => {
        if (record.done || client.destroyed) return upstream.destroy();
        clearTimeout(record.connectDeadline);
        record.established = true;
        client.setTimeout(limits.tunnelIdleMs);
        upstream.setTimeout(limits.tunnelIdleMs);
        record.lifetimeDeadline = setTimeout(() => fail(record, 504, 'tunnel-lifetime'), limits.maxTunnelMs).unref();
        client.write('HTTP/1.1 200 Connection Established\r\nProxy-Agent: Farmplast-NJ-LAN\r\n\r\n');
        // Any TLS bytes read with CONNECT belong to the tunnel, not to HTTP parsing.
        if (head.length) upstream.write(head);
        client.pipe(upstream);
        upstream.pipe(client);
        log('tunnel-opened');
      });
    } catch { fail(record, 502, 'upstream-error'); }
  });
  server.on('clientError', (error, socket) => {
    log('bad-request');
    socketStatus(socket, error.code === 'HPE_HEADER_OVERFLOW' ? 431 : 400, error.code === 'HPE_HEADER_OVERFLOW' ? 'Request Header Fields Too Large' : 'Bad Request');
  });
  server.gatewayStats = () => ({ connections: clients.size, tunnels: tunnels.size });
  server.closeGateway = () => shutdown ||= (async () => {
    closing = true;
    log('stopping');
    for (const record of [...tunnels]) { finish(record); record.client.destroy(); record.upstream?.destroy(); }
    for (const socket of clients) socket.destroy();
    if (server.listening) await new Promise(resolve => server.close(resolve));
    log('stopped');
  })();
  return server;
}

const scriptPath = process.argv[1] ? resolve(process.argv[1]) : '';
const ownPath = fileURLToPath(import.meta.url);
const isMain = process.platform === 'win32' ? scriptPath.toLowerCase() === ownPath.toLowerCase() : scriptPath === ownPath;
if (isMain) {
  const safeLog = createBoundedEventLogger({ logFile: 'C:/ProgramData/Farmplast/LanGateway/logs/gateway.log', fallback: line => process.stdout.write(line) });
  const server = createGateway({ onEvent: safeLog });
  const relay = createPublicRelay({ onEvent: safeLog });
  let stopping = false;
  const stop = async (exitCode = 0) => {
    if (stopping) return;
    stopping = true;
    const deadline = setTimeout(() => process.exit(1), 5000).unref();
    try { await Promise.all([server.closeGateway(), relay.closeRelay()]); clearTimeout(deadline); process.exit(exitCode); } catch { process.exit(1); }
  };
  const failed = () => { safeLog({ at: new Date().toISOString(), event: 'startup-failed' }); void stop(1); };
  server.once('error', failed);
  relay.once('error', failed);
  server.listen(CONFIG.listenPort, CONFIG.listenHost, () => safeLog({ at: new Date().toISOString(), event: 'listening' }));
  relay.listen(PUBLIC_RELAY_CONFIG.listenPort, PUBLIC_RELAY_CONFIG.listenHost, () => safeLog({ at: new Date().toISOString(), event: 'listening' }));
  for (const signal of ['SIGTERM', 'SIGINT']) process.once(signal, () => { void stop(); });
}
