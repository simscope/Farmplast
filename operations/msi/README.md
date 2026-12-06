# Existing Farmplast Web host

The existing site at `https://msi.tail4626fb.ts.net:9447/` serves the production application against the same cloud Supabase project as Vercel. It uses the same database, Auth and authorization policies. The separate Payroll reserve on port 9444 is independent.

The installed `Farmplast-Web` task runs Node as LOCAL SERVICE with the fixed launcher `E:/SimScopeData/Farmplast/Web/scripts/Run-HostedFarmplast.mjs`. It listens on `127.0.0.1:18650`; the existing Tailscale HTTPS publication supplies port 9447.

The launcher reads these existing paths:

- `runtime/active.json`: `{ "path": "<absolute release directory>", "sourceCommit": "<40-character commit>", "environmentFingerprint": "<optional 64-character hash>" }`.
- `releases/<release>/hosting/server.mjs`: the HTTP server, loaded from the selected release.
- `releases/<release>/client/dist`: the matching browser build.
- `releases/<release>/client/api`, `client/server`, `client/src/utils`, `client/vercel.json` and `client/node_modules`: current API handlers, their imports, routing and locked runtime dependencies.
- `private/server-env.json`: the existing private server settings. Application updates preserve this file and its permissions.

`Run-HostedFarmplast.mjs` in this directory is the source of the fixed launcher. Its cloud project URL and loopback binding remain pinned. It rejects another database target, including the local Payroll reserve. It imports the selected release only after applying its private settings, because existing API modules read environment variables when imported.

Build the reviewed current source using the cloud project's public URL and anon key. Leave `VITE_PAYROLL_STANDBY` unset. Never copy reserve keys, service keys or private integration settings into the browser build. The selected release's server supports all eleven current API modules, including `pa-tax-lookup`.

`GET /version` and `GET /healthz` report the selected commit, `apiRouteCount: 11`, asset readiness and missing setting names. They do not disclose setting values. Baseline health does not establish that optional integrations or authenticated workflows succeed.

When an update includes `environmentFingerprint`, the matching updated launcher applies it after private settings and health reports it. This lets the updater distinguish a restarted process from an old process serving the same source commit. Older selections without the field remain supported and clear stale fingerprint metadata.

Local verification:

```powershell
node --test hosting/tests/*.test.mjs operations/msi/tests/*.test.mjs
```

These tests use temporary files and loopback listeners. They do not update the installed site, change services, activate a database or contact production integrations.
