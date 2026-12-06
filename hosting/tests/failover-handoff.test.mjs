import test from 'node:test';
import assert from 'node:assert/strict';
import { request } from 'node:http';
import { once } from 'node:events';
import { mkdtemp, mkdir, writeFile, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { createFarmplastServer, API_NAMES } from '../server.mjs';
import { CLOUD_AUTH_URL, PRIMARY_ORIGIN, MSI_ORIGIN, HANDOFF_PREFIX, handoffReturnPath, createCloudSessionVerifier } from '../failoverHandoff.mjs';

const session = { access_token: 'test-access-token-private', refresh_token: 'test-refresh-token-private' };
const publicKey = 'test-public-anon-key';
const privateKey = 'must-never-be-used-as-service-role-key';
const acceptPath = HANDOFF_PREFIX + '/accept';
const sessionPath = HANDOFF_PREFIX + '/session';

function http(server, path, { method = 'GET', headers = {}, body, chunks } = {}) {
  return new Promise((resolve, reject) => {
    const req = request({ host: '127.0.0.1', port: server.address().port, path, method, headers }, res => {
      const parts = [];
      res.on('data', part => parts.push(part));
      res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, text: Buffer.concat(parts).toString('utf8') }));
      res.on('error', reject);
    });
    req.on('error', reject);
    if (chunks) for (const part of chunks) req.write(part);
    req.end(body);
  });
}

async function fixture(t, options = {}) {
  const directory = await mkdtemp(join(tmpdir(), 'farmplast-handoff-'));
  const staticDir = join(directory, 'dist');
  await mkdir(staticDir);
  await writeFile(join(staticDir, 'index.html'), '<!doctype html><title>App</title>');
  const calls = [], logs = [];
  const fetchImpl = options.fetchImpl || (async (url, init) => {
    calls.push({ url, init });
    return Response.json({ id: 'test-cloud-user' });
  });
  const server = await createFarmplastServer({ staticDir, rewrites: [], handlers: {}, env: { VITE_SUPABASE_URL: CLOUD_AUTH_URL, VITE_SUPABASE_ANON_KEY: publicKey, FARMPLAST_SERVICE_ROLE_KEY: privateKey, ...options.env }, handoff: { fetchImpl, ...options.handoff }, onError: value => logs.push(value) });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(async () => {
    server.closeAllConnections();
    await new Promise(resolve => server.close(resolve));
    await rm(directory, { recursive: true, force: true });
  });
  const submit = (data = {}, requestOptions = {}) => http(server, acceptPath, { method: 'POST', headers: { Origin: PRIMARY_ORIGIN, 'Content-Type': 'application/x-www-form-urlencoded', ...requestOptions.headers }, body: new URLSearchParams({ ...session, return_path: '/dashboard', ...data }).toString(), ...requestOptions });
  const retrieve = cookie => http(server, sessionPath, { headers: { Cookie: cookie || '', 'Sec-Fetch-Site': 'same-origin', 'Sec-Fetch-Dest': 'empty', Origin: MSI_ORIGIN } });
  return { server, calls, logs, submit, retrieve };
}

const cookie = reply => reply.headers['set-cookie']?.[0].split(';')[0];

test('cloud-verified form uses a one-use HttpOnly cookie and returns tokens only to same-origin fetch', async t => {
  const f = await fixture(t);
  const accepted = await f.submit({ return_path: '/employees/employee-id/paystub?periodStart=2026-11-23&periodEnd=2026-11-29&access_token=must-not-appear&redirect=https://bad.invalid#token' });
  assert.equal(accepted.status, 303);
  assert.equal(accepted.headers.location, '/employees/employee-id/paystub?periodStart=2026-11-23&periodEnd=2026-11-29');
  assert.match(accepted.headers['set-cookie'][0], /^__Secure-farmplast-failover=[A-Za-z0-9_-]{43}; Path=\/__farmplast__\/failover; Max-Age=60; HttpOnly; Secure; SameSite=Lax$/);
  assert.equal(accepted.text, '');
  assert.equal(accepted.headers['cache-control'], 'no-store');
  assert.equal(accepted.headers['referrer-policy'], 'no-referrer');
  assert.equal(accepted.headers['access-control-allow-origin'], undefined);
  assert.equal(f.calls.length, 1);
  assert.equal(f.calls[0].url, CLOUD_AUTH_URL + '/auth/v1/user');
  assert.equal(f.calls[0].init.headers.apikey, publicKey);
  assert.equal(f.calls[0].init.headers.Authorization, 'Bearer ' + session.access_token);
  assert.equal(f.calls[0].init.redirect, 'error');
  assert.doesNotMatch(JSON.stringify(f.calls), new RegExp(privateKey));
  const restored = await f.retrieve(cookie(accepted));
  assert.equal(restored.status, 200);
  assert.deepEqual(JSON.parse(restored.text), { session });
  assert.equal(restored.headers['cache-control'], 'no-store');
  assert.match(restored.headers['set-cookie'][0], /Max-Age=0; HttpOnly; Secure; SameSite=Lax$/);
  assert.equal((await f.retrieve(cookie(accepted))).status, 204);
  assert.equal((await f.retrieve()).status, 204);
  assert.deepEqual(f.logs, []);
});

test('missing, foreign and lookalike Origin cannot submit or consume a handoff', async t => {
  const f = await fixture(t);
  for (const origin of [undefined, 'null', MSI_ORIGIN, 'https://farmplast.vercel.app.bad.invalid', 'https://farmplast.vercel.app/']) {
    const headers = { 'Content-Type': 'application/x-www-form-urlencoded' };
    if (origin) headers.Origin = origin;
    const reply = await http(f.server, acceptPath, { method: 'POST', headers, body: new URLSearchParams(session).toString() });
    assert.equal(reply.status, 403);
    assert.equal(reply.headers['set-cookie'], undefined);
    assert.doesNotMatch(reply.text, /test-access|test-refresh/);
  }
  assert.equal(f.calls.length, 0);
  const accepted = await f.submit();
  for (const headers of [{}, { 'Sec-Fetch-Site': 'cross-site' }, { 'Sec-Fetch-Site': 'same-site' }, { 'Sec-Fetch-Site': 'same-origin', Origin: PRIMARY_ORIGIN }, { 'Sec-Fetch-Site': 'same-origin', 'Sec-Fetch-Dest': 'document' }]) {
    const denied = await http(f.server, sessionPath, { headers: { Cookie: cookie(accepted), ...headers } });
    assert.equal(denied.status, 403);
    assert.doesNotMatch(denied.text, /test-access|test-refresh/);
    assert.equal(denied.headers['access-control-allow-origin'], undefined);
  }
  assert.equal((await f.retrieve(cookie(accepted))).status, 200);
});

test('method, content-type, duplicate fields and token bounds are checked before cloud Auth', async t => {
  const f = await fixture(t);
  assert.equal((await http(f.server, acceptPath)).status, 405);
  assert.equal((await http(f.server, sessionPath, { method: 'POST' })).status, 405);
  assert.equal((await http(f.server, HANDOFF_PREFIX + '/unknown')).status, 404);
  const baseHeaders = { Origin: PRIMARY_ORIGIN, 'Content-Type': 'application/x-www-form-urlencoded' };
  for (const [body, status, headers] of [
    [JSON.stringify(session), 415, { ...baseHeaders, 'Content-Type': 'application/json' }],
    [new URLSearchParams({ ...session, access_token: '' }).toString(), 400],
    [new URLSearchParams({ ...session, access_token: 'a'.repeat(8193) }).toString(), 400],
    [new URLSearchParams({ ...session, refresh_token: 'a'.repeat(2049) }).toString(), 400],
    [new URLSearchParams({ ...session, access_token: 'token\r\ninjected' }).toString(), 400],
    [new URLSearchParams({ ...session, next: '/dashboard' }).toString(), 400],
    [new URLSearchParams(session).toString() + '&access_token=duplicate', 400],
    ['access_token=' + 'a'.repeat(17000), 413],
  ]) {
    const reply = await http(f.server, acceptPath, { method: 'POST', headers: headers || baseHeaders, body });
    assert.equal(reply.status, status);
    assert.equal(reply.headers['set-cookie'], undefined);
    assert.doesNotMatch(reply.text, /test-access|test-refresh|injected/);
  }
  const large = 'access_token=' + 'a'.repeat(17000);
  assert.equal((await http(f.server, acceptPath, { method: 'POST', headers: baseHeaders, chunks: [large.slice(0, 9000), large.slice(9000)] })).status, 413);
  assert.equal(f.calls.length, 0);
});

test('return navigation rejects other origins, service routes, traversal and credential-shaped locations', async t => {
  const f = await fixture(t);
  for (const return_path of ['https://bad.invalid/dashboard', '//bad.invalid', '/\\bad.invalid', '/employees/../dashboard', '/employees/%2e%2e/dashboard', '/dashboard%0d%0aLocation:bad', '/api/sacs-sso', '/__farmplast__/failover/session', '/assets/app.js', '/employees/' + session.refresh_token]) {
    const reply = await f.submit({ return_path });
    assert.equal(reply.status, 400, return_path);
    assert.equal(reply.headers.location, undefined);
    assert.equal(reply.headers['set-cookie'], undefined);
  }
  const accepted = await f.submit({ return_path: '/dashboard?access_token=' + session.access_token + '&refresh_token=' + session.refresh_token + '&code=private&returnTo=https://bad.invalid#private' });
  assert.equal(accepted.status, 303);
  assert.equal(accepted.headers.location, '/dashboard');
  assert.doesNotMatch(JSON.stringify(accepted), /test-access|test-refresh|returnTo|bad.invalid/);
  assert.equal(handoffReturnPath('/employees/a/paystub?periodStart=2026-02-30&periodEnd=2026-12-01'), '/employees/a/paystub?periodEnd=2026-12-01');
  assert.equal(handoffReturnPath('/dashboard/'), '/dashboard');
  assert.equal(handoffReturnPath('/employees/a/paystub/?periodStart=2026-11-23'), '/employees/a/paystub?periodStart=2026-11-23');
  assert.equal((await f.submit({ return_path: '/dashboard/' })).headers.location, '/dashboard');
});

test('handoff endpoint query strings never carry credentials or reach the API resolver', async t => {
  const f = await fixture(t);
  for (const path of [acceptPath, sessionPath]) {
    const reply = await http(f.server, path + '?access_token=' + session.access_token, { method: 'POST', headers: { Origin: PRIMARY_ORIGIN } });
    assert.equal(reply.status, 400);
    assert.equal(reply.headers.location, undefined);
    assert.equal(reply.headers['set-cookie'], undefined);
    assert.doesNotMatch(reply.text, /test-access|test-refresh/);
  }
  assert.deepEqual(f.logs, []);
  assert.equal(f.calls.length, 0);
  assert.equal(API_NAMES.length, 11);
});

test('invalid cloud access and refresh go to normal MSI login without storing or disclosing a session', async t => {
  const calls = [];
  const f = await fixture(t, { fetchImpl: async (url, init) => {
    calls.push({ url, init });
    return Response.json({ error: 'server-sensitive-detail' }, { status: 401 });
  } });
  const reply = await f.submit();
  assert.equal(reply.status, 303);
  assert.equal(reply.headers.location, '/login');
  assert.match(reply.headers['set-cookie'][0], /Max-Age=0; HttpOnly; Secure; SameSite=Lax$/);
  assert.equal(reply.text, '');
  assert.equal(calls.length, 2);
  assert.equal(calls[1].url, CLOUD_AUTH_URL + '/auth/v1/token?grant_type=refresh_token');
  assert.deepEqual(JSON.parse(calls[1].init.body), { refresh_token: session.refresh_token });
  assert.doesNotMatch(reply.text, /server-sensitive|test-access|test-refresh/);
  assert.equal((await f.retrieve()).status, 204);
  assert.deepEqual(f.logs, []);
});

test('expired access can refresh only through cloud Auth, followed by user verification', async t => {
  const calls = [], refreshed = { access_token: 'cloud-refreshed-access', refresh_token: 'cloud-refreshed-refresh' };
  const f = await fixture(t, { fetchImpl: async (url, init) => {
    calls.push({ url, init });
    if (calls.length === 1) return Response.json({}, { status: 401 });
    if (calls.length === 2) return Response.json({ ...refreshed, user: { id: 'untrusted-without-verification' } });
    return Response.json({ id: 'cloud-verified-user' });
  } });
  const accepted = await f.submit();
  assert.equal(accepted.status, 303);
  assert.equal(calls.length, 3);
  assert.equal(calls[2].url, CLOUD_AUTH_URL + '/auth/v1/user');
  assert.equal(calls[2].init.headers.Authorization, 'Bearer ' + refreshed.access_token);
  assert.deepEqual(JSON.parse((await f.retrieve(cookie(accepted))).text), { session: refreshed });
});

test('cloud target mismatch, missing public key and network errors return valid primary forms to login', async t => {
  for (const env of [{ VITE_SUPABASE_URL: 'https://msi.tail4626fb.ts.net:9444/supabase' }, { VITE_SUPABASE_ANON_KEY: '' }, { VITE_SUPABASE_ANON_KEY: 'sb_secret_not-public' }]) {
    const f = await fixture(t, { env });
    const reply = await f.submit();
    assert.equal(reply.status, 303);
    assert.equal(reply.headers.location, '/login');
    assert.equal(f.calls.length, 0);
    assert.match(reply.headers['set-cookie'][0], /Max-Age=0;/);
  }
  const f = await fixture(t, { fetchImpl: async () => { throw new Error('private-network-secret'); } });
  const reply = await f.submit();
  assert.equal(reply.status, 303);
  assert.equal(reply.headers.location, '/login');
  assert.match(reply.headers['set-cookie'][0], /Max-Age=0;/);
  assert.doesNotMatch(reply.text, /private-network-secret|test-access|test-refresh/);
  assert.deepEqual(f.logs, []);
});

test('cloud verifier still rejects invalid sessions and configuration; only the form adapter redirects', async () => {
  const env = { VITE_SUPABASE_URL: CLOUD_AUTH_URL, VITE_SUPABASE_ANON_KEY: publicKey };
  const verify = createCloudSessionVerifier({ env, fetchImpl: async () => Response.json({ error: 'private-auth-detail' }, { status: 401 }) });
  await assert.rejects(verify(session), error => error.status === 401 && !error.message.includes('private-auth-detail'));
  await assert.rejects(verify({ ...session, access_token: '' }), error => error.status === 400);
  const invalidConfig = createCloudSessionVerifier({ env: { ...env, VITE_SUPABASE_URL: 'https://wrong.invalid' }, fetchImpl: async () => { throw new Error('Must not call Auth'); } });
  await assert.rejects(invalidConfig(session), error => error.status === 503 && !error.message.includes('wrong.invalid'));
});

test('handoffs expire after sixty seconds and only the newest sixty-four are retained', async t => {
  let now = 100000;
  const f = await fixture(t, { handoff: { now: () => now } });
  const accepted = await f.submit();
  now += 60000;
  const expired = await f.retrieve(cookie(accepted));
  assert.equal(expired.status, 204);
  assert.equal(expired.text, '');
  const acceptedCookies = [];
  for (let index = 0; index < 65; index++) acceptedCookies.push(cookie(await f.submit()));
  assert.equal((await f.retrieve(acceptedCookies[0])).status, 204);
  assert.equal((await f.retrieve(acceptedCookies[1])).status, 200);
  assert.equal((await f.retrieve(acceptedCookies[64])).status, 200);
});

test('concurrent attempts can consume the same cookie only once', async t => {
  const f = await fixture(t);
  const accepted = await f.submit();
  const replies = await Promise.all([f.retrieve(cookie(accepted)), f.retrieve(cookie(accepted))]);
  assert.deepEqual(replies.map(reply => reply.status).sort(), [200, 204]);
  assert.equal(replies.filter(reply => reply.text.includes(session.access_token)).length, 1);
});
