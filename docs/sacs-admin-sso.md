# Safety in Farmplast

The administrator-only Safety section at `/safety` embeds SACS in the Farmplast
window. It calls `POST /api/sacs-sso` with the current Farmplast bearer token and
loads the validated one-time callback in a same-origin iframe. The server
verifies Auth, database `admin` role, and `SACS_SSO_ALLOWED_USER_IDS`. It sends only
the verified source UUID to the fixed SACS issuer, authenticated using the
dedicated server-only `SACS_FARMPLAST_SSO_SECRET`.

Apply `supabase/farmplast_sacs_sso.sql` before deploying the Farmplast server.
`can_use_sacs_sso()` is a narrowly scoped SECURITY DEFINER read of `auth.uid()`;
it returns only a boolean and accepts no caller-supplied identity. Farmplast
profiles remain protected by their existing RLS and are not exposed to browsers.

Configure production server variables `SACS_SSO_ISSUER_URL` (SACS Edge Function
`farmplast-sso/issue`), `SACS_SSO_ALLOWED_USER_IDS`, and the shared secret.
Set `VITE_SACS_ADMIN_URL` to the same-origin HTTPS `/sacs/` base. On MSI this is
`https://msi.tail4626fb.ts.net:10000/sacs/`. The client validates the exact callback
origin, path and code; the backend retains its existing independent validation.
Never prefix the secret or allowlist with VITE_. No SACS service-role key is
stored in Farmplast. Browser-supplied target identities are rejected.

Authorized source admin UUIDs and the destination company administrator mapping
are held in private production configuration. Do not put actual account UUIDs
or email addresses in repository documentation. SACS audits retain the source UUID.
Deployment order: SACS schema/function/frontend, then Farmplast. Server config is
production-only. Preview without a same-origin SACS host shows an unavailable
state; it never embeds an external destination.

The callback uses a random 60-second single-use code, atomic SQL consumption and
normal Supabase Auth session creation. No passwords, service keys or session tokens
are placed in URLs. Denied or expired Farmplast access never loads a previously
saved SACS session. Other connection failures offer retry or an explicit ordinary
SACS sign-in within the same iframe. Changing the Farmplast user or leaving the
section destroys the iframe and cancels pending requests. Safety is hidden and
blocked in the payroll reserve build. Employees no longer contains the Safety
card; Payroll report uses the full available width.

Publish this source through the main release channel: MSI AutoSync installs the
published exact commit. A manual MSI-only release would be replaced by AutoSync.
