import { createServer } from 'node:http';
import { createReadStream } from 'node:fs';
import { readFile, realpath, stat } from 'node:fs/promises';
import { dirname, extname, isAbsolute, relative, resolve, sep } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { createFailoverHandoff } from './failoverHandoff.mjs';

const here = dirname(fileURLToPath(import.meta.url));
export const API_NAMES = Object.freeze([
  'nj-control', 'nj-ingest', 'nj-telemetry', 'pa-climate-device',
  'pa-climate-msi', 'pa-zone1', 'sacs-sso', 'sync-sacs',
  'employee-integrations', 'employee-safety-history', 'pa-tax-lookup',
]);
export const REQUIRED_ENV_KEYS = Object.freeze(['VITE_SUPABASE_URL', 'VITE_SUPABASE_ANON_KEY']);
export const FEATURE_ENV_KEYS = Object.freeze({
  njTelemetry: ['NJ_TELEMETRY_UPSTREAM', 'NJ_TELEMETRY_READ_KEY'],
  njControl: ['NJ_TELEMETRY_UPSTREAM', 'NJ_CONTROL_API_KEY', 'NJ_TELEMETRY_ALLOWED_USER_IDS'],
  climate: ['PA_CLIMATE_TRANSPORT_KEY', 'PA_CLIMATE_TARGET_PIN'],
  sacsSync: ['SACS_SYNC_ENABLED', 'SACS_FARMPLAST_SYNC_SECRET', 'SACS_EMPLOYEE_SYNC_URL'],
  sacsSso: ['SACS_FARMPLAST_SSO_SECRET', 'SACS_SSO_ISSUER_URL', 'SACS_SSO_ALLOWED_USER_IDS', 'VITE_SACS_ADMIN_URL'],
  employeeHistory: ['SACS_FARMPLAST_SYNC_SECRET', 'SACS_EMPLOYEE_HISTORY_URL'],
});
const mime = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8', '.webmanifest': 'application/manifest+json',
  '.svg': 'image/svg+xml', '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg',
  '.webp': 'image/webp', '.gif': 'image/gif', '.ico': 'image/x-icon',
  '.woff': 'font/woff', '.woff2': 'font/woff2', '.ttf': 'font/ttf',
  '.txt': 'text/plain; charset=utf-8', '.pdf': 'application/pdf', '.wasm': 'application/wasm',
};

class HttpError extends Error {
  constructor(statusCode, message) { super(message); this.statusCode = statusCode; }
}

function apiResponse(res) {
  res.status = code => {
    if (!Number.isInteger(code) || code < 100 || code > 599) throw new Error('Invalid response status');
    res.statusCode = code;
    return res;
  };
  res.json = value => {
    if (!res.hasHeader('Content-Type')) res.setHeader('Content-Type', 'application/json; charset=utf-8');
    res.end(JSON.stringify(value));
    return res;
  };
  res.send = value => {
    if (value !== null && typeof value === 'object' && !Buffer.isBuffer(value) && !(value instanceof Uint8Array)) return res.json(value);
    if (!res.hasHeader('Content-Type')) res.setHeader('Content-Type', Buffer.isBuffer(value) || value instanceof Uint8Array ? 'application/octet-stream' : 'text/html; charset=utf-8');
    res.end(value == null ? undefined : typeof value === 'number' ? String(value) : value);
    return res;
  };
  return res;
}

function queryObject(params) {
  const query = Object.create(null);
  for (const [key, value] of params) {
    if (!Object.hasOwn(query, key)) query[key] = value;
    else if (Array.isArray(query[key])) query[key].push(value);
    else query[key] = [query[key], value];
  }
  return query;
}

function compileRewrite({ source, destination }) {
  if (source === '/(.*)') return null;
  const captures = [];
  let pattern = '^';
  for (const segment of source.split('/').slice(1)) {
    const parameter = /^:([A-Za-z][A-Za-z0-9_]*)(\*)?$/.exec(segment);
    if (parameter) {
      captures.push(parameter[1]);
      pattern += parameter[2] ? '(?:/(.*))?' : '/([^/]+)';
    } else pattern += '/' + segment.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  }
  return { pattern: new RegExp(pattern + '/?$'), destination, captures };
}

export function createRouteResolver(rewrites) {
  const compiled = rewrites.map(compileRewrite).filter(Boolean);
  return requestUrl => {
    const incoming = new URL(requestUrl, 'http://localhost');
    for (const rule of compiled) {
      const match = rule.pattern.exec(incoming.pathname);
      if (!match) continue;
      const captures = Object.fromEntries(rule.captures.map((name, index) => [name, decodeURIComponent(match[index + 1] || '')]));
      const destination = new URL(rule.destination.replace(/:([A-Za-z][A-Za-z0-9_]*)\*?/g, (_, name) => encodeURIComponent(captures[name] || '')), 'http://localhost');
      const params = new URLSearchParams(incoming.search);
      for (const [name, value] of destination.searchParams) params.set(name, value);
      return { name: destination.pathname.slice('/api/'.length), query: queryObject(params), url: destination.pathname + (params.size ? '?' + params : '') };
    }
    const direct = /^\/api\/([a-z0-9-]+)\/?$/.exec(incoming.pathname);
    return direct ? { name: direct[1], query: queryObject(incoming.searchParams), url: incoming.pathname + incoming.search } : null;
  };
}

function checkedPath(requestTarget) {
  if (!requestTarget?.startsWith('/') || requestTarget.startsWith('//')) throw new HttpError(400, 'Invalid request target');
  let pathname;
  try { pathname = decodeURIComponent(requestTarget.split(/[?#]/, 1)[0]); }
  catch { throw new HttpError(400, 'Invalid URL encoding'); }
  if (/[\\\u0000-\u001f\u007f]/.test(pathname) || pathname.split('/').some(part => part.startsWith('.'))) throw new HttpError(404, 'Not found');
  return pathname;
}

function bodyLimit(config) {
  const value = config?.api?.bodyParser?.sizeLimit;
  if (!value) return 1024 * 1024;
  const match = /^(\d+)(kb|mb|b)?$/i.exec(value);
  if (!match) throw new Error('Unsupported API body limit');
  return Number(match[1]) * ({ kb: 1024, mb: 1024 * 1024, b: 1 }[(match[2] || 'b').toLowerCase()]);
}

async function parseBody(req, config) {
  if (config?.api?.bodyParser === false || ['GET', 'HEAD'].includes(req.method)) return;
  const limit = bodyLimit(config);
  if (Number(req.headers['content-length']) > limit) { req.resume(); throw new HttpError(413, 'Body too large'); }
  const parts = [];
  let size = 0;
  for await (const part of req.iterator({ destroyOnReturn: false })) {
    size += part.length;
    if (size > limit) { req.resume(); throw new HttpError(413, 'Body too large'); }
    parts.push(part);
  }
  if (!size) return;
  const body = Buffer.concat(parts);
  const contentType = (req.headers['content-type'] || '').split(';', 1)[0].trim().toLowerCase();
  if (contentType === 'application/json' || /^application\/[\w.+-]+\+json$/.test(contentType)) {
    try { req.body = JSON.parse(body.toString('utf8')); }
    catch { throw new HttpError(400, 'Invalid JSON'); }
  } else if (contentType === 'application/x-www-form-urlencoded') req.body = queryObject(new URLSearchParams(body.toString('utf8')));
  else if (contentType.startsWith('text/')) req.body = body.toString('utf8');
  else req.body = body;
}

function inside(root, candidate) {
  const path = relative(root, candidate);
  return path === '' || (!isAbsolute(path) && path !== '..' && !path.startsWith('..' + sep));
}

async function staticFile(root, pathname) {
  const candidate = resolve(root, '.' + pathname);
  if (!inside(root, candidate)) throw new HttpError(404, 'Not found');
  try {
    const actual = await realpath(candidate);
    if (!inside(root, actual)) throw new HttpError(404, 'Not found');
    const info = await stat(actual);
    return info.isFile() ? { path: actual, info } : null;
  } catch (error) {
    if (error instanceof HttpError) throw error;
    if (['ENOENT', 'ENOTDIR'].includes(error.code)) return null;
    throw error;
  }
}

/** Handler injection is for isolated tests; production loads the existing API modules unchanged. */
export async function createFarmplastServer({
  staticDir = resolve(here, '../client/dist'), apiDir = resolve(here, '../client/api'),
  rewrites, handlers, env = process.env, sourceCommit = env.FARMPLAST_RELEASE_COMMIT || 'unknown',
  onError = () => {}, handoff = {},
} = {}) {
  if (!rewrites) rewrites = JSON.parse(await readFile(resolve(here, '../client/vercel.json'), 'utf8')).rewrites;
  const routeFor = createRouteResolver(rewrites);
  const handleHandoff = createFailoverHandoff({ env, ...handoff });
  // Resolve the root once; every served target also goes through realpath to reject escaping symlinks.
  let root;
  try { root = await realpath(staticDir); } catch { root = resolve(staticDir); }
  const modules = new Map();
  const loadHandler = async name => {
    if (!API_NAMES.includes(name)) return null;
    if (handlers) {
      const entry = handlers[name];
      return typeof entry === 'function' ? { default: entry } : entry || null;
    }
    if (!modules.has(name)) modules.set(name, import(pathToFileURL(resolve(apiDir, name + '.js')).href));
    return modules.get(name);
  };
  const server = createServer({ maxHeaderSize: 16384 }, async (req, rawRes) => {
    const res = apiResponse(rawRes);
    res.setHeader('X-Content-Type-Options', 'nosniff');
    try {
      const pathname = checkedPath(req.url);
      if (await handleHandoff(req, res, pathname)) return;
      if (pathname === '/healthz' || pathname === '/version') {
        if (!['GET', 'HEAD'].includes(req.method)) { res.setHeader('Allow', 'GET, HEAD'); return res.status(405).json({ error: 'Method not allowed' }); }
        const assetsReady = !!await staticFile(root, '/index.html');
        const missingRequired = REQUIRED_ENV_KEYS.filter(key => !env[key]);
        const missingFeatureKeys = Object.fromEntries(Object.entries(FEATURE_ENV_KEYS).map(([feature, keys]) => [feature, keys.filter(key => !env[key])]));
        if (!env.NJ_TELEMETRY_ALLOWED_USER_IDS && !env.PA_CLIMATE_ALLOWED_USER_IDS) missingFeatureKeys.njTelemetry.push('NJ_TELEMETRY_ALLOWED_USER_IDS or PA_CLIMATE_ALLOWED_USER_IDS');
        if (!env.PA_CLIMATE_ALLOWED_USER_IDS && !env.SACS_SSO_ALLOWED_USER_IDS) missingFeatureKeys.climate.push('PA_CLIMATE_ALLOWED_USER_IDS or SACS_SSO_ALLOWED_USER_IDS');
        res.setHeader('Cache-Control', 'no-store');
        return res.status(assetsReady && !missingRequired.length ? 200 : 503).json({
          status: assetsReady && !missingRequired.length ? 'ok' : 'not-ready', app: 'farmplast', hosting: 'msi-node',
          sourceCommit, apiRouteCount: API_NAMES.length, assetsReady, missingRequired, missingFeatureKeys,
          ...(/^[a-f0-9]{64}$/.test(env.FARMPLAST_HOSTED_ENV_FINGERPRINT || '') ? { environmentFingerprint: env.FARMPLAST_HOSTED_ENV_FINGERPRINT } : {}),
        });
      }
      const route = routeFor(req.url);
      if (route) {
        res.setHeader('Cache-Control', 'private, no-store');
        const module = await loadHandler(route.name);
        if (!module?.default) return res.status(404).json({ error: 'Not found' });
        req.originalUrl = req.url;
        req.url = route.url;
        req.query = route.query;
        await parseBody(req, module.config);
        await module.default(req, res);
        if (!res.writableEnded) throw new Error('API handler did not finish the response');
        return;
      }
      // Unknown service routes are never turned into a successful SPA response.
      if (/^\/(api|climate|storage)(\/|$)/.test(pathname)) return res.status(404).json({ error: 'Not found' });
      if (!['GET', 'HEAD'].includes(req.method)) { res.setHeader('Allow', 'GET, HEAD'); return res.status(405).json({ error: 'Method not allowed' }); }
      let file = await staticFile(root, pathname === '/' ? '/index.html' : pathname);
      if (!file && !extname(pathname) && !/^\/assets(?:\/|$)/.test(pathname)) file = await staticFile(root, '/index.html');
      if (!file) return res.status(404).json({ error: 'Not found' });
      const extension = extname(file.path).toLowerCase();
      res.setHeader('Content-Type', mime[extension] || 'application/octet-stream');
      res.setHeader('Content-Length', file.info.size);
      const immutable = pathname.startsWith('/assets/') && /[-.][A-Za-z0-9_-]{8,}\.[^.]+$/.test(pathname);
      res.setHeader('Cache-Control', immutable ? 'public, max-age=31536000, immutable' : 'no-store');
      if (req.method === 'HEAD') return res.end();
      const stream = createReadStream(file.path);
      stream.on('error', () => res.destroy());
      res.on('close', () => stream.destroy());
      stream.pipe(res);
    } catch (error) {
      // Never log request URLs, headers, bodies, upstream errors or environment values.
      try { onError({ code: error instanceof HttpError ? 'request-rejected' : 'request-failed' }); } catch { /* logging cannot affect responses */ }
      if (!res.headersSent) {
        res.setHeader('Cache-Control', 'no-store');
        res.status(error instanceof HttpError ? error.statusCode : 500).json({ error: error instanceof HttpError ? error.message : 'Request failed' });
      } else if (!res.writableEnded) res.destroy();
    }
  });
  server.headersTimeout = 15000;
  server.requestTimeout = 65000;
  server.keepAliveTimeout = 5000;
  server.once('close', handleHandoff.close);
  return server;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const host = process.env.FARMPLAST_HOST || '127.0.0.1';
  const port = Number(process.env.FARMPLAST_PORT || 18650);
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error('Invalid FARMPLAST_PORT');
  const server = await createFarmplastServer({ onError: entry => process.stderr.write(JSON.stringify(entry) + '\n') });
  server.listen(port, host, () => process.stdout.write(JSON.stringify({ event: 'listening', host, port, app: 'farmplast' }) + '\n'));
  let stopping = false;
  for (const signal of ['SIGTERM', 'SIGINT']) process.on(signal, () => {
    if (stopping) return;
    stopping = true;
    server.close(() => process.exit(0));
    setTimeout(() => { server.closeAllConnections(); process.exit(1); }, 10000).unref();
  });
}
