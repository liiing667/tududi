const crypto = require('crypto');

/**
 * Durable, reviewable receive checkpoint for CalDAV sync.
 *
 * The ordinary pull parser intentionally keeps processing every response item:
 * one malformed VTODO must not discard the rest of a multi-item report.  The
 * checkpoint layer turns that per-item outcome into a receipt, keeps the raw
 * report and remote versions, and only lets the caller advance the stored sync
 * cursor after a confirmation plan has been applied successfully.
 *
 * This module is deliberately dependency-free so the same state machine can be
 * exercised by the standalone local protocol demonstration and by the
 * Sequelize-backed application code.
 */

const XML_ESCAPE_MAP = {
    '&': '&amp;',
    '<': '&lt;',
    '>': '&gt;',
    '"': '&quot;',
    "'": '&apos;',
};

const RECEIPT_STATUSES = Object.freeze([
    'received',
    'previewed',
    'confirmed',
    'applying',
    'applied',
    'failed',
    'superseded',
]);

const ITEM_STATUSES = Object.freeze([
    'accepted',
    'failed',
    'conflict',
    'skipped',
]);

const CONFLICT_DECISIONS = Object.freeze({
    KEEP_LOCAL: 'keep_local',
    APPLY_REMOTE_DELETION: 'apply_remote',
});

class ReceiptCheckpointError extends Error {
    constructor(
        message,
        { code = 'RECEIPT_CHECKPOINT_ERROR', status = 409, details = null } = {}
    ) {
        super(message);
        this.name = 'ReceiptCheckpointError';
        this.code = code;
        this.status = status;
        this.details = details;
    }
}

function escapeXmlText(value) {
    if (value === null || value === undefined) {
        return '';
    }
    return String(value).replace(
        /[&<>"']/g,
        (character) => XML_ESCAPE_MAP[character]
    );
}

// XML attribute values use the same escaping as element text; quotes are
// escaped in case a token is interpolated into an attribute in a caller.
const escapeXmlAttribute = escapeXmlText;

/**
 * Build a RFC 6578 sync-collection REPORT body.  The sync token is opaque to
 * the client and may contain every Unicode/XML character, including &, < and >
 * (test tokens deliberately do).  Interpolating it raw produced a report that
 * no XML parser could read and made the failure look like a protocol/server
 * problem.
 */
function buildSyncCollectionRequest(syncToken, { syncLevel = 1 } = {}) {
    return `<?xml version="1.0" encoding="utf-8" ?>
<D:sync-collection xmlns:D="DAV:">
  <D:sync-token>${escapeXmlText(syncToken)}</D:sync-token>
  <D:sync-level>${Number(syncLevel) || 1}</D:sync-level>
  <D:prop>
    <D:getetag/>
    <D:getcontenttype/>
  </D:prop>
</D:sync-collection>`;
}

function createReceiptId() {
    return `rcpt_${Date.now().toString(36)}_${crypto.randomBytes(10).toString('hex')}`;
}

function createConfirmationId() {
    return `conf_${Date.now().toString(36)}_${crypto.randomBytes(8).toString('hex')}`;
}

function sha256(value) {
    return crypto.createHash('sha256').update(String(value)).digest('hex');
}

/**
 * Deterministic JSON canonicalization for confirmation fingerprints.  The hash
 * must cover exactly the fixes/decisions that the retry and dry-run paths use.
 */
function canonicalJson(value) {
    if (value === null || typeof value !== 'object') {
        return JSON.stringify(value ?? null);
    }
    if (Array.isArray(value)) {
        return `[${value.map(canonicalJson).join(',')}]`;
    }
    return `{${Object.keys(value)
        .sort()
        .map((key) => `${JSON.stringify(key)}:${canonicalJson(value[key])}`)
        .join(',')}}`;
}

function fingerprintConfirmation(payload) {
    return sha256(canonicalJson(payload));
}

function nowIso() {
    return new Date().toISOString();
}

function normalizeFix(fix) {
    if (!fix) {
        return null;
    }
    if (typeof fix === 'string') {
        return { rawCalendarData: fix, reason: 'operator-supplied correction' };
    }
    const rawCalendarData =
        fix.rawCalendarData || fix.raw || fix.correctedRaw || fix.corrected;
    if (!rawCalendarData || typeof rawCalendarData !== 'string') {
        throw new ReceiptCheckpointError(
            'A repair fix must contain corrected calendar data',
            {
                code: 'INVALID_REPAIR_FIX',
                status: 400,
            }
        );
    }
    return {
        rawCalendarData,
        reason: fix.reason || fix.rationale || 'preview correction',
        ...(fix.changes ? { changes: fix.changes } : {}),
    };
}

function normalizeDecision(decision) {
    if (decision === CONFLICT_DECISIONS.KEEP_LOCAL || decision === 'local') {
        return CONFLICT_DECISIONS.KEEP_LOCAL;
    }
    if (
        decision === CONFLICT_DECISIONS.APPLY_REMOTE_DELETION ||
        decision === 'delete_remote' ||
        decision === 'remote'
    ) {
        return CONFLICT_DECISIONS.APPLY_REMOTE_DELETION;
    }
    throw new ReceiptCheckpointError(
        `Unsupported conflict decision: ${decision}`,
        {
            code: 'INVALID_CONFLICT_DECISION',
            status: 400,
        }
    );
}

function countItems(items) {
    const summary = {
        total: items.length,
        accepted: 0,
        failed: 0,
        conflicts: 0,
        skipped: 0,
        upserts: 0,
        deletions: 0,
        repairRequired: 0,
        decisionRequired: 0,
    };
    for (const item of items) {
        if (item.status === 'conflict') {
            summary.conflicts += 1;
        } else {
            summary[item.status] = (summary[item.status] || 0) + 1;
        }
        if (item.kind === 'delete') summary.deletions += 1;
        if (item.kind === 'upsert') summary.upserts += 1;
        if (item.status === 'failed') summary.repairRequired += 1;
        if (item.status === 'conflict' || item.requiresDecision) {
            summary.decisionRequired += 1;
        }
    }
    return summary;
}

/**
 * Create the immutable-at-receipt boundary record.  The caller supplies already
 * explained items; this function adds identity, raw-report hash and cursor
 * ownership fields.  It never changes the active sync cursor.
 */
function createReceipt(input) {
    if (!input || typeof input !== 'object') {
        throw new ReceiptCheckpointError('Receipt input is required', {
            code: 'INVALID_RECEIPT_INPUT',
            status: 400,
        });
    }
    if (!input.rawReport || typeof input.rawReport !== 'string') {
        throw new ReceiptCheckpointError(
            'Raw protocol report is required for review',
            {
                code: 'RAW_REPORT_REQUIRED',
                status: 400,
            }
        );
    }

    const items = Array.isArray(input.items) ? input.items : [];
    const createdAt = input.createdAt || nowIso();
    const receiptId = input.id || createReceiptId();

    const normalizedItems = items.map((item, index) => {
        const id = item.id || `item-${index + 1}`;
        return {
            id,
            href: item.href || null,
            etag: item.etag || null,
            kind:
                item.kind ||
                (item.change?.action === 'delete' ? 'delete' : 'upsert'),
            status: ITEM_STATUSES.includes(item.status)
                ? item.status
                : 'accepted',
            change: item.change || null,
            explanation: item.explanation || {
                code: 'ITEM_RECEIVED',
                message: 'Response item received',
            },
            remoteVersion: item.remoteVersion || null,
            localContext: item.localContext || null,
            proposedFix: item.proposedFix || null,
            requiresDecision: Boolean(item.requiresDecision || item.conflict),
            conflictType: item.conflictType || null,
            ...(item.decision ? { decision: item.decision } : {}),
        };
    });

    const offeredToken = input.nextSyncToken ?? input.offeredSyncToken ?? null;
    const beforeToken = input.requestSyncToken ?? input.beforeSyncToken ?? null;

    return {
        schemaVersion: 1,
        id: receiptId,
        calendarId: input.calendarId || null,
        remoteCalendarId: input.remoteCalendarId || null,
        userId: input.userId || null,
        createdAt,
        updatedAt: createdAt,
        status: 'received',
        request: {
            method: input.requestMethod || 'REPORT',
            url: input.requestUrl || null,
            syncToken: beforeToken,
            requestXml: input.requestXml || null,
            xmlEscaped: Boolean(input.requestXml),
            protocolChecks: input.protocolChecks || null,
        },
        response: {
            statusCode: input.responseStatusCode || 207,
            contentType:
                input.responseContentType || 'application/xml; charset=utf-8',
            rawXml: input.rawReport,
            rawXmlSha256: sha256(input.rawReport),
            receivedAt: input.receivedAt || createdAt,
        },
        cursor: {
            before: beforeToken,
            offered: offeredToken,
            committed: false,
            committedAt: null,
        },
        items: normalizedItems,
        summary: countItems(normalizedItems),
        preview: null,
        confirmation: null,
        application: null,
        attempts: [],
        audit: Array.isArray(input.audit) ? input.audit : [],
    };
}

function actionForItem(item, { fix = null, decision = null } = {}) {
    const base = {
        itemId: item.id,
        href: item.href,
        etag: item.etag,
        uid: item.change?.task?.uid || item.localContext?.uid || null,
    };

    if (item.status === 'failed') {
        if (!fix) {
            return {
                ...base,
                type: 'repair_required',
                ready: false,
                reason: item.explanation?.message || 'Task failed parsing',
                repairCode: item.explanation?.code,
            };
        }
        return {
            ...base,
            type: 'repair_and_upsert',
            ready: true,
            repair: fix,
            originalError: item.explanation,
            remoteVersion: item.remoteVersion,
        };
    }

    if (item.requiresDecision || item.status === 'conflict') {
        if (!decision) {
            return {
                ...base,
                type: 'decision_required',
                ready: false,
                conflictType: item.conflictType,
                localVersion: item.localContext?.localVersion || null,
                remoteVersion: item.remoteVersion || null,
                reason: 'Local modification conflicts with remote deletion',
            };
        }
        if (decision === CONFLICT_DECISIONS.KEEP_LOCAL) {
            return {
                ...base,
                type: 'keep_local_after_remote_delete',
                ready: true,
                decision,
                localVersion: item.localContext?.localVersion || null,
                remoteHref: item.href,
                remoteEtag: item.etag,
            };
        }
        return {
            ...base,
            type: 'delete_local_after_remote_delete',
            ready: true,
            decision,
            taskId: item.localContext?.taskId || null,
            localVersion: item.localContext?.localVersion || null,
        };
    }

    if (item.kind === 'delete' || item.change?.action === 'delete') {
        return {
            ...base,
            type: 'delete_remote_change',
            ready: true,
            change: item.change,
        };
    }

    return {
        ...base,
        type: 'upsert_remote_change',
        ready: true,
        change: item.change,
        remoteVersion: item.remoteVersion,
    };
}

/**
 * Build the deterministic plan used by preview, confirmation and retry.
 * Supplying the stored confirmation makes dry-run and retry read the exact same
 * corrections/choices rather than recomputing a newer default.
 */
function buildPreviewPlan(receipt, options = {}) {
    const fixesInput = options.fixes || receipt.confirmation?.fixes || {};
    const decisionsInput =
        options.decisions || receipt.confirmation?.decisions || {};
    const fixes = {};
    const decisions = {};

    for (const [itemId, fix] of Object.entries(fixesInput)) {
        fixes[itemId] = normalizeFix(fix);
    }
    for (const [itemId, decision] of Object.entries(decisionsInput)) {
        decisions[itemId] = normalizeDecision(decision);
    }

    const actions = receipt.items.map((item) =>
        actionForItem(item, {
            fix:
                fixes[item.id] ||
                (options.useProposedFixes ? item.proposedFix : null),
            decision: decisions[item.id] || item.decision || null,
        })
    );

    const blocking = actions
        .filter((action) => !action.ready)
        .map((action) => ({
            itemId: action.itemId,
            type: action.type,
            reason: action.reason,
            code: action.repairCode || 'CONFIRMATION_REQUIRED',
        }));

    const planWithoutHash = {
        receiptId: receipt.id,
        cursor: {
            before: receipt.cursor.before,
            offered: receipt.cursor.offered,
        },
        actions: actions.map((action) => {
            // The execution result is not part of the confirmation intent.
            const { result, ...intent } = action;
            return intent;
        }),
        blocking,
    };

    return {
        ...planWithoutHash,
        ready: blocking.length === 0,
        planHash: fingerprintConfirmation(planWithoutHash),
        generatedAt: options.generatedAt || nowIso(),
        source: receipt.confirmation ? 'stored_confirmation' : 'preview',
    };
}

function createConfirmation(receipt, input = {}) {
    const fixes = input.fixes || {};
    const decisions = input.decisions || {};
    const plan = buildPreviewPlan(receipt, { fixes, decisions });

    if (!plan.ready) {
        throw new ReceiptCheckpointError(
            'Receipt still has unresolved failures or conflicts',
            {
                code: 'CONFIRMATION_INCOMPLETE',
                status: 409,
                details: { blocking: plan.blocking, planHash: plan.planHash },
            }
        );
    }

    const normalizedFixes = {};
    for (const [itemId, fix] of Object.entries(fixes)) {
        normalizedFixes[itemId] = normalizeFix(fix);
    }
    const normalizedDecisions = {};
    for (const [itemId, decision] of Object.entries(decisions)) {
        normalizedDecisions[itemId] = normalizeDecision(decision);
    }

    const confirmation = {
        id: input.id || createConfirmationId(),
        receiptId: receipt.id,
        confirmedAt: input.confirmedAt || nowIso(),
        confirmedBy: input.confirmedBy || 'operator',
        note: input.note || null,
        fixes: normalizedFixes,
        decisions: normalizedDecisions,
        planHash: plan.planHash,
        // Store the intent as well so a later reader does not need to infer it.
        actions: plan.actions,
        fingerprint: fingerprintConfirmation({
            receiptId: receipt.id,
            fixes: normalizedFixes,
            decisions: normalizedDecisions,
            planHash: plan.planHash,
        }),
    };

    return {
        ...receipt,
        status: 'confirmed',
        updatedAt: confirmation.confirmedAt,
        confirmation,
        preview: plan,
    };
}

function getConfirmedPlan(receipt) {
    if (!receipt.confirmation) {
        throw new ReceiptCheckpointError(
            `Receipt ${receipt.id} has no confirmation`,
            {
                code: 'CONFIRMATION_NOT_FOUND',
                status: 409,
            }
        );
    }
    const plan = buildPreviewPlan(receipt, {
        fixes: receipt.confirmation.fixes,
        decisions: receipt.confirmation.decisions,
    });
    if (plan.planHash !== receipt.confirmation.planHash) {
        throw new ReceiptCheckpointError(
            'Stored confirmation does not match the receipt plan',
            {
                code: 'CONFIRMATION_HASH_MISMATCH',
                status: 409,
                details: {
                    expected: receipt.confirmation.planHash,
                    actual: plan.planHash,
                },
            }
        );
    }
    return plan;
}

/**
 * Apply a confirmed plan through a storage/merge adapter.  The adapter owns
 * database/JSON mutations and must make each action idempotent so a retry after
 * a crash can replay the same confirmation.  The cursor is committed only when
 * every action succeeds; failed items remain in the receipt for another repair
 * or retry and the old cursor stays active.
 */
async function applyConfirmedPlan(receipt, adapter, options = {}) {
    const dryRun = Boolean(options.dryRun);
    const plan = options.plan || getConfirmedPlan(receipt);

    if (!plan.ready) {
        throw new ReceiptCheckpointError(
            'Cannot apply a plan with blocking items',
            {
                code: 'PLAN_NOT_READY',
                status: 409,
                details: { blocking: plan.blocking },
            }
        );
    }

    const results = [];
    for (const action of plan.actions) {
        const startedAt = nowIso();
        try {
            const result = await adapter.applyAction(action, {
                receipt,
                dryRun,
                plan,
            });
            results.push({
                actionId: `${action.itemId}:${action.type}`,
                itemId: action.itemId,
                type: action.type,
                status: dryRun ? 'dry_run' : 'applied',
                startedAt,
                finishedAt: nowIso(),
                result: result || null,
            });
        } catch (error) {
            results.push({
                actionId: `${action.itemId}:${action.type}`,
                itemId: action.itemId,
                type: action.type,
                status: 'failed',
                startedAt,
                finishedAt: nowIso(),
                error: {
                    name: error?.name || 'Error',
                    message: error?.message || String(error),
                    code: error?.code || 'MERGE_ACTION_FAILED',
                },
            });
        }
    }

    const failed = results.filter((result) => result.status === 'failed');
    let cursorCommitted = false;
    let committedToken = null;

    if (!dryRun && failed.length === 0) {
        committedToken = plan.cursor.offered;
        await adapter.commitCursor(committedToken, { receipt, plan });
        cursorCommitted = true;
    }

    const application = {
        mode: dryRun ? 'dry_run' : 'apply',
        planHash: plan.planHash,
        startedAt: options.startedAt || nowIso(),
        finishedAt: nowIso(),
        results,
        failedCount: failed.length,
        cursorCommitted,
        committedToken,
    };

    const updatedReceipt = {
        ...receipt,
        updatedAt: application.finishedAt,
        application,
        status: dryRun
            ? receipt.status
            : failed.length === 0
              ? 'applied'
              : 'failed',
        cursor: cursorCommitted
            ? {
                  ...receipt.cursor,
                  committed: true,
                  committedAt: application.finishedAt,
              }
            : receipt.cursor,
        attempts: [
            ...(receipt.attempts || []),
            {
                at: application.finishedAt,
                mode: application.mode,
                planHash: plan.planHash,
                failedCount: failed.length,
            },
        ],
    };

    if (adapter.saveReceipt) {
        await adapter.saveReceipt(updatedReceipt);
    }
    return { receipt: updatedReceipt, plan, application };
}

module.exports = {
    RECEIPT_STATUSES,
    ITEM_STATUSES,
    CONFLICT_DECISIONS,
    ReceiptCheckpointError,
    escapeXmlText,
    escapeXmlAttribute,
    buildSyncCollectionRequest,
    createReceiptId,
    createConfirmationId,
    sha256,
    canonicalJson,
    fingerprintConfirmation,
    createReceipt,
    buildPreviewPlan,
    createConfirmation,
    getConfirmedPlan,
    applyConfirmedPlan,
};
