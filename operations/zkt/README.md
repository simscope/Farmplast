# ZKT bridge recovery

The NJ common-attendance worker and the PA Linux worker listen for manual
commands 24 hours a day. Both keep a durable attendance schedule for 08:00 and
20:00 New York time. A manual pull leaves both scheduled slots intact.
Successful automatic imports consume their slot and survive restart. Failed
imports retry after 30 seconds with backoff to five minutes. After a daytime
restart an unfinished slot can catch up. The automatic window closes at 21:00.
An overnight reboot or queue notification cannot start a missed automatic pull.

## Windows startup

`Repair-NjBridgeStartup.ps1` validates the fixed NJ host and both existing service
applications. Its default is a read-only plan. `-Apply` makes both services
automatic, adds bounded service restart actions and updates the existing daily
tasks. The 07:00 task can wake the computer and run on battery. A missed start
catches up without restarting healthy workers. The retired 21:00 stop task is
disabled. Its helper ignores old stop requests, including delayed runs.

The repair keeps one protected original startup snapshot in
`C:\ProgramData\Farmplast\ZktMaintenance`. `-KeepTasksDisabled` supports a
controlled worker swap. Enable only the 07:00 task after acceptance. The
repair itself does not start services. The original `ZKTBridge` executable still
handles legacy test/bulk/verify/delete commands. Its NSSM service adds
`ZKT_BRIDGE_ACTIVE_START_HOUR=0` and `ZKT_BRIDGE_ACTIVE_END_HOUR=24` while
`ZKT_AUTO_PULL_HOURS=-1` keeps its own automatic pulls disabled.
`ZKTAttendance` handles attendance, individual sync and the newly routed
identity actions through `pending_attendance`.
It retains the configured 08:00 to 21:00 window for automatic jobs only.
The common SDK child shares the Auto DST task's mutex until it disconnects.

### NJ upgrade from the daytime schedule

1. Stage the reviewed worker as `zkt-attendance-24h.exe` in the protected
   maintenance folder. Run `Install-NjRoundTheClock.ps1` without arguments for
   a read-only preflight of the pinned hashes, tasks, service settings and SDK state.
2. Check for running commands and wait for completion. Stop both idle services
   and run the installer with `-Apply`. It pauses daily and clock tasks during
   the swap, verifies the installed binary offline and leaves one previous
   worker in `rollback\zkt-attendance-before.exe`. It restores the clock and
   07:00 tasks and leaves services stopped for acceptance.
3. Start both services. Verify that the latest legacy startup log shows
   00:00 to 24:00 and an empty automatic schedule. Check both manual queues,
   scheduled state and the disabled stop task before updating the schedule and
   startup repair helpers. If acceptance fails, stop both idle services and
   use `-Rollback` before replacing those helpers. Verify the restored daytime
   schedule and resume its normal services.

`Repair-NjUnattendedSleep.ps1` is a bounded helper for the hidden unattended-wake
sleep timeout. Its default is read-only; `-Apply` sets only that setting to zero
on AC and battery in the current scheme, and verifies both values. Normal
sleep/hibernate timers and every other power value remain untouched. One
protected `unattended-sleep-before.json` preserves the original scheme and values;
repeated runs do not overwrite it. Startup repair invokes this reviewed helper;
it can also be applied alone without changing services or scheduled tasks.
[Microsoft documents](https://learn.microsoft.com/en-us/windows-hardware/customize/power-settings/sleep-settings-sleep-unattended-idle-timeout)
that timer or Wake-on-LAN resume uses this timeout instead of normal sleep idle.
Leaving its default two minutes could put a headless bridge back to sleep shortly
after the 07:00 wake, even when normal idle sleep is disabled.

## Device actions and recovery

The identity migration preserves RPC permissions and feature gates. It rechecks
the closed employment period, inactive employee, retained number, immutable
principal and current ownership before issuing a claim. Historical device mapping
authorizes a disable only on that exact device. An unmapped cross-plant target
can acknowledge only a complete physical absence; an existing unknown account
cannot be disabled by numeric coincidence. A configured name is an additional
comparison, not ownership proof.

Both workers require matching serial, user ID, enabled state and physical
readback before acknowledging success. Disabled accounts and absent accounts
retain their existing data. Linux changes only the verified enabled bit while
preserving and rereading the complete account record; Windows uses the existing
official SDK enable-user operation. Neither path deletes biometric templates.
The reader's unlock must also be acknowledged. Already correct states and
absence-only inspections do not pause the reader or rewrite an account.

Keep private state/journals across deployment. A saved physical proof retries
only its exact database acknowledgement after a lost response or restart. An
uncertain SDK outcome stays fenced for inspection rather than being replayed or
reported as successful. Never clear a claim, discard an unresolved journal or
reset an old failed command to manufacture an acknowledgement. Retry creates a
new queue delivery for the retained operation and preserves the old history.

Mapping closure uses its historical shift: a day period ends at the following
local midnight, and a night period at the following local noon. This preserves
the overnight exit belonging to the final work day. The permanent ownership
trigger still rejects a closure that would exclude any already owned event.

## Claimed integration validation

`service_role` bypassing RLS does not grant table access. Keep direct reads of
`zkt_identifier_history`, `zkt_identity_principals`,
`employee_number_reservations` and `zkt_reserved_terminal_identifiers` closed.
The claim function and Linux worker use the service-only RPC `validate_zkt_integration_claim` with
`p_operation_id`, `p_claim_token` and `p_device_key`. Its fixed-search-path
SECURITY DEFINER implementation derives proof for exactly that running claim;
PUBLIC, anonymous and ordinary signed-in callers cannot execute it. No table
grants are added by the validation migration.

`claim_employee_integration` invokes this validation after its claim update in
the same transaction. Invalid current state rolls back the new nonce and attempt
counter. Linux also revalidates before SDK access, immediately before an account
write, and after physical readback. Windows uses the validated claim followed by
its fixed-device SDK checks and physical readback; its PowerShell child does not
call the Cloud validation RPC. Invalid current state, another device/token or a
reserved system identifier must fail closed. The SACS claim contract stays separate.

Require `systemIdentifierAllowed` and `reservedPrincipalVerified`, plus the
action's current period/state flags. `disableOwnershipVerified` authorizes only
the exact historical device/identifier/employee/period tuple. Otherwise the
worker is absence-only. `expectedTerminalName` remains null when no historical
name was saved; `currentConfiguredTerminalName` is only an additional conservative
comparison and cannot establish ownership. Do not log claim tokens, service keys
or raw terminal records.

After installing the new RPC, a service-authenticated negative probe with
nonexistent operation/token UUIDs must reach the helper and reject the missing
running claim. `PGRST202`/404 instead indicates a stale PostgREST schema cache;
refresh it before queueing device work. This read-only helper probe never creates
a claim or calls the SDK. Administrative recovery adds a new reviewed delivery
for an existing operation; it does not impersonate a human JWT or reset history.

## Backfill and acceptance

Stop the corresponding normal worker before a one-off SDK session. Preserve the
original `.env`, SDK, serial configuration, timezone, dependencies and state
directory. Wait for any independent clock SDK task to finish, including a
systemd oneshot in `activating` state. Restart the normal worker and any paused
clock timer after verification. Linux's graceful drain needs `TimeoutStopSec=360`.

The common Windows CLI accepts `--pull-all-once --lookback-days 7` together with
the existing explicit config and live gate; a non-one-off lookback override is
rejected. PA's existing `--pull-once` uses the common import for the terminal's
retained events. Both paths use existing deduplication, permanent ownership and
closed/manual/payroll guards. Explicitly opted-out employees remain opted out.

Compare fixed original ID/row-hash cohorts after backfill: adding recovered
events or new completed days is allowed, changing previously closed/manual
days or saved payments/checks is not. Concurrent ordinary user activity is
separate from bridge acceptance and must not be undone. Verify the live normal
worker, its successful scheduled slot, no unresolved SDK fence, queue results
and physical acknowledgement after recovery.

## Tests

Install the existing pinned client development dependencies and the bridge
dependencies, then run from the repository root on Windows:

```powershell
node --test client/zkt-bridge/test/*.test.cjs client/zkt-bridge/linux/test/*.test.cjs
node --test operations/zkt/*.test.mjs operations/zkt/tests/*.test.mjs
```

SDK tests use mocked COM and synthetic TCP packets, never a production terminal.
SQL tests use isolated PGlite with synthetic employees and no Cloud connection.
The exact packaged Windows runtime additionally passes its offline executable
tests before a controlled live serial probe and attendance import.
