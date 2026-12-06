import { randomBytes } from 'node:crypto';

export const PRIMARY_ORIGIN = 'https://farmplast.vercel.app';
export const MSI_ORIGIN = 'https://msi.tail4626fb.ts.net:9447';
export const CLOUD_AUTH_URL = 'https://eeobivvwjzakbweluwtm.supabase.co';
export const HANDOFF_PREFIX = '/__farmplast__/failover';
const cookieName = '__Secure-farmplast-failover';
const lifetimeMs = 60000;
const capacity = 64;
const bodyLimit = 16384;
const maxAccessLength = 8192;
const maxRefreshLength = 2048;
const errorMessage = 'Sign-in handoff unavailable. Open the MSI site and sign in.';

class HandoffError extends Error {
  constructor(status) { super(errorMessage); this.status = status; }
}

function token(value, maxLength) {
  return typeof value === 'string' && value.length > 0 && value.length <= maxLength && /^[A-Za-z0-9._~-]+$/.test(value);
}

function validSession(value) {
  return value && token(value.access_token, maxAccessLength) && token(value.refresh_token, maxRefreshLength);
}

/** Only application routes and the two existing paystub date parameters survive. */
export function handoffReturnPath(value = '/dashboard') {
  if (typeof value !== 'string' || !value.startsWith('/') || value.startsWith('//') || value.length > 2048 || /[\\\u0000-\u0020\u007f]/.test(value)) throw new HandoffError(400);
  let path;
  try { path = decodeURIComponent(value.split(/[?#]/, 1)[0]); } catch { throw new HandoffError(400); }
  if (/[\\\u0000-\u0020\u007f]/.test(path) || path.split('/').some(part => part === '.' || part === '..')) throw new HandoffError(400);
  path = path.replace(/\/+$/, '') || '/';
  const fixed = new Set(['/', '/login', '/dashboard', '/admin/backup', '/employees', '/employees/former', '/employees/zkt-review', '/monitoring', '/monitoring/nj', '/monitoring/pa', '/monitoring/pa/chillers', '/monitoring/pa/barrels', '/monitoring/pa/machines', '/monitoring/pa/climate', '/monitoring/pa/climate/programming']);
  const employee = /^\/employees\/[A-Za-z0-9_-]{1,128}(?:\/paystub)?$/;
  if (!fixed.has(path) && !employee.test(path) && !/^\/monitoring\/nj\/(?:barrel-[12]|chiller-[123])$/.test(path)) throw new HandoffError(400);
  const query = new URLSearchParams();
  if (path.endsWith('/paystub')) {
    const incoming = new URL(value, MSI_ORIGIN).searchParams;
    for (const key of ['periodStart', 'periodEnd']) {
      const date = incoming.get(key);
      if (/^\d{4}-\d{2}-\d{2}$/.test(date || '') && !Number.isNaN(Date.parse(date + 'T00:00:00Z')) && new Date(date + 'T00:00:00Z').toISOString().slice(0, 10) === date) query.set(key, date);
    }
  }
  return path + (query.size ? '?' + query : '');
}

/** Calls only the fixed cloud Auth, always with the public anon key. */
export function createCloudSessionVerifier({ env, fetchImpl = fetch } = {}) {
  const request = async (path, options) => {
    try {
      return await fetchImpl(CLOUD_AUTH_URL + path, { ...options, redirect: 'error', cache: 'no-store', signal: AbortSignal.timeout(8000) });
    } catch { throw new HandoffError(503); }
  };
  const readUser = async (access, key) => {
    const response = await request('/auth/v1/user', { headers: { apikey: key, Authorization: 'Bearer ' + access } });
    if (response.status === 401 || response.status === 403) return null;
    if (!response.ok) throw new HandoffError(503);
    let user;
    try { user = await response.json(); } catch { throw new HandoffError(503); }
    if (typeof user?.id !== 'string' || !user.id || user.id.length > 128) throw new HandoffError(401);
    return user;
  };
  return async session => {
    if (env?.VITE_SUPABASE_URL !== CLOUD_AUTH_URL || typeof env?.VITE_SUPABASE_ANON_KEY !== 'string' || !env.VITE_SUPABASE_ANON_KEY.trim() || env.VITE_SUPABASE_ANON_KEY.startsWith('sb_secret_')) throw new HandoffError(503);
    if (!validSession(session)) throw new HandoffError(400);
    const key = env.VITE_SUPABASE_ANON_KEY;
    if (await readUser(session.access_token, key)) return { access_token: session.access_token, refresh_token: session.refresh_token };
    // An old access token can still have a valid cloud refresh token.
    const response = await request('/auth/v1/token?grant_type=refresh_token', { method: 'POST', headers: { apikey: key, 'Content-Type': 'application/json' }, body: JSON.stringify({ refresh_token: session.refresh_token }) });
    if (response.status === 400 || response.status === 401 || response.status === 403) throw new HandoffError(401);
    if (!response.ok) throw new HandoffError(503);
    let refreshed;
    try { refreshed = await response.json(); } catch { throw new HandoffError(503); }
    if (!validSession(refreshed) || !await readUser(refreshed.access_token, key)) throw new HandoffError(401);
    return { access_token: refreshed.access_token, refresh_token: refreshed.refresh_token };
  };
}

async function readForm(req) {
  if ((req.headers['content-type'] || '').split(';', 1)[0].trim().toLowerCase() !== 'application/x-www-form-urlencoded') { req.resume(); throw new HandoffError(415); }
  if (Number(req.headers['content-length']) > bodyLimit) { req.resume(); throw new HandoffError(413); }
  const chunks = [];
  let size = 0;
  for await (const part of req.iterator({ destroyOnReturn: false })) {
    size += part.length;
    if (size > bodyLimit) { req.resume(); throw new HandoffError(413); }
    chunks.push(part);
  }
  const form = new URLSearchParams(Buffer.concat(chunks).toString('utf8'));
  const allowed = new Set(['access_token', 'refresh_token', 'return_path']);
  for (const name of form.keys()) if (!allowed.has(name) || form.getAll(name).length !== 1) throw new HandoffError(400);
  const session = { access_token: form.get('access_token'), refresh_token: form.get('refresh_token') };
  if (!validSession(session)) throw new HandoffError(400);
  const returnPath = handoffReturnPath(form.get('return_path') || '/dashboard');
  if (returnPath.includes(session.access_token) || returnPath.includes(session.refresh_token)) throw new HandoffError(400);
  return { session, returnPath };
}

/** In-memory, one-use handoffs. No tokens, cookies or URLs enter lifecycle logs. */
export function createFailoverHandoff({ env, fetchImpl, now = Date.now, verifySession = createCloudSessionVerifier({ env, fetchImpl }) } = {}) {
  const pending = new Map();
  const remove = nonce => {
    const entry = pending.get(nonce);
    if (entry) clearTimeout(entry.timer);
    pending.delete(nonce);
    return entry;
  };
  const prune = () => { for (const [nonce, entry] of pending) if (entry.expiresAt <= now()) remove(nonce); };
  const clearCookie = res => res.setHeader('Set-Cookie', cookieName + '=; Path=' + HANDOFF_PREFIX + '; Max-Age=0; HttpOnly; Secure; SameSite=Lax');
  const handle = async (req, res, pathname) => {
    if (pathname !== HANDOFF_PREFIX && !pathname.startsWith(HANDOFF_PREFIX + '/')) return false;
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('Pragma', 'no-cache');
    res.setHeader('Referrer-Policy', 'no-referrer');
    res.setHeader('Content-Security-Policy', "default-src 'none'; frame-ancestors 'none'");
    try {
      if (req.url.includes('?') || req.url.includes('#')) { req.resume(); throw new HandoffError(400); }
      if (pathname === HANDOFF_PREFIX + '/accept') {
        if (req.method !== 'POST') { req.resume(); res.setHeader('Allow', 'POST'); throw new HandoffError(405); }
        if (req.headers.origin !== PRIMARY_ORIGIN) { req.resume(); throw new HandoffError(403); }
        const form = await readForm(req);
        let session;
        try {
          session = await verifySession(form.session);
          if (!validSession(session)) throw new HandoffError(401);
        } catch (error) {
          const status = error instanceof HandoffError ? error.status : 503;
          if (status !== 401 && status !== 503) throw error;
          // The form came from our primary page, but its saved login is stale
          // or Auth is unavailable. Continue with the ordinary MSI sign-in UI.
          clearCookie(res);
          res.setHeader('Location', '/login');
          res.statusCode = 303;
          res.end();
          return true;
        }
        prune();
        while (pending.size >= capacity) remove(pending.keys().next().value);
        const nonce = randomBytes(32).toString('base64url');
        const timer = setTimeout(() => { pending.delete(nonce); }, lifetimeMs);
        timer.unref?.();
        pending.set(nonce, { session: { access_token: session.access_token, refresh_token: session.refresh_token }, expiresAt: now() + lifetimeMs, timer });
        res.setHeader('Set-Cookie', cookieName + '=' + nonce + '; Path=' + HANDOFF_PREFIX + '; Max-Age=60; HttpOnly; Secure; SameSite=Lax');
        res.setHeader('Location', form.returnPath);
        res.statusCode = 303;
        res.end();
        return true;
      }
      if (pathname === HANDOFF_PREFIX + '/session') {
        if (req.method !== 'GET') { req.resume(); res.setHeader('Allow', 'GET'); throw new HandoffError(405); }
        if (req.headers['sec-fetch-site'] !== 'same-origin' || (req.headers.origin && req.headers.origin !== MSI_ORIGIN) || (req.headers['sec-fetch-dest'] && req.headers['sec-fetch-dest'] !== 'empty')) throw new HandoffError(403);
        clearCookie(res);
        const cookies = (req.headers.cookie || '').split(';').map(part => part.trim()).filter(part => part.startsWith(cookieName + '='));
        if (cookies.length > 1) throw new HandoffError(400);
        const nonce = cookies[0]?.slice(cookieName.length + 1);
        prune();
        const entry = /^[A-Za-z0-9_-]{43}$/.test(nonce || '') ? remove(nonce) : null;
        if (!entry) { res.statusCode = 204; res.end(); return true; }
        res.setHeader('Content-Type', 'application/json; charset=utf-8');
        res.end(JSON.stringify({ session: entry.session }));
        return true;
      }
      req.resume();
      throw new HandoffError(404);
    } catch (error) {
      res.statusCode = error instanceof HandoffError ? error.status : 503;
      res.setHeader('Content-Type', 'application/json; charset=utf-8');
      res.end(JSON.stringify({ error: errorMessage }));
      return true;
    }
  };
  handle.close = () => { for (const nonce of pending.keys()) remove(nonce); };
  return handle;
}
