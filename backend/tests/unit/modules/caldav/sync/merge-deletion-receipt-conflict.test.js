jest.mock('../../../../../services/logService', () => ({
    logInfo: jest.fn(),
    logError: jest.fn(),
    logDebug: jest.fn(),
}));

jest.mock('../../../../../models', () => ({
    Task: {
        findByPk: jest.fn(),
    },
}));

jest.mock(
    '../../../../../modules/caldav/repositories/sync-state-repository',
    () => ({
        findByTaskAndCalendar: jest.fn(),
        createOrUpdate: jest.fn(),
        resolveConflict: jest.fn(),
        deleteByTaskAndCalendar: jest.fn(),
    })
);

jest.mock('../../../../../utils/uid', () => ({
    uid: () => 'mock-uid',
}));

const { Task } = require('../../../../../models');
const SyncStateRepository = require('../../../../../modules/caldav/repositories/sync-state-repository');
const MergePhase = require('../../../../../modules/caldav/sync/merge-phase');

describe('manual remote-deletion/local-modified receipt conflict', () => {
    let mergePhase;
    let task;

    beforeEach(() => {
        jest.clearAllMocks();
        mergePhase = new MergePhase();
        task = {
            id: 5,
            uid: 'conflict-delete',
            name: 'Local edit — keep this version',
            destroy: jest.fn(async () => ({})),
            update: jest.fn(async () => ({})),
        };
        Task.findByPk.mockResolvedValue(task);
        SyncStateRepository.findByTaskAndCalendar.mockResolvedValue({
            id: 99,
            task_id: 5,
            calendar_id: 1,
            sync_status: 'conflict',
            conflict_local_version: {
                id: 5,
                uid: 'conflict-delete',
                name: task.name,
            },
            conflict_remote_version: {
                deleted: true,
                href: '/calendars/demo/tasks/conflict-delete.ics',
                etag: null,
                kind: 'remote_deleted',
            },
        });
    });

    test('keeping local preserves the edit and leaves a pending push state', async () => {
        const resolved = await mergePhase.resolveConflict(5, 1, 'local');

        expect(resolved).toBe(task);
        expect(task.destroy).not.toHaveBeenCalled();
        expect(SyncStateRepository.createOrUpdate).toHaveBeenCalledWith(
            5,
            1,
            expect.objectContaining({
                etag: '',
                remote_href: null,
                sync_status: 'pending',
                conflict_local_version: null,
                conflict_remote_version: null,
            })
        );
        expect(SyncStateRepository.resolveConflict).not.toHaveBeenCalled();
    });

    test('choosing remote deletes the local task and sync state', async () => {
        const resolved = await mergePhase.resolveConflict(5, 1, 'remote');

        expect(resolved).toBeNull();
        expect(task.destroy).toHaveBeenCalledTimes(1);
        expect(
            SyncStateRepository.deleteByTaskAndCalendar
        ).toHaveBeenCalledWith(5, 1);
        expect(SyncStateRepository.resolveConflict).not.toHaveBeenCalled();
    });
});
