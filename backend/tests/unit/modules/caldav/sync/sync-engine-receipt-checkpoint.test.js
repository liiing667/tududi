jest.mock('../../../../../services/logService', () => ({
    logInfo: jest.fn(),
    logError: jest.fn(),
    logDebug: jest.fn(),
}));

jest.mock(
    '../../../../../modules/caldav/repositories/calendar-repository',
    () => ({
        findById: jest.fn(),
        updateSyncStatus: jest.fn(),
    })
);

jest.mock(
    '../../../../../modules/caldav/repositories/remote-calendar-repository',
    () => ({
        updateServerSyncToken: jest.fn(),
    })
);

jest.mock(
    '../../../../../modules/caldav/repositories/sync-state-repository',
    () => ({
        findConflicts: jest.fn(),
    })
);

jest.mock('../../../../../modules/caldav/sync/pull-phase', () => jest.fn());
jest.mock('../../../../../modules/caldav/sync/merge-phase', () => jest.fn());
jest.mock('../../../../../modules/caldav/sync/push-phase', () => jest.fn());

const CalendarRepository = require('../../../../../modules/caldav/repositories/calendar-repository');
const RemoteCalendarRepository = require('../../../../../modules/caldav/repositories/remote-calendar-repository');
const syncEngine = require('../../../../../modules/caldav/sync/sync-engine');

describe('SyncEngine receive checkpoint cursor', () => {
    beforeEach(() => {
        jest.clearAllMocks();
        CalendarRepository.findById.mockResolvedValue({
            id: 1,
            user_id: 7,
            enabled: true,
            conflict_resolution: 'manual',
        });
        CalendarRepository.updateSyncStatus.mockResolvedValue({});
        syncEngine.pullPhase.execute = jest.fn();
        syncEngine.mergePhase.execute = jest.fn().mockResolvedValue({
            merged: [],
            conflicts: [],
            deleted: [],
            errors: [],
        });
        syncEngine.pushPhase.execute = jest.fn().mockResolvedValue({
            pushedTasks: [],
            errors: [],
        });
    });

    test('commits the remote token after a healthy receipt and merge', async () => {
        syncEngine.pullPhase.execute.mockResolvedValue({
            skipped: false,
            changedTasks: [],
            receipt: {
                id: 'receipt-ok',
                summary: { failed: 0 },
                cursor: {
                    before: 'old-token',
                    offered: 'next-token&<reserved>',
                    committed: false,
                },
            },
            nextSyncToken: 'next-token&<reserved>',
            remoteCalendarId: 9,
        });

        const result = await syncEngine.syncCalendar(1, 7, {
            direction: 'pull',
        });

        expect(result.success).toBe(true);
        expect(result.checkpoint).toMatchObject({
            status: 'committed',
            receiptId: 'receipt-ok',
            cursor: 'next-token&<reserved>',
        });
        expect(
            RemoteCalendarRepository.updateServerSyncToken
        ).toHaveBeenCalledWith(9, 'next-token&<reserved>');
        expect(CalendarRepository.updateSyncStatus).toHaveBeenCalledWith(
            1,
            'success',
            null
        );
    });

    test('keeps the previous cursor active when a receipt item failed', async () => {
        syncEngine.pullPhase.execute.mockResolvedValue({
            skipped: false,
            changedTasks: [],
            receipt: {
                id: 'receipt-failed',
                summary: { failed: 1 },
                cursor: { before: 'old-token' },
            },
            nextSyncToken: 'offered-token',
            remoteCalendarId: 9,
        });

        const result = await syncEngine.syncCalendar(1, 7, {
            direction: 'pull',
        });

        expect(result.checkpoint.status).toBe('awaiting_confirmation');
        expect(result.checkpoint.failedItems).toBe(1);
        expect(result.checkpoint.activeCursor).toBe('old-token');
        expect(
            RemoteCalendarRepository.updateServerSyncToken
        ).not.toHaveBeenCalled();
        expect(CalendarRepository.updateSyncStatus).toHaveBeenCalledWith(
            1,
            'error',
            expect.stringContaining('previous cursor retained')
        );
    });

    test('does not commit a cursor or sync status in dry-run mode', async () => {
        syncEngine.pullPhase.execute.mockResolvedValue({
            skipped: false,
            changedTasks: [],
            receipt: {
                id: 'receipt-dry',
                summary: { failed: 0 },
                cursor: {
                    before: 'old-token',
                    offered: 'next-token',
                    committed: false,
                },
            },
            nextSyncToken: 'next-token',
            remoteCalendarId: 9,
        });

        const result = await syncEngine.syncCalendar(1, 7, {
            direction: 'pull',
            dryRun: true,
        });

        expect(result.checkpoint.status).toBe('dry_run_not_committed');
        expect(
            RemoteCalendarRepository.updateServerSyncToken
        ).not.toHaveBeenCalled();
        expect(CalendarRepository.updateSyncStatus).not.toHaveBeenCalled();
    });
});
