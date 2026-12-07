const {
    buildSyncCollectionRequest,
    escapeXmlText,
    createReceipt,
    buildPreviewPlan,
    createConfirmation,
    getConfirmedPlan,
    applyConfirmedPlan,
} = require('../../../../../modules/caldav/sync/receipt-checkpoint');

describe('CalDAV receive receipt checkpoint', () => {
    test('escapes opaque sync tokens containing XML reserved characters', () => {
        const token = 'tok&<reserved>"q"\'';
        const request = buildSyncCollectionRequest(token);

        expect(request).toContain('&amp;');
        expect(request).toContain('&lt;reserved&gt;');
        expect(request).toContain('&quot;q&quot;');
        expect(request).not.toContain('<reserved>');
        expect(escapeXmlText(null)).toBe('');
    });

    test('keeps failed and conflict items and commits the cursor only after confirmation applies', async () => {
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
                    localContext: { uid: 'conflict' },
                },
            ],
        });

        expect(receipt.summary.failed).toBe(1);
        expect(receipt.summary.conflicts).toBe(1);
        expect(receipt.cursor.committed).toBe(false);

        const preview = buildPreviewPlan(receipt, { useProposedFixes: true });
        expect(preview.ready).toBe(false);
        expect(
            preview.blocking.some((item) => item.itemId === 'deleted-conflict')
        ).toBe(true);

        expect(() =>
            createConfirmation(receipt, { fixes: {}, decisions: {} })
        ).toThrow(/unresolved failures or conflicts/);

        const confirmed = createConfirmation(receipt, {
            fixes: {
                bad: 'BEGIN:VTODO\nUID:bad\nSUMMARY:fixed\nDUE:20261210T090000Z\nEND:VTODO',
            },
            decisions: { 'deleted-conflict': 'keep_local' },
        });

        const plan = getConfirmedPlan(confirmed);
        expect(plan.ready).toBe(true);
        expect(plan.actions[0].type).toBe('repair_and_upsert');
        expect(plan.actions[1].type).toBe('keep_local_after_remote_delete');

        const calls = [];
        const adapter = {
            async applyAction(action) {
                calls.push(action.type);
            },
            async commitCursor(token) {
                calls.push(`cursor:${token}`);
            },
            async saveReceipt() {},
        };

        const dryRun = await applyConfirmedPlan(confirmed, adapter, {
            dryRun: true,
        });
        expect(dryRun.application.cursorCommitted).toBe(false);
        expect(calls).toEqual([
            'repair_and_upsert',
            'keep_local_after_remote_delete',
        ]);

        calls.length = 0;
        const applied = await applyConfirmedPlan(confirmed, adapter);
        expect(applied.application.cursorCommitted).toBe(true);
        expect(applied.receipt.status).toBe('applied');
        expect(calls).toEqual([
            'repair_and_upsert',
            'keep_local_after_remote_delete',
            'cursor:new-token<&>',
        ]);
    });
});
