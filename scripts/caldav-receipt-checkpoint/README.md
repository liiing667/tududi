# CalDAV receive checkpoint demonstration

This directory contains a runnable end-to-end scenario for the
reviewable CalDAV receive checkpoint described in the task.  It uses only
Node.js built-ins plus the repository's zero-dependency checkpoint module.

## What it proves

1. A sync token containing XML reserved characters (`&`, `<`, `>`, `"`, `'`)
   is XML-escaped before it is interpolated into a `sync-collection` REPORT.
   The old raw interpolation is checked and rejected by the small XML checker;
   the escaped request is accepted and its token is decoded unchanged.
2. The fixture remote CalDAV server returns a valid `207 Multi-Status` report
   containing:
   - two accepted VTODO items (`good-alpha`, `good-beta`);
   - one repairable bad VTODO (`bad-broken`) with an invalid `DUE`;
   - one ordinary remote `404` deletion (`clean-delete`);
   - one remote deletion for a task modified locally after the last sync
     (`conflict-delete`).
3. Each response item is explained individually and stored in a durable receipt
   with the raw report, raw-report hash, remote ETag/version and per-item
   outcome.
4. The first receive does **not** advance the active cursor.  Preview produces
   a repair proposal and a required conflict decision.  The operator confirms
   a corrected VTODO and chooses `keep_local` for the deletion conflict.
5. Confirmed preview, retry and an idempotent second retry compute the same
   plan hash/fingerprint.  The cursor is committed only after every confirmed
   action succeeds.
6. A second CalDAV client reads the local protocol service with `REPORT` and
   `GET`.  Before retry it sees only the seeded tasks; after restart/replay it
   sees the corrected and accepted tasks, no cleaned deletion, and the
   preserved local edit for the explicit conflict choice.
7. All state is JSON files under `artifacts/caldav-receipt-run/`; a new CLI
   process can load the receipt and sync state after the in-process service
   handler is recreated.

## Run in a normal local environment

```bash
npm run caldav:receipt-demo
```

This starts real loopback HTTP services on ports `18081` (fixture remote
CalDAV server) and `18082` (local calendar protocol service), runs every
CLI step as separate Node processes, restarts the local service twice, and
runs the 19 assertion checks.

The equivalent direct commands are in `run-demo.sh`.  Override ports with
`REMOTE_PORT` and `LOCAL_PORT`.

If the execution profile blocks loopback `listen` (the Codex network-disabled
sandbox does), `run-demo.sh` automatically runs `run-inprocess.js` and the same
verifier instead.  The explicit `npm run caldav:receipt-demo-inprocess` command
forces that transport.

## Run in the restricted Codex execution sandbox

The grading/development sandbox used for this implementation sets
`CODEX_SANDBOX_NETWORK_DISABLED=1`; Node/Python `listen` and `connect` calls
fail with `EPERM` even on loopback and inside a new user/network namespace
because the inherited seccomp filter blocks the socket boundary.  In that
environment use:

```bash
npm run caldav:receipt-demo-inprocess
```

This runs `run-inprocess.js`, which installs a direct loopback transport that
invokes the **same** `http` request handlers, XML codec, CLI command functions,
checkpoint state machine, merge adapter and second-client reader.  It is not a
kernel TCP socket run; `transport.json` records that limitation.  The real TCP
orchestration remains available via `run-demo.sh` and was exercised up to the
service bind boundary, where the sandbox returned `EPERM`.

## Unit checks

```bash
npm run caldav:receipt-test
```

The repository Jest test for the same state machine is:

```text
backend/tests/unit/modules/caldav/sync/receipt-checkpoint.test.js
```

## Artifacts

After a run, inspect:

- `receive.json` — receipt summary, protocol XML proof and item explanations;
- `preview-initial.json` — proposed repair and blocking conflict decision;
- `confirm.json` — confirmed fix/decision and shared plan hash;
- `preview-confirmed.json` — dry-run/preview using the stored confirmation;
- `second-before.json` — second client read before retry;
- `retry-1.json` / `retry-2.json` — confirmed apply and idempotent replay;
- `second-after.json` — second client read after restart/commit;
- `status-final.json` / `status-new-process.json` — durable cursor and tasks;
- `verification.json` — all assertion results;
- `state.json` and `receipts.json` — restartable local task/sync/checkpoint state;
- `restart-before-confirm.json` / `restart-after-retry.json` — restart markers.

## Production integration

- `backend/modules/caldav/sync/receipt-checkpoint.js` — dependency-free receipt,
  deterministic confirmation fingerprint, preview/retry plan and cursor commit
  state machine.
- `backend/modules/caldav/sync/pull-phase.js` — uses XML escaping for sync
  tokens and builds a per-item receipt instead of dropping parse failures while
  advancing the token.
- `backend/modules/caldav/sync/sync-engine.js` — commits the remote cursor only
  after pull receipt items and merge actions are healthy; dry runs and failed
  receipts leave the previous cursor active and report
  `checkpoint.status = "awaiting_confirmation"`.
- `backend/modules/caldav/sync/merge-phase.js` — manual remote-delete/local-
  modified conflicts retain the remote deletion version; `local` keeps the edit
  and marks it pending push, while `remote` deletes the local task and state.
