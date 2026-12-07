#!/usr/bin/env node

const fs = require('fs');
const path = require('path');
const {
    sha256,
} = require('../../backend/modules/caldav/sync/receipt-checkpoint');
const { OLD_TOKEN, NEXT_TOKEN } = require('./scenario');

function parseArgs(argv) {
    const args = {};
    for (let i = 2; i < argv.length; i += 1) {
        if (argv[i].startsWith('--')) {
            const key = argv[i].slice(2);
            args[key] =
                argv[i + 1] && !argv[i + 1].startsWith('--')
                    ? argv[i + 1]
                    : true;
            if (args[key] !== true) i += 1;
        }
    }
    return args;
}

function main() {
    const args = parseArgs(process.argv);
    const runDir = path.resolve(
        args['run-dir'] ||
            path.join(__dirname, '../../../artifacts/caldav-receipt-run')
    );
    const readJson = (name) =>
        JSON.parse(fs.readFileSync(path.join(runDir, name), 'utf8'));
    const checks = [];
    const check = (name, condition, detail = null) => {
        checks.push({ name, ok: Boolean(condition), detail: detail ?? null });
    };

    const state = readJson('state.json');
    const receiptsDoc = readJson('receipts.json');
    const receive = readJson('receive.json');
    const previewInitial = readJson('preview-initial.json');
    const confirm = readJson('confirm.json');
    const previewConfirmed = readJson('preview-confirmed.json');
    const beforeClient = readJson('second-before.json');
    const retry1 = readJson('retry-1.json');
    const retry2 = readJson('retry-2.json');
    const afterClient = readJson('second-after.json');
    const statusFinal = readJson('status-final.json');
    const statusAfterRestart = readJson('status-after-restart.json');
    const restartBefore = readJson('restart-before-confirm.json');
    const restartAfter = readJson('restart-after-retry.json');

    const receipt =
        receiptsDoc.receipts.find((item) => item.id === receive.receiptId) ||
        receiptsDoc.receipts[receiptsDoc.receipts.length - 1];

    // Protocol reception and XML reserved-character regression.
    check(
        'naive raw token interpolation is not well-formed XML',
        receive.protocolChecks.naiveRawInterpolation.wellFormed === false,
        receive.protocolChecks.naiveRawInterpolation
    );
    check(
        'escaped REPORT request is well-formed and retains opaque token semantics',
        receive.protocolChecks.escapedRequestWellFormed === true &&
            receipt.request.requestXml.includes('&lt;reserved&gt;') &&
            receipt.request.syncToken === OLD_TOKEN,
        {
            requestToken: receipt.request.syncToken,
            requestXml: receipt.request.requestXml,
        }
    );
    check(
        'raw report and per-item explanations are retained',
        receipt.response.rawXml &&
            receipt.response.rawXmlSha256 === sha256(receipt.response.rawXml) &&
            receipt.response.rawXml.includes('bad-broken.ics') &&
            receipt.response.rawXml.includes('DUE:NOT-A-VALID-DATE') &&
            receipt.items.length === 5,
        {
            rawSha256: receipt.response.rawXmlSha256,
            itemCount: receipt.items.length,
        }
    );
    check(
        'initial receipt separates accepted, repairable failure and deletion conflict',
        receipt.summary.total === 5 &&
            receipt.summary.accepted === 3 &&
            receipt.summary.failed === 1 &&
            receipt.summary.conflicts === 1 &&
            receipt.summary.repairRequired === 1 &&
            receipt.summary.decisionRequired === 1,
        receipt.summary
    );

    // Cursor is not advanced by the partial first receive.
    check(
        'active cursor remains the reserved-character old token before confirmation',
        statusAfterRestart.snapshot.cursor.activeSyncToken === OLD_TOKEN &&
            receive.cursor.committed === false &&
            receipt.cursor.before === OLD_TOKEN &&
            receipt.cursor.offered === NEXT_TOKEN &&
            receipt.cursor.committed === true,
        {
            activeAtRestart: statusAfterRestart.snapshot.cursor.activeSyncToken,
            receivedCursor: receive.cursor,
            finalReceiptCursor: receipt.cursor,
        }
    );

    // Preview and confirmation are the single source for retry.
    check(
        'initial preview exposes the proposed repair and required conflict decision',
        previewInitial.ready === false &&
            previewInitial.blocking.some(
                (blocking) =>
                    blocking.itemId === 'conflict-delete' &&
                    blocking.type === 'decision_required'
            ) &&
            previewInitial.actions.some(
                (action) =>
                    action.itemId === 'bad-broken' &&
                    action.type === 'repair_and_upsert'
            ),
        { ready: previewInitial.ready, blocking: previewInitial.blocking }
    );
    check(
        'confirmation records corrected failed item and explicit local-keep choice',
        confirm.ok === true &&
            confirm.fixes['bad-broken'] &&
            confirm.decisions['conflict-delete'] === 'keep_local' &&
            receipt.confirmation?.fixes[
                'bad-broken'
            ]?.rawCalendarData?.includes('UID:bad-task-001') &&
            receipt.confirmation.fixes['bad-broken'].rawCalendarData.includes(
                'DUE:20261210T090000Z'
            ),
        confirm
    );
    check(
        'confirmed preview, confirmation and both retries share one plan hash/fingerprint',
        previewConfirmed.matchesStoredConfirmation === true &&
            previewConfirmed.planHash === confirm.planHash &&
            retry1.planHash === confirm.planHash &&
            retry2.planHash === confirm.planHash &&
            retry1.confirmationFingerprint === confirm.fingerprint &&
            retry2.confirmationFingerprint === confirm.fingerprint,
        {
            confirmation: confirm.planHash,
            preview: previewConfirmed.planHash,
            retry1: retry1.planHash,
            retry2: retry2.planHash,
        }
    );

    // Dry/preview reads must not commit changes.
    const beforeUids = beforeClient.report.items.map((item) => item.uid);
    check(
        'second client before retry sees only seeded local tasks',
        beforeClient.report.status === 207 &&
            beforeUids.includes('clean-delete') &&
            beforeUids.includes('conflict-delete') &&
            !beforeUids.includes('good-alpha') &&
            !beforeUids.includes('good-beta') &&
            !beforeUids.includes('bad-task-001') &&
            beforeClient.gets['clean-delete'].status === 200 &&
            beforeClient.gets['bad-task-001'].status === 404,
        beforeClient.report.items
    );
    check(
        'preview/confirmation did not mutate the local task store or cursor',
        statusAfterRestart.snapshot.cursor.activeSyncToken === OLD_TOKEN &&
            !statusAfterRestart.snapshot.tasks.some((task) =>
                ['good-alpha', 'good-beta', 'bad-task-001'].includes(task.uid)
            ) &&
            statusAfterRestart.snapshot.tasks.some(
                (task) => task.uid === 'clean-delete'
            ) &&
            statusAfterRestart.snapshot.tasks.some(
                (task) => task.uid === 'conflict-delete'
            ) &&
            beforeClient.gets['good-alpha'].status === 404 &&
            beforeClient.gets['bad-task-001'].status === 404,
        {
            cursor: statusAfterRestart.snapshot.cursor.activeSyncToken,
            taskUids: statusAfterRestart.snapshot.tasks.map((task) => task.uid),
            beforeGets: beforeClient.gets,
        }
    );

    // Retry applies exactly the confirmed plan and commits the next cursor.
    check(
        'first and idempotent retry apply all confirmed actions without failures',
        retry1.ok === true &&
            retry1.application.failedCount === 0 &&
            retry1.application.cursorCommitted === true &&
            retry1.application.committedToken === NEXT_TOKEN &&
            retry2.ok === true &&
            retry2.application.failedCount === 0 &&
            retry2.application.cursorCommitted === true,
        {
            retry1: retry1.application,
            retry2: { failedCount: retry2.application.failedCount },
        }
    );
    check(
        'receipt reaches applied state and records committed reserved-character cursor',
        receipt.status === 'applied' &&
            receipt.cursor.committed === true &&
            receipt.application.committedToken === NEXT_TOKEN &&
            state.cursor.activeSyncToken === NEXT_TOKEN &&
            state.cursor.lastCommittedSyncToken === NEXT_TOKEN,
        {
            receiptStatus: receipt.status,
            receiptCursor: receipt.cursor,
            stateCursor: state.cursor,
        }
    );

    check(
        'corrected bad task and good tasks are merged locally',
        state.tasks['good-alpha']?.name === 'Good remote task alpha' &&
            state.tasks['good-beta']?.name === 'Good remote task beta' &&
            state.tasks['bad-task-001']?.name ===
                'Recovered bad task after preview correction' &&
            state.syncStates['bad-task-001']?.syncStatus === 'synced',
        Object.fromEntries(
            Object.entries(state.tasks).map(([uid, task]) => [uid, task.name])
        )
    );
    check(
        'ordinary remote deletion removes the local task and sync state',
        state.tasks['clean-delete'] === undefined &&
            state.syncStates['clean-delete'] === undefined,
        {
            tasks: Object.keys(state.tasks),
            states: Object.keys(state.syncStates),
        }
    );
    check(
        'explicit keep-local choice preserves the modified task and marks push pending',
        state.tasks['conflict-delete']?.name ===
            'Local edit — keep this version' &&
            state.tasks['conflict-delete']?.conflictDecision === 'keep_local' &&
            state.syncStates['conflict-delete']?.syncStatus ===
                'pending_push' &&
            state.syncStates['conflict-delete']?.remoteHref === null &&
            state.syncStates['conflict-delete']?.confirmationId ===
                confirm.confirmationId,
        state.syncStates['conflict-delete']
    );

    // A real second CalDAV client reads the same committed result after restart.
    const afterUids = afterClient.report.items.map((item) => item.uid);
    check(
        'second client REPORT reads all merged tasks after service restart',
        afterClient.report.status === 207 &&
            afterUids.includes('good-alpha') &&
            afterUids.includes('good-beta') &&
            afterUids.includes('bad-task-001') &&
            afterUids.includes('conflict-delete') &&
            !afterUids.includes('clean-delete') &&
            afterClient.report.items.find((item) => item.uid === 'bad-task-001')
                ?.summary === 'Recovered bad task after preview correction',
        afterClient.report.items
    );
    check(
        'second client GET verifies correction, deletion and preserved local edit',
        afterClient.gets['good-alpha'].status === 200 &&
            afterClient.gets['good-beta'].status === 200 &&
            afterClient.gets['bad-task-001'].status === 200 &&
            afterClient.gets['bad-task-001'].bodyIncludesRecovered === true &&
            afterClient.gets['clean-delete'].status === 404 &&
            afterClient.gets['conflict-delete'].status === 200 &&
            afterClient.gets['conflict-delete'].summary ===
                'Local edit — keep this version',
        afterClient.gets
    );
    check(
        'final sync status exposes durable cursor, states and receipt',
        statusFinal.ok === true &&
            statusFinal.snapshot.cursor.activeSyncToken === NEXT_TOKEN &&
            statusFinal.snapshot.tasks.length === 4 &&
            statusFinal.receipts.some(
                (item) =>
                    item.id === receive.receiptId && item.status === 'applied'
            ),
        {
            cursor: statusFinal.snapshot.cursor,
            taskCount: statusFinal.snapshot.tasks.length,
        }
    );

    const tcpRestarted = (marker) =>
        Number.isInteger(marker.previousPid) &&
        Number.isInteger(marker.pid) &&
        marker.pid !== marker.previousPid;
    const loopbackRestarted = (marker) =>
        marker.transport === 'in-process-loopback' &&
        Number.isInteger(marker.generation) &&
        marker.generation > marker.previousGeneration;
    const restarted = (marker) =>
        tcpRestarted(marker) || loopbackRestarted(marker);
    check(
        'local protocol service was restarted before confirmation and after retry',
        restartBefore.label === 'restart-before-confirm.json' &&
            restartAfter.label === 'restart-after-retry.json' &&
            restarted(restartBefore) &&
            restarted(restartAfter) &&
            (loopbackRestarted(restartBefore) ===
                loopbackRestarted(restartAfter) ||
                tcpRestarted(restartBefore) === tcpRestarted(restartAfter)),
        { restartBefore, restartAfter }
    );

    const ok = checks.every((checkItem) => checkItem.ok);
    const result = {
        ok,
        runDir,
        checkedAt: new Date().toISOString(),
        summary: {
            total: checks.length,
            passed: checks.filter((item) => item.ok).length,
            failed: checks.filter((item) => !item.ok).length,
        },
        checks,
    };
    if (args.out) {
        fs.mkdirSync(path.dirname(path.resolve(args.out)), { recursive: true });
        fs.writeFileSync(
            args.out,
            `${JSON.stringify(result, null, 2)}\n`,
            'utf8'
        );
    }
    console.log(JSON.stringify(result, null, 2));
    if (!ok) process.exitCode = 1;
}

main();
