# PA Linux bridge reliability

The single PA worker accepts operator commands around the clock. It checks
the queue on startup, Realtime subscription, broadcast and fallback poll.
Manual attendance pulls run in that queue and leave scheduled slots untouched.
Employee integration commands retain their existing proof and claim checks.

The independent PA clock service can use the terminal for the first five
minutes of a spring or autumn offset change. Queue claims pause before the
change for the configured command deadline plus a 30-second claim allowance.
They resume after that five-minute window and the 90-second systemd completion
allowance. Commands stay pending and the worker rechecks every 30 seconds.

## Attendance

Automatic pulls run at 08:00 and 20:00 New York time. The existing
`BRIDGE_ACTIVE_START_HOUR` and `BRIDGE_ACTIVE_END_HOUR` settings restrict
scheduled work and retries to 08:00 through 20:59 by default. An overnight
restart reads the queue immediately and arms the next morning's timer.

`attendance-schedule.cjs` records a slot only after the full SDK read, all import
batches and `process_zkt_attendance_to_work_logs` succeed. A missed morning slot
is caught up when the bridge starts later that day. Errors retry after 30 seconds,
with exponential backoff capped at five minutes. Accepted slots survive restart;
raw-event replay remains idempotent through the existing import RPCs. Partial
node-zklib reads are failures, never successful empty/partial imports.

The timer only wakes the existing serialized bridge loop. A command deadline
does not cancel an SDK operation: the loop waits for it to settle before another
SDK call or retry. Supabase HTTP calls have a 30-second abort deadline. SIGTERM
stops new work and drains the active operation so its cleanup can re-enable the
reader before exit; the systemd stop timeout must allow that drain.

The default durable clock state is `.attendance-schedule.json`, or an absolute
`ZKT_ATTENDANCE_STATE_FILE` configured by the operator. It contains only slot and
retry metadata. Its atomic temporary files and resulting file are mode 0600 on
Linux; state history is bounded by the shared scheduler.

## Employee enabled state

`identity-operation.cjs` claims the existing `claim_employee_integration` RPC,
then uses the read-only, service-role-only `validate_zkt_integration_claim` RPC
with that exact operation ID, claim nonce and device key. It rechecks the employment
period, retained number, immutable principal, device mapping and absence of another
active owner before SDK, before the account write and before accepting the saved
physical proof. Protected guard tables keep their existing SELECT restrictions;
the Linux worker never reads them directly. Payload identifiers do not authorize
a terminal write. The reviewed validation RPC supplies
`disableOwnershipVerified`; without that proof a target may only acknowledge a
complete physical absence. An existing unmapped user is never disabled.

For mapped TCP accounts, the module reads the complete 72-byte inventory and
stable device user counts. It changes only bit 0 at byte offset 2, retaining all
other account bytes, including UID, privilege, password, card, group and
timezones. There are no delete-user or biometric-template commands. Command ACK,
serial before/after and a second full inventory must agree. An already correct
state needs no account write. The reader is temporarily locked only for mapped
state changes and is re-enabled in `finally`; absence-only and already-correct
state inspections do not pause it. UDP or an unsupported/partial inventory fails closed. Names are read
as UTF-8 and compared conservatively as an additional check, never ownership
proof. Activation of a missing account requires the existing verified-assignment
sync workflow first.

The packet format and E0 meaning are documented in the reviewed
[user-data protocol](https://github.com/adrobinoga/zk-protocol/blob/master/sections/data-user.md#read-all-user-ids)
and independently represented by
[the zkteco-proto user type](https://docs.rs/zkteco-proto/latest/zkteco_proto/records/user/struct.User.html).
The exact pinned `node-zklib@1.3.0` TCP reader and ACK layout were inspected.
User counts are read directly from the checked statistics ACK at offset 24;
optional log-capacity bytes from the SDK's fragile `getInfo()` are not required.
The pinned SDK can consume a trailing ACK from an earlier buffered read as the
next control response. An identity-connection-only adapter assembles complete
TCP frames across fragmented/coalesced reads and idle periods, then requires the
exact session and wire reply ID for control commands. Stale replies and real-time
events cannot acknowledge a count, write, refresh or unlock. Buffer bounds and
deadlines fail closed. The legacy buffered user-transfer parser remains in use;
its complete count, record sizes, identifiers, unchanged bytes and serial are
verified separately. Real writes also require `CMD_REFRESHDATA` acknowledgement
before readback and unlocking; absent/already-correct accounts do no refresh.

Physical proof is atomically saved to `.integration-proof.json` (or
`ZKT_INTEGRATION_PROOF_FILE`) before reporting success to the database. The private
0600 journal retains the exact claim token and hashes/counts, without raw account
bytes, passwords or biometric data. A lost finish response or restart retries
that exact database acknowledgement and queue completion without repeating SDK
work. A pre-write failure similarly retains a negative acknowledgement if the
database is temporarily unavailable, leaving the employee number reserved.
Database-only acknowledgement recovery may run outside terminal working hours;
it does not open an SDK socket. The journal is removed only after the database
result and command queue agree. Do not delete an unresolved journal or clear its
claim by hand.

An in-flight intent is persisted before opening the identity SDK operation. A
hard stop or any unverified outcome after an attempted account write fences SDK work after
restart instead of guessing that the write failed. That uncertain state requires
operator inspection; it never produces a successful acknowledgement or releases
the number automatically. Queue claims compare the exact pending status and
completion compares the owned `picked_at` token. A losing worker does no SDK work.
Pending proof reconciliation stops queue draining until its acknowledgement is
settled. PA also accepts legacy `pending` rows only when their payload targets PA.

## Verification and deployment

Run `npm test` here, plus the shared scheduler and existing bridge tests from the
parent directory. These tests use synthetic SDK packets and fake network/database
adapters; they never contact a terminal, Cloud database or employee account.

The PA runtime deployment consists of `bridge.cjs`, `common-import.cjs`,
`attendance-schedule.cjs` and `identity-operation.cjs`. Dependencies and lockfile
versions are unchanged. Keep the existing `.env`, dependency directory and both
durable journal paths across updates. Stop the original service gracefully before
replacing code; start only one worker. Verify the reviewed claim RPC is installed
before dispatching employee enabled-state operations. Physical acceptance and
attendance backfill are separate operator-controlled rollout steps.
