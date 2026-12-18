# PA climate command acknowledgements

PA firmware 2.0.4 reports the applied revision, target, mode and heat state, but does not report `hysteresis_f` or `min_switch_ms`. Requiring those optional reports left an otherwise confirmed command permanently pending and disabled mode controls.

`telemetry/paClimateAcknowledgement.mjs` separates `controls_acknowledged` from the full `acknowledged` result. Missing optional reports are listed in `unreported_fields`; when only those reports are missing, status is `unsupported` and full acknowledgement remains false. An actual reported mismatch stays pending. MANUAL confirmation also requires the reported heat state to match the request. Offline or malformed reports cannot confirm controls.

The frontend uses control confirmation for mode and target feedback. Mode changes require an online controller and no local request in flight. Manual heat additionally waits for confirmation; HEAT ON requires a positive sensor count. Selected buttons always reflect reported mode, with requested mode shown separately.

## MSI installation

The MSI climate module is maintained separately from the hosted web release. `pa-climate-ack-storage.patch` changes only its read-only `ClimateStore.zones()` response and imports the shared helper as `./paClimateAcknowledgement.mjs`. Copy the helper into each module's `server` directory when applying the patch:

- Canonical source: `E:\SimScopeData\Farmplast\Climate\module\server`.
- Active runtime: `E:\SimScopeData\Supabase\deployment\volumes\functions\main\climate\module\server`.

The reviewed pre-patch `storage.mjs` has SHA-256 `fd285b27e4584f57b8758fd6d13aa975bd1c7e5c5b501e35d33170ae0297912a`. Check both files against that baseline, back up their code, stage and syntax-check the patched storage and helper, then install both copies. If the baseline differs, review the current module before applying this patch.

The patch uses zero context (`git apply --unidiff-zero`); its baseline hash check is required before use.

The existing `supabase-edge-functions` container caches climate initialization, so applying this server change requires reloading that container. The hosted web process is separate. Keep device state, desired settings, credentials and controller firmware intact. Verify health and authenticated read-only zone output after reload; testing real heating commands is not part of acceptance.

## Checks

```powershell
node --test telemetry/paClimateAcknowledgement.test.mjs
```

The API transport tests in `client/tests/pa-climate-msi-api.test.mjs` use synthetic credentials and loopback responses, including all modes and manual heat requests. Browser acceptance uses mocked controller reports and requests to check pending confirmation, reported versus requested mode, request deduplication, retry, offline state and manual heat guards.
