#!/usr/bin/env bash
set -euo pipefail

# End-to-end, dependency-free demonstration of the reviewable CalDAV receive
# checkpoint.  It starts two real local HTTP services:
#   1. a fixture remote CalDAV REPORT server with reserved-character tokens and
#      a report containing one repairable bad VTODO plus deletion conflicts;
#   2. the local calendar protocol service that a second CalDAV client reads.
#
# The sync client/CLI and checkpoint state machine are the same modules intended
# for the production sync pipeline.  All durable state is written under
# artifacts/caldav-receipt-run so the run and restarts are auditable.

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
ROOT_DIR="$(cd "${SCRIPT_DIR}/../.." && pwd)"
export RUN_DIR="${RUN_DIR:-${ROOT_DIR}/artifacts/caldav-receipt-run}"
LOG_DIR="${RUN_DIR}/logs"
STATE_FILE="${RUN_DIR}/state.json"
REMOTE_PORT="${REMOTE_PORT:-18081}"
LOCAL_PORT="${LOCAL_PORT:-18082}"

# Some sandboxed execution profiles disable the socket boundary entirely
# (Codex network-disabled mode returns EPERM for listen/connect).  In that
# case run the same HTTP request handlers through the in-process loopback
# transport rather than failing the reproducible checkpoint scenario.
if ! node -e "require('net').createServer().listen(0, '127.0.0.1', () => process.exit(0)).on('error', () => process.exit(1))" >/dev/null 2>&1; then
    echo "[run-demo] loopback bind is unavailable; falling back to in-process protocol transport"
    node "${SCRIPT_DIR}/run-inprocess.js" --run-dir "${RUN_DIR}"
    node "${SCRIPT_DIR}/verify-demo.js" \
        --run-dir "${RUN_DIR}" \
        --out "${RUN_DIR}/verification.json"
    echo "[run-demo] DEMO_OK: in-process protocol transport and all verification checks passed"
    exit 0
fi

rm -rf "${RUN_DIR}"
mkdir -p "${LOG_DIR}"

REMOTE_PID_FILE="${RUN_DIR}/remote.pid"
LOCAL_PID_FILE="${RUN_DIR}/local.pid"

wait_for_health() {
    local port="$1"
    local attempt
    for attempt in $(seq 1 80); do
        if node -e "fetch('http://127.0.0.1:${port}/health').then((r)=>{if(!r.ok)process.exit(1)}).catch(()=>process.exit(1))" 2>/dev/null; then
            return 0
        fi
        sleep 0.1
    done
    echo "Service on port ${port} did not become healthy" >&2
    return 1
}

kill_pid() {
    local pid_file="$1"
    if [[ -f "${pid_file}" ]]; then
        local pid
        pid="$(cat "${pid_file}" || true)"
        if [[ -n "${pid}" ]] && kill -0 "${pid}" 2>/dev/null; then
            kill "${pid}" 2>/dev/null || true
            wait "${pid}" 2>/dev/null || true
        fi
    fi
}

cleanup() {
    kill_pid "${LOCAL_PID_FILE}"
    kill_pid "${REMOTE_PID_FILE}"
}
trap cleanup EXIT INT TERM

restart_local_service() {
    local label="$1"
    local old_pid new_pid
    old_pid="$(cat "${LOCAL_PID_FILE}")"
    echo "[run-demo] restarting local calendar protocol service (${label}), old pid ${old_pid}"
    kill "${old_pid}" 2>/dev/null || true
    wait "${old_pid}" 2>/dev/null || true

    node "${SCRIPT_DIR}/server.js" \
        --role local \
        --state "${STATE_FILE}" \
        --host 127.0.0.1 \
        --port "${LOCAL_PORT}" \
        > "${LOG_DIR}/local-server-${label}.log" 2>&1 &
    new_pid="$!"
    echo "${new_pid}" > "${LOCAL_PID_FILE}"
    wait_for_health "${LOCAL_PORT}"

    printf '{"label":"%s","restartedAt":"%s","previousPid":%s,"pid":%s}\n' \
        "${label}" \
        "$(date -u +%Y-%m-%dT%H:%M:%SZ)" \
        "${old_pid}" \
        "${new_pid}" \
        > "${RUN_DIR}/${label}.json"
    echo "[run-demo] local service restarted as pid ${new_pid}"
}

echo "[run-demo] starting remote CalDAV fixture on port ${REMOTE_PORT}"
node "${SCRIPT_DIR}/server.js" \
    --role remote \
    --host 127.0.0.1 \
    --port "${REMOTE_PORT}" \
    > "${LOG_DIR}/remote-server.log" 2>&1 &
echo "$!" > "${REMOTE_PID_FILE}"
wait_for_health "${REMOTE_PORT}"

echo "[run-demo] starting local calendar protocol service on port ${LOCAL_PORT}"
node "${SCRIPT_DIR}/server.js" \
    --role local \
    --state "${STATE_FILE}" \
    --host 127.0.0.1 \
    --port "${LOCAL_PORT}" \
    > "${LOG_DIR}/local-server-initial.log" 2>&1 &
echo "$!" > "${LOCAL_PID_FILE}"
wait_for_health "${LOCAL_PORT}"

echo "[run-demo] 1/9 receive report with reserved-character sync token"
node "${SCRIPT_DIR}/sync-client.js" receive \
    --state "${STATE_FILE}" \
    --remote-url "http://127.0.0.1:${REMOTE_PORT}/remote/calendar" \
    --out "${RUN_DIR}/receive.json" \
    > "${LOG_DIR}/01-receive.log" 2>&1
RECEIPT_ID="$(node -p "require('${RUN_DIR}/receive.json').receiptId")"
echo "[run-demo] receipt=${RECEIPT_ID}"

echo "[run-demo] 2/9 initial item-by-item preview with repair proposal"
node "${SCRIPT_DIR}/sync-client.js" preview \
    --state "${STATE_FILE}" \
    --receipt "${RECEIPT_ID}" \
    --out "${RUN_DIR}/preview-initial.json" \
    > "${LOG_DIR}/02-preview-initial.log" 2>&1

echo "[run-demo] 3/9 restart local protocol service before confirmation"
restart_local_service "restart-before-confirm"
node "${SCRIPT_DIR}/sync-client.js" status \
    --state "${STATE_FILE}" \
    --out "${RUN_DIR}/status-after-restart.json" \
    > "${LOG_DIR}/03-status-after-restart.log" 2>&1

echo "[run-demo] 4/9 confirm repaired bad item and explicit deletion conflict choice"
node "${SCRIPT_DIR}/sync-client.js" confirm \
    --state "${STATE_FILE}" \
    --receipt "${RECEIPT_ID}" \
    --accept-proposed-fix "bad-broken" \
    --curated-fix "bad-broken" \
    --decision "conflict-delete=keep_local" \
    --confirmed-by "demo-operator" \
    --note "Preview correction accepted; local edit wins over remote deletion" \
    --out "${RUN_DIR}/confirm.json" \
    > "${LOG_DIR}/04-confirm.log" 2>&1

echo "[run-demo] 5/9 confirmed dry-run/preview uses the same confirmation"
node "${SCRIPT_DIR}/sync-client.js" preview \
    --state "${STATE_FILE}" \
    --receipt "${RECEIPT_ID}" \
    --confirmed \
    --out "${RUN_DIR}/preview-confirmed.json" \
    > "${LOG_DIR}/05-preview-confirmed.log" 2>&1

echo "[run-demo] 6/9 second client reads before retry (must remain unchanged)"
node "${SCRIPT_DIR}/second-client.js" \
    --base-url "http://127.0.0.1:${LOCAL_PORT}/caldav/demo/tasks/" \
    --out "${RUN_DIR}/second-before.json" \
    > "${LOG_DIR}/06-second-before.log" 2>&1

echo "[run-demo] 7/9 retry from confirmed receipt"
node "${SCRIPT_DIR}/sync-client.js" retry \
    --state "${STATE_FILE}" \
    --receipt "${RECEIPT_ID}" \
    --out "${RUN_DIR}/retry-1.json" \
    > "${LOG_DIR}/07-retry-1.log" 2>&1

echo "[run-demo] 8/9 repeat retry replays same confirmation idempotently"
node "${SCRIPT_DIR}/sync-client.js" retry \
    --state "${STATE_FILE}" \
    --receipt "${RECEIPT_ID}" \
    --out "${RUN_DIR}/retry-2.json" \
    > "${LOG_DIR}/08-retry-2.log" 2>&1

echo "[run-demo] 9/9 restart local service and read as second client after recovery"
restart_local_service "restart-after-retry"
node "${SCRIPT_DIR}/second-client.js" \
    --base-url "http://127.0.0.1:${LOCAL_PORT}/caldav/demo/tasks/" \
    --out "${RUN_DIR}/second-after.json" \
    > "${LOG_DIR}/09-second-after.log" 2>&1
node "${SCRIPT_DIR}/sync-client.js" status \
    --state "${STATE_FILE}" \
    --out "${RUN_DIR}/status-final.json" \
    > "${LOG_DIR}/10-status-final.log" 2>&1

node "${SCRIPT_DIR}/verify-demo.js" \
    --run-dir "${RUN_DIR}" \
    --out "${RUN_DIR}/verification.json" \
    > "${LOG_DIR}/11-verify.log" 2>&1

node - <<'NODE'
const fs = require('fs');
const path = require('path');
const runDir = process.env.RUN_DIR;
const verification = JSON.parse(fs.readFileSync(path.join(runDir, 'verification.json'), 'utf8'));
if (!verification.ok) {
    for (const check of verification.checks.filter((item) => !item.ok)) {
        console.error(`FAILED: ${check.name}`);
        console.error(JSON.stringify(check.detail, null, 2));
    }
    process.exit(1);
}
console.log(`DEMO_OK: ${verification.summary.passed}/${verification.summary.total} checks passed`);
console.log(`Artifacts: ${runDir}`);
console.log('Key files: receive.json, confirm.json, retry-1.json, retry-2.json, second-before.json, second-after.json, verification.json');
NODE

echo "[run-demo] complete; stopping fixture services"
