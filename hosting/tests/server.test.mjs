import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import { request } from 'node:http';
import { mkdtemp, mkdir, writeFile, rm, symlink, readFile, readdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { once } from 'node:events';
import { API_NAMES, createFarmplastServer } from '../server.mjs';

let workspace, staticDir, server, realServer;
const logs = [];
const configs = {
  'nj-control': { api: { bodyParser: false } },
  'pa-climate-device': { api: { bodyParser: false } },
  'nj-ingest': { api: { bodyParser: { sizeLimit: '32kb' } } },
  'pa-climate-msi': { api: { bodyParser: { sizeLimit: '2mb' } } },
};
const env = { VITE_SUPABASE_URL: 'https://example.invalid', VITE_SUPABASE_ANON_KEY: 'private-test-value-never-print' };

function http(server, path, { method = 'GET', headers = {}, body, chunks } = {}) {
  return new Promise((resolve, reject) => {
    const req = request({ host: '127.0.0.1', port: server.address().port, method, path, headers }, res => {
      const parts = [];
      res.on('data', part => parts.push(part));
      res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body: Buffer.concat(parts), text: Buffer.concat(parts).toString('utf8') }));
      res.on('error', reject);
    });
    req.on('error', reject);
    if (chunks) for (const chunk of chunks) req.write(chunk);
    req.end(body);
  });
}

before(async () => {
  workspace = await mkdtemp(join(tmpdir(), 'farmplast-node-host-'));
  staticDir = join(workspace, 'dist');
  await mkdir(join(staticDir, 'assets'), { recursive: true });
  await writeFile(join(staticDir, 'index.html'), '<!doctype html><title>Farmplast test</title>');
  await writeFile(join(staticDir, 'assets', 'index-AbCd1234.js'), 'console.log("asset")');
  await writeFile(join(staticDir, '.env'), 'NEVER SERVE THIS');
  const handlers = Object.fromEntries(API_NAMES.map(name => [name, {
    config: configs[name],
    async default(req, res) {
      if (req.headers['x-test-error']) throw new Error('secret-upstream-error-' + req.url);
      if (req.headers['x-test-reject']) {
        res.setHeader('WWW-Authenticate', 'Bearer');
        return res.status(401).json({ error: 'Authentication required' });
      }
      if (req.headers['x-test-binary']) {
        res.setHeader('Content-Type', 'application/octet-stream');
        res.setHeader('Content-Disposition', 'attachment; filename="firmware.bin"');
        const bytes = Buffer.from([255, 0, 128, 13, 10]);
        return req.headers['x-test-binary'] === 'send' ? res.status(206).send(bytes) : res.status(200).end(bytes);
      }
      let raw;
      if (configs[name]?.api.bodyParser === false) {
        const parts = [];
        for await (const part of req) parts.push(part);
        raw = Buffer.concat(parts).toString('base64');
      }
      res.setHeader('X-Original-Handler', name);
      res.setHeader('Referrer-Policy', 'no-referrer');
      return res.status(200).json({ name, method: req.method, query: req.query, body: req.body, raw, authorization: req.headers.authorization, accept: req.headers.accept });
    },
  }]));
  server = await createFarmplastServer({ staticDir, handlers, env, sourceCommit: '2070ac5-test', onError: item => logs.push(item) });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  realServer = await createFarmplastServer({ staticDir, env });
  realServer.listen(0, '127.0.0.1');
  await once(realServer, 'listening');
});

after(async () => {
  for (const instance of [server, realServer]) {
    if (!instance) continue;
    instance.closeAllConnections();
    await new Promise(resolve => instance.close(resolve));
  }
  if (workspace) await rm(workspace, { recursive: true, force: true });
});

const rewriteCases = [
  ['/api/pa-tax-lookup', 'pa-tax-lookup', {}],
  ['/api/nj-report/chiller-2?kind=rpc&device=wrong', 'nj-control', { kind: 'report', device: 'chiller-2' }],
  ['/storage/v1/object/sign/firmware/chiller.bin?token=signed-token&object=wrong', 'nj-control', { kind: 'signed-download', object: 'firmware/chiller.bin', token: 'signed-token' }],
  ['/api/nj-ingest/barrels?device=wrong', 'nj-ingest', { device: 'barrels' }],
  ['/api/nj-telemetry/v_ch2_dashboard?select=asset_code&asset_code=eq.CH2', 'nj-telemetry', { view: 'v_ch2_dashboard', select: 'asset_code', asset_code: 'eq.CH2' }],
  ['/climate/workstation/releases?route=wrong&version=release-1', 'pa-climate-device', { route: 'workstation/releases', version: 'release-1' }],
  ['/api/pa-climate-msi?view=zones', 'pa-climate-msi', { view: 'zones' }],
  ['/api/pa-climate-device?route=v1/legacy-zone1', 'pa-climate-device', { route: 'v1/legacy-zone1' }],
  ['/api/pa-climate/sample?sample=1', 'pa-zone1', { sample: '1' }],
  ['/api/pa-zone1', 'pa-zone1', {}],
  ['/api/sacs-sso', 'sacs-sso', {}],
  ['/api/sync-sacs', 'sync-sacs', {}],
  ['/api/employee-integrations', 'employee-integrations', {}],
  ['/api/employee-safety-history', 'employee-safety-history', {}],
];
for (const [path, name, query] of rewriteCases) {
  test(`production rewrite ${path.split('?')[0]} preserves ${name} routing`, async () => {
    const reply = await http(server, path);
    assert.equal(reply.status, 200);
    const result = JSON.parse(reply.text);
    assert.equal(result.name, name);
    assert.deepEqual(result.query, query);
  });
}

test('every non-SPA production rewrite has an HTTP case and every production API is covered', async () => {
  const manifest = JSON.parse(await readFile(new URL('../../client/vercel.json', import.meta.url), 'utf8'));
  assert.equal(manifest.rewrites.filter(rule => rule.source !== '/(.*)').length, rewriteCases.length);
  assert.deepEqual([...new Set(rewriteCases.map(row => row[1]))].sort(), [...API_NAMES].sort());
  const modules = (await readdir(new URL('../../client/api/', import.meta.url))).filter(name => name.endsWith('.js')).map(name => name.slice(0, -3));
  assert.deepEqual([...API_NAMES].sort(), modules.sort());
});

test('JSON API body, authorization, accept and original response headers are preserved', async () => {
  const reply = await http(server, '/api/employee-integrations?mode=save', {
    method: 'POST', body: JSON.stringify({ employee_id: 'test-only', operation: 'validate' }),
    headers: { 'Content-Type': 'application/json; charset=utf-8', Authorization: 'Bearer test-user-token', Accept: 'application/vnd.pgrst.object+json' },
  });
  assert.equal(reply.status, 200);
  const result = JSON.parse(reply.text);
  assert.deepEqual(result.body, { employee_id: 'test-only', operation: 'validate' });
  assert.equal(result.authorization, 'Bearer test-user-token');
  assert.equal(result.accept, 'application/vnd.pgrst.object+json');
  assert.equal(reply.headers['referrer-policy'], 'no-referrer');
  assert.equal(reply.headers['x-original-handler'], 'employee-integrations');
});

test('raw firmware/control body streams remain byte-exact, including JSON content types', async () => {
  for (const [path, contentType, body] of [
    ['/climate/workstation/releases', 'application/octet-stream', Buffer.from([255, 0, 13, 10, 128, 42])],
    ['/api/nj-control?kind=rpc', 'application/json', Buffer.from('{"name":"chiller_firmware_status"}')],
  ]) {
    const reply = await http(server, path, { method: 'POST', headers: { 'Content-Type': contentType }, body });
    assert.equal(reply.status, 200);
    const result = JSON.parse(reply.text);
    assert.equal(result.raw, body.toString('base64'));
    assert.equal(result.body, undefined);
  }
});

test('normal JSON APIs reject malformed input without invoking the handler', async () => {
  const reply = await http(server, '/api/sync-sacs', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{bad-json' });
  assert.equal(reply.status, 400);
  assert.deepEqual(JSON.parse(reply.text), { error: 'Invalid JSON' });
  assert.equal(reply.headers['x-original-handler'], undefined);
});

test('declared JSON size limits reject oversized fixed and chunked requests with 413', async () => {
  const body = JSON.stringify({ padding: 'x'.repeat(32768) });
  for (const options of [
    { body, headers: { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(body) } },
    { chunks: [body.slice(0, 20000), body.slice(20000)], headers: { 'Content-Type': 'application/json' } },
  ]) {
    const reply = await http(server, '/api/nj-ingest/barrels', { method: 'POST', ...options });
    assert.equal(reply.status, 413);
    assert.equal(reply.headers['x-original-handler'], undefined);
  }
});

test('PA MSI module permits its existing 2 MiB JSON firmware envelope', async () => {
  const body = JSON.stringify({ firmware_base64: 'A'.repeat(1100000) });
  const reply = await http(server, '/api/pa-climate-msi', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body });
  assert.equal(reply.status, 200);
  assert.equal(JSON.parse(reply.text).body.firmware_base64.length, 1100000);
});

test('handler authorization failures and WWW-Authenticate header are retained', async () => {
  const reply = await http(server, '/api/sacs-sso', { headers: { 'X-Test-Reject': '1' } });
  assert.equal(reply.status, 401);
  assert.equal(reply.headers['www-authenticate'], 'Bearer');
  assert.deepEqual(JSON.parse(reply.text), { error: 'Authentication required' });
  assert.equal(reply.headers['access-control-allow-origin'], undefined);
});

test('Node end and Vercel send retain binary firmware bytes and download headers', async () => {
  for (const method of ['send', 'end']) {
    const reply = await http(server, '/api/nj-control?kind=download', { headers: { 'X-Test-Binary': method } });
    assert.equal(reply.status, method === 'send' ? 206 : 200);
    assert.deepEqual(reply.body, Buffer.from([255, 0, 128, 13, 10]));
    assert.equal(reply.headers['content-type'], 'application/octet-stream');
    assert.equal(reply.headers['content-disposition'], 'attachment; filename="firmware.bin"');
  }
});

test('actual production monitoring handlers reject anonymous requests before any upstream call', async () => {
  for (const path of ['/api/nj-telemetry/v_ch2_dashboard', '/api/pa-climate-msi']) {
    const reply = await http(realServer, path);
    assert.equal(reply.status, 401);
    assert.match(reply.headers['cache-control'], /no-store/);
  }
});

test('actual PA tax lookup rejects wrong methods and anonymous POST before external requests', async () => {
  const originalFetch = globalThis.fetch;
  let requests = 0;
  globalThis.fetch = async () => { requests++; throw new Error('External requests are forbidden in this test'); };
  try {
    const wrongMethod = await http(realServer, '/api/pa-tax-lookup');
    assert.equal(wrongMethod.status, 405);
    assert.deepEqual(JSON.parse(wrongMethod.text), { error: 'Method not allowed' });
    const anonymous = await http(realServer, '/api/pa-tax-lookup', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ address: { street: '100 Test Street', city: 'Muncy', state: 'PA', zip: '17756' } }) });
    assert.equal(anonymous.status, 401);
    assert.match(anonymous.headers['cache-control'], /no-store/);
    assert.equal(requests, 0);
  } finally { globalThis.fetch = originalFetch; }
});

test('SPA navigation works while missing assets and unknown API paths remain 404', async () => {
  const navigation = await http(server, '/monitoring');
  assert.equal(navigation.status, 200);
  assert.match(navigation.headers['content-type'], /^text\/html/);
  assert.equal(navigation.headers['cache-control'], 'no-store');
  assert.match(navigation.text, /Farmplast test/);
  for (const path of ['/assets/missing.js', '/assets/missing', '/api/missing', '/api/nj-control/extra', '/storage/unknown', '/climate-not-api.js']) {
    const reply = await http(server, path);
    assert.equal(reply.status, 404, path);
    assert.doesNotMatch(reply.text, /doctype/i);
  }
});

test('hashed assets have correct MIME/cache headers and HEAD does not send content', async () => {
  const asset = await http(server, '/assets/index-AbCd1234.js');
  assert.equal(asset.status, 200);
  assert.match(asset.headers['content-type'], /^text\/javascript/);
  assert.equal(asset.headers['cache-control'], 'public, max-age=31536000, immutable');
  assert.equal(asset.headers['x-content-type-options'], 'nosniff');
  const head = await http(server, '/assets/index-AbCd1234.js', { method: 'HEAD' });
  assert.equal(head.status, 200);
  assert.equal(head.body.length, 0);
  assert.equal(Number(head.headers['content-length']), asset.body.length);
});

test('static requests reject hidden files and raw/encoded traversal before normalization', async () => {
  for (const path of ['/.env', '/assets/../.env', '/assets/%2e%2e/.env', '/%2Eenv', '/assets/%2f..%2f.env', '/assets/%5c..%5c.env', '/file%00name', '/bad%zz']) {
    const reply = await http(server, path);
    assert.ok([400, 404].includes(reply.status), path);
    assert.doesNotMatch(reply.text, /NEVER SERVE THIS/);
  }
});

test('a symlink/junction cannot expose a file outside the static root', async t => {
  const external = join(workspace, 'private');
  await mkdir(external);
  await writeFile(join(external, 'secret.txt'), 'OUTSIDE_SECRET');
  try { await symlink(external, join(staticDir, 'outside'), 'junction'); }
  catch (error) {
    if (['EPERM', 'ENOTSUP', 'EACCES'].includes(error.code)) return t.skip('Filesystem does not permit test symlinks');
    throw error;
  }
  const reply = await http(server, '/outside/secret.txt');
  assert.equal(reply.status, 404);
  assert.doesNotMatch(reply.text, /OUTSIDE_SECRET/);
});

test('health/version identifies the release and missing setting names without values', async () => {
  for (const path of ['/healthz', '/version']) {
    const reply = await http(server, path);
    assert.equal(reply.status, 200);
    const result = JSON.parse(reply.text);
    assert.equal(result.status, 'ok');
    assert.equal(result.sourceCommit, '2070ac5-test');
    assert.equal(result.apiRouteCount, 11);
    assert.deepEqual(result.missingRequired, []);
    assert.ok(result.missingFeatureKeys.climate.includes('PA_CLIMATE_TRANSPORT_KEY'));
    assert.doesNotMatch(reply.text, /private-test-value-never-print|https:\/\/example/);
    assert.equal(reply.headers['cache-control'], 'no-store');
  }
});

test('baseline health fails closed if frontend files or mandatory config are absent', async () => {
  const incomplete = await createFarmplastServer({ staticDir: join(workspace, 'not-built'), env: {}, handlers: {} });
  incomplete.listen(0, '127.0.0.1');
  await once(incomplete, 'listening');
  try {
    const reply = await http(incomplete, '/healthz');
    assert.equal(reply.status, 503);
    const result = JSON.parse(reply.text);
    assert.equal(result.assetsReady, false);
    assert.deepEqual(result.missingRequired, ['VITE_SUPABASE_URL', 'VITE_SUPABASE_ANON_KEY']);
  } finally { incomplete.closeAllConnections(); await new Promise(resolve => incomplete.close(resolve)); }
});

test('health exposes only the selected non-secret environment fingerprint for restart verification', async () => {
  const fingerprint = 'a'.repeat(64);
  const instance = await createFarmplastServer({ staticDir, env: { ...env, FARMPLAST_HOSTED_ENV_FINGERPRINT: fingerprint }, handlers: {} });
  instance.listen(0, '127.0.0.1');
  await once(instance, 'listening');
  try {
    const reply = await http(instance, '/version');
    assert.equal(reply.status, 200);
    assert.equal(JSON.parse(reply.text).environmentFingerprint, fingerprint);
    assert.doesNotMatch(reply.text, /private-test-value-never-print/);
  } finally { instance.closeAllConnections(); await new Promise(resolve => instance.close(resolve)); }
});

test('unexpected failures disclose neither upstream details nor request secrets', async () => {
  const beforeCount = logs.length;
  const reply = await http(server, '/api/sacs-sso?token=request-secret', { headers: { 'X-Test-Error': '1', Authorization: 'Bearer auth-secret' } });
  assert.equal(reply.status, 500);
  assert.deepEqual(JSON.parse(reply.text), { error: 'Request failed' });
  assert.doesNotMatch(reply.text, /secret|token|upstream/);
  assert.deepEqual(logs.slice(beforeCount), [{ code: 'request-failed' }]);
});
