# Farmplast on MSI

This Node host runs the existing production React build and the ten existing Node API handlers unchanged. It uses the current cloud database and the handlers' existing authentication and authorization. It does not activate, refresh, or modify the separate Payroll standby installation.

Requires Node 24 or newer. From `client`, run `npm ci` and `npm run build` using the reviewed production frontend settings. Install the locked production runtime dependencies in `client/node_modules` on MSI. Do not build with `VITE_PAYROLL_STANDBY=1`: that flag selects the separate read-only reserve UI.

Run from the repository root:

```powershell
node --env-file="E:/path/to/private/farmplast.env" hosting/server.mjs
```

The environment file must be outside `client/dist`, readable only by the service identity and administrators. The server serves only `client/dist`; API source and environment files are not static content. Never place service keys in `VITE_` variables or the frontend build.

The default binding is `127.0.0.1:18650`. Publish that loopback endpoint through the existing authenticated tailnet HTTPS setup. `FARMPLAST_HOST` and `FARMPLAST_PORT` override it; exposing a different network interface requires an intentional access decision. `FARMPLAST_RELEASE_COMMIT` identifies the exact reviewed source in `/healthz` and `/version`.

## Settings

Baseline required variables are `VITE_SUPABASE_URL` and `VITE_SUPABASE_ANON_KEY`. Preserve the existing production values and the production database's existing user/RLS policies.

The handlers also use these feature settings; copy the existing production configuration through a secure local/server channel, never through chat:

- NJ telemetry/control: `NJ_TELEMETRY_UPSTREAM`, `NJ_TELEMETRY_READ_KEY`, `NJ_TELEMETRY_ALLOWED_USER_IDS`, `NJ_CONTROL_API_KEY`.
- PA climate: `PA_CLIMATE_TRANSPORT_KEY`, `PA_CLIMATE_ALLOWED_USER_IDS`, `PA_CLIMATE_TARGET_PIN`. Existing handlers may fall back to `SACS_SSO_ALLOWED_USER_IDS` for the PA allowlist, and to `PA_CLIMATE_ALLOWED_USER_IDS` for NJ read access.
- SACS synchronization/history: `SACS_SYNC_ENABLED`, `SACS_FARMPLAST_SYNC_SECRET`, `SACS_EMPLOYEE_SYNC_URL`, `SACS_EMPLOYEE_HISTORY_URL`.
- SACS SSO: `SACS_FARMPLAST_SSO_SECRET`, `SACS_SSO_ISSUER_URL`, `SACS_SSO_ALLOWED_USER_IDS`, `VITE_SACS_ADMIN_URL`.
- `FARMPLAST_SERVICE_ROLE_KEY` is optional in the existing employee integration handler; provision only when that existing server-side capability requires it.

Health responses disclose only missing setting names, source commit and asset readiness, never values. A successful baseline health check does not prove every optional feature or upstream is available. Verify each configured feature with existing authorized operator access before accepting the deployment.

## Routing and request handling

All rewrites are loaded from `client/vercel.json`; the SPA catch-all is handled after static asset checks. Direct `/api/<handler>` paths are restricted to the ten production handler names. Unknown `/api`, `/climate` and `/storage` routes return 404.

The adapter provides Vercel-compatible `req.query`, parsed `req.body`, and `res.status().json()/send()`. It respects each module's `config.api.bodyParser`: raw NJ control/firmware and PA climate device streams are left untouched; normal JSON bodies are bounded, including NJ's 32 KiB and PA MSI's 2 MiB limits. Rewritten route parameters take precedence over conflicting browser query parameters. Existing authorization headers and handler response headers pass through unchanged. No additional global authentication, CORS permissions, or credential fallback is introduced.

Static paths are checked before URL normalization and again after filesystem symlink resolution. Dot paths and escaping paths are rejected. Missing assets return 404 rather than HTML. Hashed `/assets/` files are immutable; HTML/navigation responses use `no-store`.

## Verification

```powershell
node --test hosting/tests/*.test.mjs
```

These tests use temporary files, ephemeral loopback HTTP listeners, and injected fake handlers. They do not access live databases, devices, payroll records or integration services. Production acceptance additionally requires a reviewed build, authenticated browser checks and read-only probes of the real configured APIs.
