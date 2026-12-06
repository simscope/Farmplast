import { appendFile, lstat, readFile, realpath, stat } from 'node:fs/promises';
import { isAbsolute, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

export const WEB_ROOT = 'E:/SimScopeData/Farmplast/Web';
export const CLOUD_URL = 'https://eeobivvwjzakbweluwtm.supabase.co';
const binding = Object.freeze({ host: '127.0.0.1', port: 18650 });
const allowedEvents = new Set(['listening', 'request-failed', 'request-rejected', 'stopping', 'stopped', 'launcher-failed']);

class StartupError extends Error {
  constructor(code) { super('Farmplast startup validation failed.'); this.code = code; }
}

function inside(root, path, allowRoot = false) {
  const part = relative(root, path);
  return (allowRoot || part !== '') && !isAbsolute(part) && part !== '..' && !part.startsWith('..' + sep);
}

async function checkedChild(root, path, { file = false } = {}) {
  if (!inside(root, resolve(path))) throw new StartupError('invalid-path');
  const actual = await realpath(path);
  if (!inside(root, actual)) throw new StartupError('invalid-path');
  const info = await stat(actual);
  if (file ? !info.isFile() : !info.isDirectory()) throw new StartupError('invalid-path');
  return actual;
}

async function readJson(path) {
  if ((await stat(path)).size > 131072) throw new StartupError('invalid-configuration');
  return JSON.parse((await readFile(path, 'utf8')).replace(/^\uFEFF/, ''));
}

/** Injectable webRoot supports isolated tests; the scheduled CLI always uses WEB_ROOT. */
export async function readHostedConfiguration({ webRoot = WEB_ROOT } = {}) {
  try {
    const root = await realpath(webRoot);
    const releases = await checkedChild(root, join(root, 'releases'));
    const runtime = await checkedChild(root, join(root, 'runtime'));
    const privateRoot = await checkedChild(root, join(root, 'private'));
    const selectionFile = await checkedChild(runtime, join(runtime, 'active.json'), { file: true });
    const environmentFile = await checkedChild(privateRoot, join(privateRoot, 'server-env.json'), { file: true });
    const selection = await readJson(selectionFile);
    if (typeof selection.path !== 'string' || !isAbsolute(selection.path) || !/^[a-f0-9]{40}$/.test(selection.sourceCommit || '')) throw new StartupError('invalid-release');
    if (selection.environmentFingerprint !== undefined && !/^[a-f0-9]{64}$/.test(selection.environmentFingerprint || '')) throw new StartupError('invalid-release');
    const release = await checkedChild(releases, selection.path);
    const serverFile = await checkedChild(release, join(release, 'hosting', 'server.mjs'), { file: true });
    await checkedChild(release, join(release, 'client', 'dist', 'index.html'), { file: true });
    const settings = await readJson(environmentFile);
    if (!settings || typeof settings !== 'object' || Array.isArray(settings)) throw new StartupError('invalid-settings');
    for (const [key, value] of Object.entries(settings)) {
      if (!/^(?:VITE_|SACS_|NJ_|PA_|FARMPLAST_)[A-Z0-9_]+$/.test(key) || typeof value !== 'string' || value.includes('\0')) throw new StartupError('invalid-settings');
    }
    if (settings.VITE_SUPABASE_URL !== CLOUD_URL || !settings.VITE_SUPABASE_ANON_KEY?.trim() ||
        settings.FARMPLAST_HOST !== binding.host || settings.FARMPLAST_PORT !== String(binding.port)) throw new StartupError('invalid-settings');
    return { root, release, serverFile, sourceCommit: selection.sourceCommit, environmentFingerprint: selection.environmentFingerprint, settings };
  } catch (error) {
    if (error instanceof StartupError) throw error;
    throw new StartupError('configuration-unavailable');
  }
}

export function applyHostedEnvironment(configuration, environment = process.env) {
  for (const [key, value] of Object.entries(configuration.settings)) environment[key] = value;
  environment.FARMPLAST_RELEASE_COMMIT = configuration.sourceCommit;
  if (configuration.environmentFingerprint) environment.FARMPLAST_HOSTED_ENV_FINGERPRINT = configuration.environmentFingerprint;
  else delete environment.FARMPLAST_HOSTED_ENV_FINGERPRINT;
}

async function createLogger(webRoot) {
  const root = await realpath(webRoot);
  const logs = await checkedChild(root, join(root, 'logs'));
  const path = join(logs, 'launcher.log');
  try {
    const info = await lstat(path);
    if (!info.isFile() || info.isSymbolicLink() || !inside(logs, await realpath(path))) throw new StartupError('invalid-log-path');
  } catch (error) { if (error.code !== 'ENOENT') throw error; }
  let pending = Promise.resolve();
  const log = (event, detail = {}) => {
    if (!allowedEvents.has(event)) event = 'request-failed';
    const safe = { at: new Date().toISOString(), event };
    if (event === 'listening' && /^[a-f0-9]{40}$/.test(detail.sourceCommit || '')) {
      safe.sourceCommit = detail.sourceCommit;
      safe.host = binding.host;
      safe.port = binding.port;
    }
    pending = pending.then(() => appendFile(path, JSON.stringify(safe) + '\n', { encoding: 'utf8', flag: 'a' }));
    return pending;
  };
  log.flush = () => pending;
  return log;
}

function listen(server, options) {
  return new Promise((resolve, reject) => {
    const failed = () => { server.off('listening', ready); reject(new StartupError('listen-failed')); };
    const ready = () => { server.off('error', failed); resolve(); };
    server.once('error', failed);
    server.once('listening', ready);
    server.listen(options.port, options.host);
  });
}

/** loadServer/listenServer are dependency injection for tests, never CLI/env overrides. */
export async function startHostedFarmplast({ webRoot = WEB_ROOT, environment = process.env, loadServer = url => import(url), listenServer = listen } = {}) {
  let log;
  let server;
  try {
    log = await createLogger(webRoot);
    const configuration = await readHostedConfiguration({ webRoot });
    applyHostedEnvironment(configuration, environment);
    // Existing handlers read process.env when their modules are imported.
    const module = await loadServer(pathToFileURL(configuration.serverFile).href);
    if (typeof module.createFarmplastServer !== 'function') throw new StartupError('invalid-server');
    server = await module.createFarmplastServer({
      staticDir: join(configuration.release, 'client', 'dist'),
      apiDir: join(configuration.release, 'client', 'api'),
      env: environment, sourceCommit: configuration.sourceCommit,
      onError: entry => { void log(entry?.code === 'request-rejected' ? 'request-rejected' : 'request-failed').catch(() => {}); },
    });
    await listenServer(server, binding);
    await log('listening', { sourceCommit: configuration.sourceCommit });
    let closing;
    const close = () => closing ||= (async () => {
      await log('stopping');
      await new Promise(resolve => server.close(resolve));
      await log('stopped');
      await log.flush();
    })();
    return { server, sourceCommit: configuration.sourceCommit, close, flushLogs: () => log.flush() };
  } catch {
    if (server) { server.closeAllConnections?.(); server.close(); }
    if (log) await log('launcher-failed').catch(() => {});
    throw new StartupError('startup-failed');
  }
}

const scriptPath = process.argv[1] ? resolve(process.argv[1]) : '';
const ownPath = fileURLToPath(import.meta.url);
const isMain = process.platform === 'win32' ? scriptPath.toLowerCase() === ownPath.toLowerCase() : scriptPath === ownPath;
if (isMain) {
  try {
    // Fixed paths and loopback binding are intentional; arguments cannot select another app or secret file.
    const instance = await startHostedFarmplast();
    let stopping = false;
    const stop = async () => {
      if (stopping) return;
      stopping = true;
      const deadline = setTimeout(() => { instance.server.closeAllConnections(); process.exit(1); }, 10000).unref();
      try { await instance.close(); clearTimeout(deadline); process.exit(0); }
      catch { process.exit(1); }
    };
    process.once('SIGTERM', stop);
    process.once('SIGINT', stop);
  } catch {
    // Task Scheduler receives failure for its configured retry; exception details may contain private data.
    process.stderr.write('Farmplast launcher failed.\n');
    process.exitCode = 1;
  }
}
