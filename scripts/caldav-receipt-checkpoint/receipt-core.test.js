const test = require('node:test');
const assert = require('node:assert/strict');
const {
    buildSyncCollectionRequest,
    escapeXmlText,
    createReceipt,
    buildPreviewPlan,
    createConfirmation,
    getConfirmedPlan,
    applyConfirmedPlan,
} = require('../../backend/modules/caldav/sync/receipt-checkpoint');
const { assertWellFormedXml, parseSyncRequestToken } = require('./xml-codec');

const RESERVED_TOKEN = 'tok&<reserved>"q"\'';

test('sync token with XML reserved characters is escaped in the REPORT body', () => {
    const request = buildSyncCollectionRequest(RESERVED_TOKEN);
    assert.doesNotThrow(() => assertWellFormedXml(request));
    assert.match(request, /&amp;/);
    assert.match(request, /&lt;reserved&gt;/);
    assert.match(request, /&quot;q&quot;/);
    assert.equal(parseSyncRequestToken(request), RESERVED_TOKEN);

    const naive = `<D:sync-token>${RESERVED_TOKEN}</D:sync-token>`;
    assert.throws(
        () => assertWellFormedXml(naive),
        /Mismatched|Invalid XML entity|Unclosed/
    );
});

test('receipt keeps failed and conflict items and only commits after confirmed apply', async () => {
    const receipt = createReceipt({
        calendarId: 'cal-1',
        requestSyncToken: 'old-token',
        nextSyncToken: 'new-token<&>',
        rawReport: '<multistatus/>',
        items: [
            {
                id: 'bad',
                href: '/tasks/bad.ics',
                kind: 'upsert',
                status: 'failed',
                explanation: {
                    code: 'VTODO_INVALID_DATE',
                    message: 'bad date',
                    repairable: true,
                },
                proposedFix: {
                    correctedRaw:
                        'BEGIN:VTODO\nUID:bad\nSUMMARY:fixed\nEND:VTODO',
                },
            },
            {
                id: 'deleted-conflict',
                href: '/tasks/conflict.ics',
                kind: 'delete',
                status: 'conflict',
                requiresDecision: true,
                conflictType: 'remote_deleted_local_modified',
                localContext: {
                    uid: 'conflict',
                    localVersion: { name: 'local edit' },
                },
            },
        ],
    });

    assert.equal(receipt.summary.failed, 1);
    assert.equal(receipt.summary.conflicts, 1);
    assert.equal(receipt.cursor.committed, false);

    const initial = buildPreviewPlan(receipt, { useProposedFixes: true });
    assert.equal(initial.ready, false);
    assert.ok(
        initial.blocking.some((item) => item.itemId === 'deleted-conflict')
    );

    assert.throws(
        () => createConfirmation(receipt, { fixes: {}, decisions: {} }),
        /unresolved failures or conflicts/
    );

    const confirmed = createConfirmation(receipt, {
        fixes: {
            bad: 'BEGIN:VTODO\nUID:bad\nSUMMARY:fixed\nDUE:20261210T090000Z\nEND:VTODO',
        },
        decisions: { 'deleted-conflict': 'keep_local' },
    });

    const plan = getConfirmedPlan(confirmed);
    assert.equal(plan.ready, true);
    assert.equal(plan.actions[0].type, 'repair_and_upsert');
    assert.equal(plan.actions[1].type, 'keep_local_after_remote_delete');

    const calls = [];
    const adapter = {
        async applyAction(action) {
            calls.push(action.type);
            return { ok: true };
        },
        async commitCursor(token) {
            calls.push(`cursor:${token}`);
        },
        async saveReceipt() {},
    };

    const dry = await applyConfirmedPlan(confirmed, adapter, { dryRun: true });
    assert.equal(dry.application.cursorCommitted, false);
    assert.deepEqual(calls, [
        'repair_and_upsert',
        'keep_local_after_remote_delete',
    ]);

    calls.length = 0;
    const applied = await applyConfirmedPlan(confirmed, adapter);
    assert.equal(applied.application.cursorCommitted, true);
    assert.equal(applied.receipt.status, 'applied');
    assert.deepEqual(calls, [
        'repair_and_upsert',
        'keep_local_after_remote_delete',
        'cursor:new-token<&>',
    ]);
});

test('escapeXmlText handles null and all XML delimiters', () => {
    assert.equal(escapeXmlText(null), '');
    assert.equal(
        escapeXmlText('a&b<c>d"e\'f'),
        'a&amp;b&lt;c&gt;d&quot;e&apos;f'
    );
});
