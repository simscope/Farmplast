import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile, readFile, rm, symlink } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { request } from 'node:http';
import { once } from 'node:events';
import { CLOUD_URL, readHostedConfiguration, applyHostedEnvironment, startHostedFarmplast } from '../Run-HostedFarmplast.mjs';

const commit = '2070ac55814c4fbc688f7fcbfe6b415a466847ff';
const secret = 'never-log-bootstrap-secret';
async function fixture(t) {
  const root = await mkdtemp(join(tmpdir(), 'farmplast-launcher-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const release = join(root, 'releases', 'reviewed-release');
  for (const path of ['runtime', 'private', 'logs', 'releases/reviewed-release/hosting', 'releases/reviewed-release/client/dist']) await mkdir(join(root, path), { recursive: true });
  await writeFile(join(release, 'hosting/server.mjs'), 'export async function createFarmplastServer() {}');
  await writeFile(join(release, 'client/dist/index.html'), '<!doctype html><title>Test</title>');
  const selection = { path: release, sourceCommit: commit };
  const settings = {
    VITE_SUPABASE_URL: CLOUD_URL, VITE_SUPABASE_ANON_KEY: 'test-only-anon-key',
    FARMPLAST_HOST: '127.0.0.1', FARMPLAST_PORT: '18650', FARMPLAST_TEST_SECRET: secret,
  };
  const save = async () => {
    await writeFile(join(root, 'runtime/active.json'), JSON.stringify(selection));
    await writeFile(join(root, 'private/server-env.json'), JSON.stringify(settings));
  };
  await save();
  return { root, release, selection, settings, save };
}

function get(server, path) {
  return new Promise((resolve, reject) => {
    request({ host: '127.0.0.1', port: server.address().port, path }, res => {
      let text = '';
      res.on('data', value => { text += value; });
      res.on('end', () => resolve({ status: res.statusCode, text }));
    }).on('error', reject).end();
  });
}

test('selection and environment load from fixed subdirectories; source commit overrides stale environment metadata', async t => {
  const f = await fixture(t);
  f.settings.FARMPLAST_RELEASE_COMMIT = '0'.repeat(40);
  f.settings.FARMPLAST_HOSTED_ENV_FINGERPRINT = '0'.repeat(64);
  f.selection.environmentFingerprint = 'a'.repeat(64);
  await f.save();
  const configuration = await readHostedConfiguration({ webRoot: f.root });
  assert.equal(configuration.release, f.release);
  assert.equal(configuration.sourceCommit, commit);
  const environment = { EXISTING_SETTING: 'preserved' };
  applyHostedEnvironment(configuration, environment);
  assert.equal(environment.FARMPLAST_TEST_SECRET, secret);
  assert.equal(environment.FARMPLAST_RELEASE_COMMIT, commit);
  assert.equal(environment.FARMPLAST_HOSTED_ENV_FINGERPRINT, 'a'.repeat(64));
  assert.equal(environment.EXISTING_SETTING, 'preserved');
  delete f.selection.environmentFingerprint;
  await f.save();
  applyHostedEnvironment(await readHostedConfiguration({ webRoot: f.root }), environment);
  assert.equal(environment.FARMPLAST_HOSTED_ENV_FINGERPRINT, undefined);
});

test('invalid cloud target, missing app key, public binding, port and unsafe environment keys fail closed', async t => {
  for (const [key, value] of [
    ['VITE_SUPABASE_URL', 'https://another-project.supabase.co'], ['VITE_SUPABASE_ANON_KEY', ''],
    ['FARMPLAST_HOST', '0.0.0.0'], ['FARMPLAST_PORT', '18651'], ['NODE_OPTIONS', '--require=untrusted'],
    ['PA_CLIMATE_TRANSPORT_KEY', { unexpected: secret }],
  ]) {
    const f = await fixture(t);
    f.settings[key] = value;
    await f.save();
    await assert.rejects(readHostedConfiguration({ webRoot: f.root }), error => error.code === 'invalid-settings' && !error.message.includes(secret));
  }
});

test('outside, relative, root-directory and invalid-commit selections cannot load a server', async t => {
  for (const update of [{ path: tmpdir() }, { path: '../other' }, { sourceCommit: 'not-a-commit' }, { environmentFingerprint: 'not-a-hash' }]) {
    const f = await fixture(t);
    Object.assign(f.selection, update);
    await f.save();
    await assert.rejects(readHostedConfiguration({ webRoot: f.root }));
  }
  const f = await fixture(t);
  f.selection.path = join(f.root, 'releases');
  await f.save();
  await assert.rejects(readHostedConfiguration({ webRoot: f.root }));
});

test('a release junction cannot escape the allowed releases directory', async t => {
  const f = await fixture(t);
  const outside = await mkdtemp(join(tmpdir(), 'farmplast-launcher-outside-'));
  t.after(() => rm(outside, { recursive: true, force: true }));
  const linked = join(f.root, 'releases', 'outside');
  try { await symlink(outside, linked, 'junction'); }
  catch (error) {
    if (['EPERM', 'EACCES', 'ENOTSUP'].includes(error.code)) return t.skip('Filesystem does not permit test junctions');
    throw error;
  }
  f.selection.path = linked;
  await f.save();
  await assert.rejects(readHostedConfiguration({ webRoot: f.root }), error => error.code === 'invalid-path');
});

test('HTTP startup applies private settings before module import and appends only safe lifecycle/error events', async t => {
  const f = await fixture(t);
  await writeFile(join(f.release, 'hosting/server.mjs'), `
    import { createServer } from 'node:http';
    const loadedBeforeImport = process.env.FARMPLAST_TEST_SECRET === '${secret}';
    export async function createFarmplastServer(options) {
      return createServer((req,res) => {
        if (req.url.startsWith('/error')) options.onError({code:'request-failed',message:'${secret}',url:req.url});
        res.setHeader('Content-Type','application/json');
        res.end(JSON.stringify({status:'ok',sourceCommit:options.sourceCommit,loadedBeforeImport}));
      });
    }
  `);
  await writeFile(join(f.root, 'logs/launcher.log'), 'historical-entry\n');
  const previous = new Map(Object.keys(f.settings).concat('FARMPLAST_RELEASE_COMMIT').map(key => [key, process.env[key]]));
  t.after(() => { for (const [key, value] of previous) { if (value === undefined) delete process.env[key]; else process.env[key] = value; } });
  const instance = await startHostedFarmplast({
    webRoot: f.root,
    listenServer: async (server, options) => {
      assert.deepEqual(options, { host: '127.0.0.1', port: 18650 });
      server.listen(0, '127.0.0.1');
      await once(server, 'listening');
    },
  });
  try {
    const health = await get(instance.server, '/healthz');
    assert.equal(health.status, 200);
    assert.deepEqual(JSON.parse(health.text), { status: 'ok', sourceCommit: commit, loadedBeforeImport: true });
    await get(instance.server, '/error?token=never-log-request');
    await instance.flushLogs();
  } finally { await instance.close(); }
  const log = await readFile(join(f.root, 'logs/launcher.log'), 'utf8');
  assert.ok(log.startsWith('historical-entry\n'));
  assert.doesNotMatch(log, /never-log|SUPABASE|another-project|Bearer/);
  const events = log.trim().split('\n').slice(1).map(line => JSON.parse(line));
  assert.deepEqual(events.map(entry => entry.event), ['listening', 'request-failed', 'stopping', 'stopped']);
  assert.equal(events[0].sourceCommit, commit);
});

test('startup failures expose no private exception details in returned errors or append logs', async t => {
  const f = await fixture(t);
  await assert.rejects(startHostedFarmplast({
    webRoot: f.root, environment: {}, loadServer: async () => { throw new Error(secret); },
  }), error => error.code === 'startup-failed' && !error.message.includes(secret));
  const log = await readFile(join(f.root, 'logs/launcher.log'), 'utf8');
  assert.doesNotMatch(log, /never-log|SUPABASE|Bearer/);
  assert.equal(JSON.parse(log.trim()).event, 'launcher-failed');
});
