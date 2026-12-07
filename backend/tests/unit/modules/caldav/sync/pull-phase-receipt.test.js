jest.mock(
    'xml2js',
    () => ({
        parseStringPromise: jest.fn(),
    }),
    { virtual: true }
);

jest.mock('../../../../../services/logService', () => ({
    logInfo: jest.fn(),
    logError: jest.fn(),
    logDebug: jest.fn(),
    logger: { info: jest.fn(), error: jest.fn(), debug: jest.fn() },
}));

jest.mock('../../../../../modules/caldav/services/safe-request', () => ({
    safeRequest: jest.fn(),
}));

jest.mock(
    '../../../../../modules/caldav/repositories/remote-calendar-repository',
    () => ({
        findByLocalCalendarId: jest.fn(),
        updateServerSyncToken: jest.fn(),
    })
);

jest.mock(
    '../../../../../modules/caldav/repositories/sync-state-repository',
    () => ({
        findByCalendarId: jest.fn(),
        findByCalendarAndHref: jest.fn(),
    })
);

jest.mock('../../../../../modules/caldav/icalendar/vtodo-parser', () => ({
    parseVTODOToTask: jest.fn(async (calendarData) => {
        if (calendarData.includes('BAD-VTODO')) {
            throw new Error('Failed to parse VTODO: invalid DUE');
        }
        return { uid: 'good-task', name: 'Good task' };
    }),
}));

jest.mock('../../../../../modules/caldav/services/encryption-service', () => ({
    decrypt: jest.fn(() => 'secret'),
}));

jest.mock('../../../../../modules/caldav/utils/user-timezone', () => ({
    getUserTimezone: jest.fn(async () => 'UTC'),
}));

const { parseStringPromise } = require('xml2js');
const RemoteCalendarRepository = require('../../../../../modules/caldav/repositories/remote-calendar-repository');
const PullPhase = require('../../../../../modules/caldav/sync/pull-phase');

describe('PullPhase receive checkpoint', () => {
    beforeEach(() => {
        jest.clearAllMocks();
    });

    test('escapes reserved characters in the sync-collection request', () => {
        const pullPhase = new PullPhase();
        const body = pullPhase._buildSyncCollectionReport('old&<token>"x"');

        expect(body).toContain(
            '<D:sync-token>old&amp;&lt;token&gt;&quot;x&quot;</D:sync-token>'
        );
        expect(body).not.toContain('<token>');
    });

    test('explains items individually and does not advance the cursor during parsing', async () => {
        parseStringPromise.mockResolvedValue({
            multistatus: {
                response: [
                    {
                        href: '/calendars/demo/tasks/good.ics',
                        propstat: [
                            {
                                status: 'HTTP/1.1 200 OK',
                                prop: {
                                    getetag: '"etag-good"',
                                    'calendar-data':
                                        'BEGIN:VTODO\nGOOD\nEND:VTODO',
                                },
                            },
                        ],
                    },
                    {
                        href: '/calendars/demo/tasks/bad.ics',
                        propstat: [
                            {
                                status: 'HTTP/1.1 200 OK',
                                prop: {
                                    getetag: '"etag-bad"',
                                    'calendar-data': 'BAD-VTODO',
                                },
                            },
                        ],
                    },
                    {
                        href: '/calendars/demo/tasks/gone.ics',
                        propstat: [
                            {
                                status: 'HTTP/1.1 404 Not Found',
                                prop: {},
                            },
                        ],
                    },
                ],
                'sync-token': 'next-token&<reserved>',
            },
        });

        const pullPhase = new PullPhase();
        const result = await pullPhase._parseReportResponse(
            '<multistatus/>',
            {
                id: 7,
                server_url: 'http://cal.example',
                calendar_path: '/calendars/demo/',
            },
            { id: 3, user_id: 9 },
            'UTC',
            {
                requestSyncToken: 'old-token&<old>',
                requestXml: '<sync-collection/>',
                requestUrl: 'http://cal.example/calendars/demo/',
                responseStatusCode: 207,
            }
        );

        expect(result.changedTasks).toHaveLength(2);
        expect(result.changedTasks.map((task) => task.action)).toEqual([
            'create_or_update',
            'delete',
        ]);
        expect(result.receipt.summary.total).toBe(3);
        expect(result.receipt.summary.accepted).toBe(2);
        expect(result.receipt.summary.failed).toBe(1);
        expect(
            result.receipt.items.find((item) => item.id === 'bad').explanation
                .code
        ).toBe('TASK_PARSE_FAILED');
        expect(result.nextSyncToken).toBe('next-token&<reserved>');
        expect(result.receipt.cursor.offered).toBe('next-token&<reserved>');
        expect(
            RemoteCalendarRepository.updateServerSyncToken
        ).not.toHaveBeenCalled();
    });
});
