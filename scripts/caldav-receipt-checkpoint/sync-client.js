#!/usr/bin/env node

const fs = require('fs');
const path = require('path');

const { DemoCalendarStore } = require('./demo-store');
const { DemoMergeAdapter } = require('./merge-adapter');
const {
    buildSyncCollectionRequest,
    createReceipt,
    buildPreviewPlan,
    createConfirmation,
    getConfirmedPlan,
    applyConfirmedPlan,
} = require('../../backend/modules/caldav/sync/receipt-checkpoint');
const { parseMultistatus, assertWellFormedXml } = require('./xml-codec');
const {
    OLD_TOKEN,
    fixedBadVtodo,
    parseVtodoLite,
    proposeRepair,
} = require('./scenario');

function parseArgs(argv) {
    const args = { _: [] };
    for (let i = 2; i < argv.length; i += 1) {
        const token = argv[i];
        if (token.startsWith('--')) {
            const key = token.slice(2);
            const next = argv[i + 1];
            if (next === undefined || next.startsWith('--')) {
                args[key] = true;
            } else {
                args[key] = next;
                i += 1;
            }
        } else {
            args._.push(token);
        }
    }
    return args;
}

function writeOutput(result, outFile, { silent = false } = {}) {
    const json = JSON.stringify(result, null, 2);
    if (outFile) {
        fs.mkdirSync(path.dirname(path.resolve(outFile)), { recursive: true });
        fs.writeFileSync(outFile, `${json}\n`, 'utf8');
    }
    if (!silent) console.log(json);
}

async function fetchText(url, options) {
    const response = await fetch(url, options);
    const text = await response.text();
    return { status: response.status, headers: response.headers, text };
}

function actionSummary(action) {
    return {
        itemId: action.itemId,
        type: action.type,
        ready: action.ready,
        uid: action.uid || null,
        href: action.href || null,
        decision: action.decision || null,
        reason: action.reason || null,
        planHash: action.planHash || null,
    };
}

function sanitizeLocalTask(task) {
    if (!task) return null;
    return {
        taskId: task.id,
        uid: task.uid,
        name: task.name,
        note: task.note || null,
        status: task.status,
        priority: task.priority,
        updatedAt: task.updatedAt,
        remoteHref: task.remoteHref || null,
        etag: task.etag || null,
    };
}

async function commandReceive(args) {
    const stateFile = path.resolve(args.state);
    const remoteUrl =
        args['remote-url'] || 'http://127.0.0.1:18081/remote/calendar';
    const store = new DemoCalendarStore(stateFile);
    const activeToken = store.getCursor().activeSyncToken || OLD_TOKEN;
    const requestXml = buildSyncCollectionRequest(activeToken);

    // Reproduce the old raw interpolation to record the exact protocol defect.
    const naiveRequest = `<?xml version="1.0" encoding="utf-8" ?>
<D:sync-collection xmlns:D="DAV:">
  <D:sync-token>${activeToken}</D:sync-token>
  <D:sync-level>1</D:sync-level>
</D:sync-collection>`;
    let naiveProof;
    try {
        assertWellFormedXml(naiveRequest);
        naiveProof = { wellFormed: true };
    } catch (error) {
        naiveProof = { wellFormed: false, error: error.message };
    }
    assertWellFormedXml(requestXml);

    const response = await fetchText(remoteUrl, {
        method: 'REPORT',
        headers: {
            'Content-Type': 'application/xml; charset=utf-8',
            Depth: '1',
            Authorization: `Basic ${Buffer.from('demo:demo').toString('base64')}`,
        },
        body: requestXml,
    });

    if (response.status !== 207) {
        throw new Error(
            `Remote REPORT failed with ${response.status}: ${response.text.slice(0, 500)}`
        );
    }

    const parsed = parseMultistatus(response.text);
    const items = parsed.responses.map((responseItem, index) => {
        const fileId = String(responseItem.href || `item-${index + 1}`)
            .split('/')
            .pop()
            .replace(/\.ics$/i, '');
        const id = fileId || `item-${index + 1}`;

        if (String(responseItem.status || '').includes('404')) {
            const localTask = store.getTaskByHref(responseItem.href);
            const syncState = localTask
                ? store.getSyncState(localTask.uid)
                : null;
            const locallyModified = Boolean(
                localTask &&
                syncState?.lastSyncedAt &&
                new Date(localTask.updatedAt).getTime() >
                    new Date(syncState.lastSyncedAt).getTime()
            );

            if (locallyModified) {
                return {
                    id,
                    href: responseItem.href,
                    etag: responseItem.etag,
                    kind: 'delete',
                    status: 'conflict',
                    requiresDecision: true,
                    conflictType: 'remote_deleted_local_modified',
                    change: {
                        action: 'delete',
                        href: responseItem.href,
                        etag: responseItem.etag,
                    },
                    explanation: {
                        code: 'REMOTE_DELETE_LOCAL_MODIFIED',
                        message:
                            'Remote returned 404 while the local task was modified after the last checkpoint.',
                    },
                    localContext: {
                        taskId: localTask.id,
                        uid: localTask.uid,
                        lastSyncedAt: syncState.lastSyncedAt,
                        localUpdatedAt: localTask.updatedAt,
                        localVersion: sanitizeLocalTask(localTask),
                    },
                    remoteVersion: {
                        deleted: true,
                        href: responseItem.href,
                        etag: responseItem.etag,
                    },
                };
            }

            return {
                id,
                href: responseItem.href,
                etag: responseItem.etag,
                kind: 'delete',
                status: 'accepted',
                change: {
                    action: 'delete',
                    href: responseItem.href,
                    etag: responseItem.etag,
                },
                explanation: {
                    code: 'REMOTE_DELETION',
                    message: 'Server reports the resource as deleted (404).',
                },
                localContext: localTask
                    ? { taskId: localTask.id, uid: localTask.uid }
                    : null,
            };
        }

        if (!responseItem.calendarData) {
            return {
                id,
                href: responseItem.href,
                etag: responseItem.etag,
                kind: 'upsert',
                status: 'failed',
                explanation: {
                    code: 'MISSING_CALENDAR_DATA',
                    message:
                        'Report did not include calendar-data and no GET fallback was exercised.',
                },
                remoteVersion: { etag: responseItem.etag },
            };
        }

        try {
            const task = parseVtodoLite(responseItem.calendarData);
            return {
                id,
                href: responseItem.href,
                etag: responseItem.etag,
                kind: 'upsert',
                status: 'accepted',
                change: {
                    action: 'create_or_update',
                    href: responseItem.href,
                    etag: responseItem.etag,
                    task,
                },
                explanation: {
                    code: 'VTODO_EXPLAINED',
                    message: `Parsed VTODO ${task.uid}: ${task.name}`,
                },
                remoteVersion: {
                    etag: responseItem.etag,
                    rawCalendarData: responseItem.calendarData,
                },
            };
        } catch (error) {
            return {
                id,
                href: responseItem.href,
                etag: responseItem.etag,
                kind: 'upsert',
                status: 'failed',
                explanation: {
                    code: error.code || 'TASK_PARSE_FAILED',
                    message: error.message,
                    repairable: error.repairable !== false,
                },
                remoteVersion: {
                    etag: responseItem.etag,
                    rawCalendarData: responseItem.calendarData,
                },
                proposedFix: proposeRepair(responseItem.calendarData),
            };
        }
    });

    const receipt = createReceipt({
        calendarId: store.data.calendar.id,
        remoteCalendarId: 'remote-calendar-demo',
        userId: 'second-client-demo-user',
        requestSyncToken: activeToken,
        nextSyncToken: parsed.syncToken || null,
        requestUrl: remoteUrl,
        requestXml,
        rawReport: response.text,
        responseStatusCode: response.status,
        items,
        protocolChecks: {
            tokenContainsReservedXmlCharacters: /[&<>"']/.test(activeToken),
            naiveRawInterpolation: naiveProof,
            escapedRequestWellFormed: true,
            note: 'The outgoing REPORT body now XML-escapes the opaque sync token.',
        },
    });

    store.saveReceipt(receipt);
    store.appendAudit('receipt_received', `Received checkpoint ${receipt.id}`, {
        receiptId: receipt.id,
        summary: receipt.summary,
        offeredToken: receipt.cursor.offered,
    });

    return {
        command: 'receive',
        ok: true,
        receiptId: receipt.id,
        status: receipt.status,
        summary: receipt.summary,
        cursor: receipt.cursor,
        protocolChecks: receipt.request.protocolChecks,
        items: receipt.items.map((item) => ({
            id: item.id,
            status: item.status,
            kind: item.kind,
            href: item.href,
            explanation: item.explanation,
            proposedFix: item.proposedFix
                ? {
                      changes: item.proposedFix.changes,
                      rationale: item.proposedFix.rationale,
                      correctedPreview: item.proposedFix.correctedRaw,
                  }
                : null,
            localContext: item.localContext,
        })),
    };
}

async function loadReceiptFromArgs(args) {
    const store = new DemoCalendarStore(path.resolve(args.state));
    const receipt = store.getReceipt(
        args.receipt || args['receipt-id'] || null
    );
    return { store, receipt };
}

async function commandPreview(args) {
    const { store, receipt } = await loadReceiptFromArgs(args);
    const plan = args.confirmed
        ? getConfirmedPlan(receipt)
        : buildPreviewPlan(receipt, { useProposedFixes: true });
    const updated = {
        ...receipt,
        status: receipt.status === 'confirmed' ? 'confirmed' : 'previewed',
        preview: plan,
        updatedAt: new Date().toISOString(),
    };
    store.saveReceipt(updated);

    return {
        command: 'preview',
        ok: true,
        receiptId: receipt.id,
        source: plan.source,
        planHash: plan.planHash,
        ready: plan.ready,
        blocking: plan.blocking,
        cursor: plan.cursor,
        actions: plan.actions.map(actionSummary),
        confirmationFingerprint: receipt.confirmation?.fingerprint || null,
        matchesStoredConfirmation: args.confirmed
            ? plan.planHash === receipt.confirmation?.planHash
            : null,
    };
}

function parseDecisionPair(value) {
    const [itemId, decision] = String(value).split('=');
    if (!itemId || !decision) {
        throw new Error(
            `Expected --decision itemId=keep_local|apply_remote, got ${value}`
        );
    }
    return [itemId.trim(), decision.trim()];
}

async function commandConfirm(args) {
    const { store, receipt } = await loadReceiptFromArgs(args);
    const fixes = {};

    if (args['accept-proposed-fix']) {
        const ids = String(args['accept-proposed-fix'])
            .split(',')
            .map((value) => value.trim())
            .filter(Boolean);
        for (const itemId of ids) {
            const item = receipt.items.find(
                (candidate) => candidate.id === itemId
            );
            if (!item?.proposedFix) {
                throw new Error(`No proposed repair for item ${itemId}`);
            }
            fixes[itemId] = {
                rawCalendarData: item.proposedFix.correctedRaw,
                reason: item.proposedFix.rationale,
                changes: item.proposedFix.changes,
            };
        }
    }

    const decisions = {};
    if (args.decision) {
        const values = String(args.decision).split(',').filter(Boolean);
        for (const value of values) {
            const [itemId, decision] = parseDecisionPair(value);
            decisions[itemId] = decision;
        }
    }

    if (args['curated-fix']) {
        const itemIds = String(args['curated-fix'])
            .split(',')
            .map((value) => value.trim())
            .filter(Boolean);
        for (const itemId of itemIds) {
            const item = receipt.items.find(
                (candidate) => candidate.id === itemId
            );
            if (!item) {
                throw new Error(
                    `Cannot apply curated fix to unknown item ${itemId}`
                );
            }
            fixes[itemId] = {
                rawCalendarData: fixedBadVtodo,
                reason: 'Operator reviewed the proposed preview and applied the corrected VTODO.',
                changes: [
                    {
                        field: 'DUE',
                        from: 'NOT-A-VALID-DATE',
                        to: '20261210T090000Z',
                    },
                    {
                        field: 'SUMMARY',
                        from: 'Bad task with unparseable due date',
                        to: 'Recovered bad task after preview correction',
                    },
                ],
            };
        }
    }

    const confirmed = createConfirmation(receipt, {
        fixes,
        decisions,
        confirmedBy: args['confirmed-by'] || 'demo-operator',
        note:
            args.note ||
            'Preview correction and explicit deletion-conflict choice',
    });
    store.saveReceipt(confirmed);
    store.appendAudit(
        'confirmation_created',
        `Confirmed receipt ${confirmed.id}`,
        {
            receiptId: confirmed.id,
            fingerprint: confirmed.confirmation.fingerprint,
            planHash: confirmed.confirmation.planHash,
            fixes: Object.keys(fixes),
            decisions,
        }
    );

    return {
        command: 'confirm',
        ok: true,
        receiptId: confirmed.id,
        status: confirmed.status,
        confirmationId: confirmed.confirmation.id,
        fingerprint: confirmed.confirmation.fingerprint,
        planHash: confirmed.confirmation.planHash,
        fixes: Object.fromEntries(
            Object.entries(confirmed.confirmation.fixes).map(([id, fix]) => [
                id,
                {
                    reason: fix.reason,
                    changes: fix.changes || null,
                    correctedBytes: Buffer.byteLength(fix.rawCalendarData),
                },
            ])
        ),
        decisions: confirmed.confirmation.decisions,
        actions: confirmed.confirmation.actions.map(actionSummary),
    };
}

async function commandRetry(args) {
    const { store, receipt } = await loadReceiptFromArgs(args);
    const adapter = new DemoMergeAdapter(store);
    const result = await applyConfirmedPlan(receipt, adapter, {
        dryRun: Boolean(args['dry-run']),
    });
    const failed = result.application.results.filter(
        (item) => item.status === 'failed'
    );
    if (failed.length > 0) {
        process.exitCode = 1;
    }

    return {
        command: 'retry',
        ok: failed.length === 0,
        dryRun: Boolean(args['dry-run']),
        receiptId: result.receipt.id,
        receiptStatus: result.receipt.status,
        planHash: result.plan.planHash,
        confirmationFingerprint: receipt.confirmation?.fingerprint || null,
        cursor: result.receipt.cursor,
        storeCursor: store.getCursor(),
        application: {
            mode: result.application.mode,
            failedCount: result.application.failedCount,
            cursorCommitted: result.application.cursorCommitted,
            committedToken: result.application.committedToken,
            results: result.application.results.map((item) => ({
                itemId: item.itemId,
                type: item.type,
                status: item.status,
                result: item.result,
                error: item.error || null,
            })),
        },
    };
}

async function commandStatus(args) {
    const store = new DemoCalendarStore(path.resolve(args.state));
    const snapshot = store.snapshotForClient();
    const receipts = store.receiptStore.list().map((receipt) => ({
        id: receipt.id,
        status: receipt.status,
        createdAt: receipt.createdAt,
        updatedAt: receipt.updatedAt,
        summary: receipt.summary,
        cursor: receipt.cursor,
        confirmationFingerprint: receipt.confirmation?.fingerprint || null,
        confirmationPlanHash: receipt.confirmation?.planHash || null,
        application: receipt.application
            ? {
                  mode: receipt.application.mode,
                  planHash: receipt.application.planHash,
                  failedCount: receipt.application.failedCount,
                  cursorCommitted: receipt.application.cursorCommitted,
                  committedToken: receipt.application.committedToken,
              }
            : null,
    }));
    return {
        command: 'status',
        ok: true,
        stateFile: path.resolve(args.state),
        snapshot,
        receipts,
    };
}

async function executeCommand(command, args, { silent = false } = {}) {
    let result;
    switch (command) {
        case 'receive':
            result = await commandReceive(args);
            break;
        case 'preview':
            result = await commandPreview(args);
            break;
        case 'confirm':
            result = await commandConfirm(args);
            break;
        case 'retry':
            result = await commandRetry(args);
            break;
        case 'status':
            result = await commandStatus(args);
            break;
        default:
            throw new Error(
                `Unknown command ${command}. Use receive, preview, confirm, retry or status.`
            );
    }
    writeOutput(result, args.out, { silent });
    return result;
}

async function runCli(argv = process.argv) {
    const args = parseArgs(argv);
    return executeCommand(args._[0], args);
}

if (require.main === module) {
    runCli().catch((error) => {
        console.error(
            JSON.stringify(
                {
                    ok: false,
                    error: error.message,
                    code: error.code || null,
                    details: error.details || null,
                },
                null,
                2
            )
        );
        process.exit(1);
    });
}

module.exports = { executeCommand, runCli, parseArgs };
