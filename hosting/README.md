# Farmplast on MSI

This Node host runs the current production React build and all eleven Node API handlers, including the automatic PA tax lookup. It uses the current cloud database and the handlers' existing authentication and authorization. It does not activate, refresh, or modify the separate Payroll standby installation.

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

All rewrites are loaded from `client/vercel.json`; the SPA catch-all is handled after static asset checks. Direct `/api/<handler>` paths are restricted to the eleven production handler names. Tests compare this allowlist with the actual `client/api` files so future API additions require an explicit hosting update. Unknown `/api`, `/climate` and `/storage` routes return 404.

The adapter provides Vercel-compatible `req.query`, parsed `req.body`, and `res.status().json()/send()`. It respects each module's `config.api.bodyParser`: raw NJ control/firmware and PA climate device streams are left untouched; normal JSON bodies are bounded, including NJ's 32 KiB and PA MSI's 2 MiB limits. Rewritten route parameters take precedence over conflicting browser query parameters. Existing authorization headers and handler response headers pass through unchanged. No additional global authentication, CORS permissions, or credential fallback is introduced.

Static paths are checked before URL normalization and again after filesystem symlink resolution. Dot paths and escaping paths are rejected. Missing assets return 404 rather than HTML. Hashed `/assets/` files are immutable; HTML/navigation responses use `no-store`.

## Frontend session handoff

When the primary frontend is unavailable, its previously cached top-level handoff page can submit a native form to `https://msi.tail4626fb.ts.net:9447/__farmplast__/failover/accept`. The only fields are `access_token`, `refresh_token` and `return_path`, encoded as `application/x-www-form-urlencoded`. The server accepts only POST with the exact `https://farmplast.vercel.app` Origin, bounded token strings and a body of at most 16 KiB. Tokens never appear in redirect URLs or logs.

The handler verifies the access token with the fixed cloud Auth URL and the public anon key. Expired access can be refreshed through the same cloud Auth and must then pass user verification. It never uses the service role key or a local database. A successful handoff creates an in-memory, one-use entry, limited to 64 entries and 60 seconds, and a random HttpOnly, Secure, SameSite=Lax cookie scoped to `/__farmplast__/failover`. A 303 redirect preserves only an allowed application route and valid `periodStart`/`periodEnd` paystub dates.

When a valid primary-origin form contains an expired or revoked login, or cloud Auth is temporarily unavailable, the handler clears the handoff cookie and redirects to `/login`. Malformed forms and foreign origins remain rejected. Known application routes normalize trailing slashes before redirecting.

The MSI application's same-origin fetch to `/__farmplast__/failover/session` consumes the cookie once and returns `{session:{access_token,refresh_token}}`. Missing, expired or consumed entries return 204; the app then uses its normal sign-in flow. The endpoint requires `Sec-Fetch-Site: same-origin`, rejects a foreign Origin or document navigation, clears the cookie and disables caching. No CORS credential exception is added. A server restart discards pending handoffs.

The source frontend flag remains off until the upgraded MSI endpoint has passed acceptance. A browser must have previously installed the primary site's worker and cached handoff page for seamless recovery during a complete frontend outage. The handoff page uses `strict-origin-when-cross-origin` so a native cross-origin POST retains its required Origin header.

## Verification

```powershell
node --test hosting/tests/*.test.mjs
node --test operations/msi/tests/*.test.mjs
```

These tests use temporary files, ephemeral loopback HTTP listeners, and injected fake handlers. They do not access live databases, devices, payroll records or integration services. Production acceptance additionally requires a reviewed build, authenticated browser checks and read-only probes of the real configured APIs.
